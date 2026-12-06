// Ajustes numa campanha que a plataforma criou, a partir das sugestões da leitura — funções puras: a verba
// sugerida para um teste, o nome e o payload do conjunto de teste e as checagens de orçamento. As chamadas
// à Meta ficam em acoesCampanha.ts.

import { menorUnidade } from "./modelo";

/** Exibições por anúncio que um teste precisa para dizer se o anúncio funciona (cliques e cadastros na casa das dezenas). */
export const EXIBICOES_POR_ANUNCIO = 3000;

/**
 * Verba sugerida para testar `n` anúncios: o custo de exibir cada um EXIBICOES_POR_ANUNCIO vezes ao custo
 * por mil atual, arredondado para cima de 5 em 5. No orçamento diário, isso se espalha por 7 dias.
 */
export function verbaSugeridaTeste(n: number, custoPorMil: number | null, tipo: "total" | "diario") {
  const cpm = custoPorMil && Number.isFinite(custoPorMil) && custoPorMil > 0 ? custoPorMil : 20;
  const total = (Math.max(n, 1) * EXIBICOES_POR_ANUNCIO * cpm) / 1000;
  const valor = tipo === "total" ? total : total / 7;
  return Math.max(Math.ceil(valor / 5) * 5, tipo === "total" ? 30 : 10);
}

export const nomeConjuntoTeste = (campanha: string, anuncios: string[]) => {
  const curtos = anuncios.map((a) => a.replace(/^.*\|\s*/, "").trim() || a);
  return `${campanha} | Teste | ${curtos.join(" + ")}`.slice(0, 250);
};

/** Campos do conjunto original que o teste copia (mesmo público, otimização e atribuição). */
export interface ConjuntoOriginal {
  targeting?: unknown;
  optimization_goal?: string;
  billing_event?: string;
  bid_strategy?: string;
  destination_type?: string;
  promoted_object?: unknown;
  attribution_spec?: unknown;
  end_time?: string;
  lifetime_budget?: string;
  daily_budget?: string;
}
export const CAMPOS_CONJUNTO = "targeting,optimization_goal,billing_event,bid_strategy,destination_type,promoted_object,attribution_spec,end_time,lifetime_budget,daily_budget";

/** A Meta devolve "0" no tipo de orçamento que o objeto não usa: só conta valor positivo. */
export const temOrcamento = (v: unknown) => Number(v) > 0;

/** Fim do teste: o fim do conjunto original (orçamento total) ou 7 dias a partir de agora (diário). */
export function fimDoTeste(original: ConjuntoOriginal, agora: Date) {
  if (temOrcamento(original.lifetime_budget) && original.end_time) return new Date(original.end_time);
  return new Date(agora.getTime() + 7 * 86_400_000);
}

export function payloadConjuntoTeste(nome: string, campaignId: string, original: ConjuntoOriginal, verba: number, moeda: string, agora: Date) {
  const total = temOrcamento(original.lifetime_budget);
  return {
    name: nome,
    campaign_id: campaignId,
    status: "PAUSED",
    ...(total ? { lifetime_budget: menorUnidade(verba, moeda) } : { daily_budget: menorUnidade(verba, moeda) }),
    billing_event: original.billing_event ?? "IMPRESSIONS",
    optimization_goal: original.optimization_goal ?? "OFFSITE_CONVERSIONS",
    bid_strategy: original.bid_strategy ?? "LOWEST_COST_WITHOUT_CAP",
    destination_type: original.destination_type ?? "WEBSITE",
    promoted_object: original.promoted_object,
    attribution_spec: original.attribution_spec,
    targeting: original.targeting,
    start_time: agora.toISOString(),
    end_time: fimDoTeste(original, agora).toISOString(),
  };
}

/** Verba por dia equivalente (para comparar com o teto diário da organização). */
export function verbaPorDia(verba: number, tipo: "total" | "diario", fim: Date, agora: Date) {
  if (tipo === "diario") return verba;
  const dias = Math.max((fim.getTime() - agora.getTime()) / 86_400_000, 1);
  return verba / dias;
}

