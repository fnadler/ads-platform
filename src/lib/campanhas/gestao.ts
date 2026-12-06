// Gestão da campanha pela plataforma (Gerenciar › campanha) — funções puras: onde fica a verba, as checagens
// antes de mudar verba e data de fim, o plano de passar verba de uma campanha para outra, a situação local
// depois de pausar ou reativar e o resumo do público lido da Meta. As chamadas à Meta ficam em gestaoAcoes.ts.
import { moeda as formatarMoeda } from "@/lib/formato";
import { verbaPorDia } from "@/lib/publicacao/ajustes";

export type TipoVerba = "diario" | "total";

/** Campanha como a última leitura da Meta encontrou (tabela meta_campanhas). */
export interface EstruturaCampanha {
  campaign_id: string;
  account_id: string;
  nome: string | null;
  status: string | null;
  effective_status: string | null;
  orcamento_diario: number | null;
  orcamento_total: number | null;
  inicio: string | null;
  fim: string | null;
  lido_em: string;
}

/** Conjunto como a última leitura da Meta encontrou (tabela meta_conjuntos). */
export interface EstruturaConjunto {
  adset_id: string;
  campaign_id: string;
  nome: string | null;
  status: string | null;
  effective_status: string | null;
  orcamento_diario: number | null;
  orcamento_total: number | null;
  inicio: string | null;
  fim: string | null;
  otimizacao: string | null;
  evento: string | null;
  publico: PublicoResumo | Record<string, never>;
}

/** Um lugar onde fica verba: a campanha (orçamento de campanha) ou um conjunto. */
export interface Orcamento {
  objeto: "campanha" | "conjunto";
  id: string;
  campaignId: string;
  /** Nome para a tela: “Campanha X” ou “Campanha X › Conjunto Y”. */
  nome: string;
  tipo: TipoVerba;
  valor: number;
  gasto: number;
  fim: string | null;
}

const REMOVIDOS = new Set(["DELETED", "ARCHIVED"]);
/** Excluído ou arquivado na Meta: só aparece como histórico, sem ações. */
export const removido = (status: string | null | undefined) => !!status && REMOVIDOS.has(status);

const tipoDe = (diario: number | null, total: number | null): TipoVerba | null => (Number(total) > 0 ? "total" : Number(diario) > 0 ? "diario" : null);

/**
 * Onde fica a verba da campanha: na própria campanha (quando ela tem orçamento) ou em cada conjunto vivo
 * que tem orçamento. Gasto da campanha e de cada conjunto vêm da leitura diária.
 */
export function orcamentosDaCampanha(campanha: EstruturaCampanha, conjuntos: EstruturaConjunto[], gastoCampanha: number, gastoPorConjunto: Map<string, number>): Orcamento[] {
  const nomeCampanha = campanha.nome ?? campanha.campaign_id;
  const tipoCampanha = tipoDe(campanha.orcamento_diario, campanha.orcamento_total);
  if (tipoCampanha)
    return [
      {
        objeto: "campanha",
        id: campanha.campaign_id,
        campaignId: campanha.campaign_id,
        nome: nomeCampanha,
        tipo: tipoCampanha,
        valor: Number(tipoCampanha === "total" ? campanha.orcamento_total : campanha.orcamento_diario),
        gasto: gastoCampanha,
        // Com orçamento de campanha, a data que vale é a do conjunto que termina por último.
        fim: campanha.fim ?? ultimoFim(conjuntos.filter((c) => !removido(c.effective_status))),
      },
    ];
  return conjuntos
    .filter((c) => !removido(c.effective_status))
    .flatMap((c) => {
      const tipo = tipoDe(c.orcamento_diario, c.orcamento_total);
      if (!tipo) return [];
      return [
        {
          objeto: "conjunto" as const,
          id: c.adset_id,
          campaignId: c.campaign_id,
          nome: `${nomeCampanha} › ${c.nome ?? c.adset_id}`,
          tipo,
          valor: Number(tipo === "total" ? c.orcamento_total : c.orcamento_diario),
          gasto: gastoPorConjunto.get(c.adset_id) ?? 0,
          fim: c.fim,
        },
      ];
    });
}

function ultimoFim(conjuntos: EstruturaConjunto[]) {
  const fins = conjuntos.map((c) => c.fim).filter((f): f is string => !!f);
  return fins.length ? fins.sort().at(-1)! : null;
}

// ───────────────────────────── Checagens ─────────────────────────────

export interface ChecagemVerba {
  tipo: TipoVerba;
  novo: number;
  gasto: number;
  /** Fim do objeto (orçamento total): para comparar o que falta gastar por dia com o teto. */
  fim: Date | null;
  /** Teto de verba diária da organização (0 = sem teto). */
  teto: number;
  moeda: string;
  agora: Date;
}