export interface ChecagemOrcamento {
  ok: boolean;
  erro?: string;
}

/**
 * Tirar `valor` do orçamento total do conjunto original: o que sobra precisa cobrir o que já foi gasto, com
 * folga de 10% (a Meta recusa um orçamento total abaixo do gasto).
 */
export function podeTirarDoTotal(orcamentoTotal: number, gasto: number, valor: number): ChecagemOrcamento {
  const novo = orcamentoTotal - valor;
  if (novo <= 0) return { ok: false, erro: "O valor do teste é maior que o orçamento da campanha." };
  if (novo < gasto * 1.1) return { ok: false, erro: "O orçamento que sobra não cobre o que a campanha já gastou. Diminua o valor do teste ou some ao orçamento." };
  return { ok: true };
}

// ───────────────────────────── Trocar o evento de otimização ─────────────────────────────

/** O conjunto como a Meta tem agora, com o que a cópia precisa além de público, otimização e verba. */
export interface ConjuntoVivo extends ConjuntoOriginal {
  name?: string;
  status?: string;
  start_time?: string;
}
export const CAMPOS_CONJUNTO_COPIA = `${CAMPOS_CONJUNTO},name,status,start_time`;

/**
 * A Meta não deixa trocar o evento de um conjunto publicado: cria-se um conjunto igual (público, atribuição,
 * datas, verba) com o evento novo. Orçamento total: o conjunto novo leva o que ainda não foi gasto (o gasto fica
 * no antigo, que é excluído); diário: a mesma verba por dia. Começa agora, ou no início programado se ainda não
 * começou. Nasce pausado.
 */
export function payloadTrocaEvento(original: ConjuntoVivo, campaignId: string, evento: string, gasto: number, moeda: string, agora: Date): { payload: Record<string, unknown> } | { erro: string } {
  const promovido = (original.promoted_object ?? null) as { pixel_id?: string; custom_event_type?: string } | null;
  if (original.optimization_goal !== "OFFSITE_CONVERSIONS" || !promovido?.pixel_id) return { erro: "Este conjunto não otimiza para um evento do site: não há evento para trocar." };
  if (promovido.custom_event_type === evento) return { erro: "O conjunto já otimiza para esse evento." };
  const fim = original.end_time ? new Date(original.end_time) : null;
  if (fim && fim.getTime() < agora.getTime() + 3_600_000) return { erro: "Este conjunto termina em menos de 1 hora: não dá tempo de recriar." };
  let verba: Record<string, number> = {};
  if (temOrcamento(original.lifetime_budget)) {
    const restante = Number(original.lifetime_budget) - menorUnidade(gasto, moeda);
    if (restante < menorUnidade(1, moeda)) return { erro: "O orçamento total deste conjunto já foi gasto: não sobra verba para o conjunto novo." };
    verba = { lifetime_budget: restante };
  } else if (temOrcamento(original.daily_budget)) verba = { daily_budget: Number(original.daily_budget) };
  const comVerba = Object.keys(verba).length > 0;
  const inicio = original.start_time && Date.parse(original.start_time) > agora.getTime() ? original.start_time : agora.toISOString();
  return {
    payload: {
      name: original.name ?? "Conjunto",
      campaign_id: campaignId,
      status: "PAUSED",
      ...verba,
      billing_event: original.billing_event ?? "IMPRESSIONS",
      optimization_goal: "OFFSITE_CONVERSIONS",
      // Com orçamento de campanha, a estratégia de lance é da campanha.
      ...(comVerba ? { bid_strategy: original.bid_strategy ?? "LOWEST_COST_WITHOUT_CAP" } : {}),
      destination_type: original.destination_type ?? "WEBSITE",
      promoted_object: { ...promovido, custom_event_type: evento },
      attribution_spec: original.attribution_spec,
      targeting: original.targeting,
      start_time: inicio,
      ...(original.end_time ? { end_time: original.end_time } : {}),
    },
  };
}