/** Erro para mostrar, ou null quando a nova verba pode ir para a Meta. */
export function checarVerba(c: ChecagemVerba): string | null {
  const f = (v: number) => formatarMoeda(v, c.moeda);
  if (!(c.novo > 0) || !Number.isFinite(c.novo)) return "Informe a nova verba.";
  if (c.tipo === "total") {
    // A Meta recusa orçamento total abaixo do que já foi gasto; a folga evita a recusa por gasto ainda não lido.
    if (c.novo < c.gasto * 1.1) return `O orçamento total precisa cobrir o que já foi gasto (${f(c.gasto)}), com folga de 10%.`;
    if (c.teto && c.fim && verbaPorDia(c.novo - c.gasto, "total", c.fim, c.agora) > c.teto)
      return `Com esse orçamento, a campanha gastaria mais que o teto diário da organização (${f(c.teto)} por dia) até o fim.`;
    return null;
  }
  if (c.teto && c.novo > c.teto) return `O teto de verba diária da organização é ${f(c.teto)}.`;
  return null;
}

export interface ChecagemFim {
  novoFim: Date;
  agora: Date;
  inicio: Date | null;
  /** Fim da campanha, quando ela tem um (o conjunto não veicula depois dele). */
  fimCampanha: Date | null;
  /** Orçamento total do objeto (ou da campanha, com orçamento de campanha); null no diário. */
  total: number | null;
  gasto: number;
  teto: number;
  moeda: string;
  fuso: string;
}

export function checarFim(c: ChecagemFim): string | null {
  if (Number.isNaN(c.novoFim.getTime())) return "Informe a nova data de fim.";
  if (c.novoFim.getTime() < c.agora.getTime() + 3_600_000) return "A nova data de fim precisa ser pelo menos 1 hora à frente.";
  if (c.inicio && c.novoFim.getTime() <= c.inicio.getTime()) return "A data de fim precisa ser depois do início.";
  if (c.fimCampanha && c.novoFim.getTime() > c.fimCampanha.getTime())
    return `A campanha está programada para terminar em ${c.fimCampanha.toLocaleString("pt-BR", { timeZone: c.fuso, dateStyle: "short", timeStyle: "short" })}: o conjunto não veicula depois disso.`;
  if (c.total !== null && c.teto) {
    const porDia = verbaPorDia(c.total - c.gasto, "total", c.novoFim, c.agora);
    if (porDia > c.teto)
      return `Com essa data, a verba que falta (${formatarMoeda(c.total - c.gasto, c.moeda)}) daria ${formatarMoeda(porDia, c.moeda)} por dia, acima do teto da organização (${formatarMoeda(c.teto, c.moeda)}).`;
  }
  return null;
}

/** Verba por dia que sobra até o fim, num orçamento total (para a tela explicar o efeito da nova data). */
export const restantePorDia = (total: number, gasto: number, fim: Date, agora: Date) => verbaPorDia(Math.max(total - gasto, 0), "total", fim, agora);

export type PlanoTransferencia = { erro: string } | { origem: number; destino: number };

/**
 * Passar `valor` de um orçamento para outro, de outra campanha. Os dois precisam ser do mesmo tipo (diário
 * com diário, total com total), e cada um passa pelas mesmas checagens de uma mudança de verba.
 */
export function planoTransferencia(origem: Orcamento, destino: Orcamento, valor: number, teto: number, moeda: string, agora: Date): PlanoTransferencia {
  if (origem.campaignId === destino.campaignId) return { erro: "Escolha uma campanha diferente para receber a verba." };
  if (origem.tipo !== destino.tipo) return { erro: "Os dois orçamentos precisam ser do mesmo tipo: diário com diário, total com total." };
  if (!(valor > 0) || !Number.isFinite(valor)) return { erro: "Informe quanto passar." };
  if (valor >= origem.valor) return { erro: `O valor precisa ser menor que a verba da origem (${formatarMoeda(origem.valor, moeda)}).` };
  const novaOrigem = arredondar(origem.valor - valor);
  const novoDestino = arredondar(destino.valor + valor);
  if (origem.tipo === "diario" && novaOrigem < 5) return { erro: "A verba diária que sobra na origem ficaria baixa demais para a Meta entregar." };
  const fim = (o: Orcamento) => (o.fim ? new Date(o.fim) : null);
  const erroOrigem = checarVerba({ tipo: origem.tipo, novo: novaOrigem, gasto: origem.gasto, fim: fim(origem), teto: 0, moeda, agora });
  if (erroOrigem) return { erro: `Na origem: ${erroOrigem}` };
  const erroDestino = checarVerba({ tipo: destino.tipo, novo: novoDestino, gasto: destino.gasto, fim: fim(destino), teto, moeda, agora });
  if (erroDestino) return { erro: `No destino: ${erroDestino}` };
  return { origem: novaOrigem, destino: novoDestino };
}

const arredondar = (v: number) => Math.round(v * 100) / 100;

// ───────────────────────────── Situação local depois de agir ─────────────────────────────

const VIVOS = ["ACTIVE", "PENDING_REVIEW", "IN_PROCESS", "PREAPPROVED", "WITH_ISSUES", "DISAPPROVED"];

/**
 * Status de um anúncio logo depois de pausar ou reativar o próprio anúncio ou o conjunto dele, até a releitura
 * da Meta (agendada pela ação) trazer o valor certo.
 */
export function statusAnuncioDepois(objeto: "conjunto" | "anuncio", acao: "pausar" | "reativar", status: string | null): string | null {
  if (removido(status)) return status;
  if (objeto === "anuncio") return acao === "pausar" ? "PAUSED" : status === "PAUSED" ? "ACTIVE" : status;
  if (acao === "pausar") return status && VIVOS.includes(status) ? "ADSET_PAUSED" : status;
  return status === "ADSET_PAUSED" ? "ACTIVE" : status;
}

/** Um conjunto ou anúncio que está veiculando (ou tentando: em análise, com problema) e pode ser pausado. */
export const podePausar = (status: string | null) => !!status && VIVOS.includes(status);
/** Pausado por conta própria (não pela campanha ou pelo conjunto): pode ser reativado. */
export const podeReativar = (status: string | null) => status === "PAUSED";

// ───────────────────────────── Datas ─────────────────────────────

/** ISO → valor do campo datetime-local ("AAAA-MM-DDTHH:MM") no fuso da organização. */
export function paraCampoLocal(iso: string | null, fuso: string) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("sv-SE", { timeZone: fuso, hour12: false }).replace(" ", "T").slice(0, 16);
}

// ───────────────────────────── Público ─────────────────────────────

export interface PublicoResumo {
  paises: string[];
  regioes: string[];
  idadeMin: number | null;
  idadeMax: number | null;
  publicos: string[];
  excluidos: string[];
  interesses: string[];
  advantage: boolean;
}

type Nomeado = { id?: string; name?: string };
interface TargetingMeta {
  geo_locations?: { countries?: string[]; regions?: Nomeado[]; cities?: Nomeado[] };
  age_min?: number;
  age_max?: number;
  custom_audiences?: Nomeado[];
  excluded_custom_audiences?: Nomeado[];
  interests?: Nomeado[];
  flexible_spec?: Array<{ interests?: Nomeado[] }>;
  targeting_automation?: { advantage_audience?: number };
}

const nomes = (xs: Nomeado[] | undefined) => (xs ?? []).map((x) => x.name ?? x.id ?? "").filter(Boolean);

/** O que importa do direcionamento da Meta, para mostrar numa linha. */
export function resumirPublico(t: unknown): PublicoResumo {
  const x = (t ?? {}) as TargetingMeta;
  return {
    paises: x.geo_locations?.countries ?? [],
    regioes: [...nomes(x.geo_locations?.regions), ...nomes(x.geo_locations?.cities)],
    idadeMin: x.age_min ?? null,
    idadeMax: x.age_max ?? null,
    publicos: nomes(x.custom_audiences),
    excluidos: nomes(x.excluded_custom_audiences),
    interesses: [...new Set([...nomes(x.interests), ...(x.flexible_spec ?? []).flatMap((f) => nomes(f.interests))])],
    advantage: x.targeting_automation?.advantage_audience === 1,
  };
}

const nomePais = (codigo: string) => {
  try {
    return new Intl.DisplayNames(["pt-BR"], { type: "region" }).of(codigo) ?? codigo;
  } catch {
    return codigo;
  }
};

/** “Brasil · 18–65 · Advantage+ · Públicos: … · Exclui: …” */
export function textoPublico(p: Partial<PublicoResumo>): string {
  const partes: string[] = [];
  const lugares = [...(p.paises ?? []).map(nomePais), ...(p.regioes ?? [])];
  if (lugares.length) partes.push(lugares.join(", "));
  if (p.idadeMin || p.idadeMax) partes.push(`${p.idadeMin ?? 18}–${p.idadeMax ?? 65}${p.idadeMax === 65 ? "+" : ""} anos`);
  if (p.advantage) partes.push("Advantage+");
  if (p.publicos?.length) partes.push(`Públicos: ${p.publicos.join(", ")}`);
  if (p.interesses?.length) partes.push(`Interesses: ${p.interesses.join(", ")}`);
  if (p.excluidos?.length) partes.push(`Exclui: ${p.excluidos.join(", ")}`);
  return partes.join(" · ");
}

// ───────────────────────────── Excluir ─────────────────────────────

/** Gasto que conta como “nunca gastou” (arredondamento da leitura). */
export const semGasto = (gasto: number) => gasto < 0.01;

/**
 * Pode excluir o conjunto ou o anúncio? O último conjunto vivo da campanha e o último anúncio vivo do conjunto
 * não: a Meta deixaria a campanha (ou o conjunto) vazia, gastando nada e aparecendo como ativa. Nesse caso,
 * exclui-se o nível de cima ou pausa-se.
 */
export function erroAoExcluir(objeto: "conjunto" | "anuncio", vivosNoMesmoNivel: number): string | null {
  if (vivosNoMesmoNivel > 1) return null;
  return objeto === "conjunto"
    ? "É o único conjunto da campanha: para tirar tudo do ar, exclua a campanha (ou pause o conjunto)."
    : "É o único anúncio deste conjunto: exclua o conjunto ou pause o anúncio.";
}
