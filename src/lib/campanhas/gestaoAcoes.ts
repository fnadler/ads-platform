"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import type { Resultado } from "@/components/Formulario";
import { acessoOrganizacao } from "@/lib/auth/sessao";
import { lerSegredo, type SegredoMeta } from "@/lib/conexoes/segredos";
import { moeda as formatarMoeda } from "@/lib/formato";
import { ClienteMetaEscrita } from "@/lib/integracoes/metaEscrita";
import { CAMPOS_CONJUNTO_COPIA, payloadTrocaEvento, type ConjuntoVivo } from "@/lib/publicacao/ajustes";
import { BUCKET_UPLOADS } from "@/lib/publicacao/job";
import { EVENTOS, horarioComFuso, menorUnidade, Rascunho } from "@/lib/publicacao/modelo";
import { prontoParaUsar, targetingDoPublico, type Publico } from "@/lib/publicos/modelo";
import { rotaOrg } from "@/lib/rotas";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { checarFim, checarVerba, erroAoExcluir, planoTransferencia, removido, resumirPublico, semGasto, statusAnuncioDepois, type EstruturaConjunto, type Orcamento, type TipoVerba } from "./gestao";

// Gestão da campanha pela plataforma (Gerenciar › campanha): pausar e reativar conjunto e anúncio, mudar verba,
// data de fim e nome, passar verba de uma campanha para outra, excluir campanha, conjunto ou anúncio, trocar o
// evento de otimização (recria o conjunto) e trocar o público (só nas montadas aqui). Vale para as duas origens (montada aqui ou
// criada no Gerenciador), sempre em campanha que a leitura da conta DESTA organização trouxe — o objeto
// pedido precisa estar na estrutura lida (meta_conjuntos, meta_anuncios) e pertencer à campanha. Só gestor,
// sempre com confirmação na tela, teto de verba da organização, registro em operacoes_meta (o que foi enviado)
// e na auditoria (quem fez). Depois de cada ação, a leitura local muda na hora e a conta é relida em 2 minutos.

const mensagem = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** “1.250,50”, “1250,50” ou “1250.50” → 1250.5. */
const numero = (v: FormDataEntryValue | null) => {
  const s = String(v ?? "").trim().replace(/[^\d.,]/g, "");
  return Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s);
};
const somar = (linhas: Array<{ gasto: number | string }> | null) => (linhas ?? []).reduce((s, l) => s + Number(l.gasto), 0);
type Admin = ReturnType<typeof criarClienteAdmin>;

/**
 * antesDeAtivar: a campanha montada aqui pode ser excluída (ou ter o evento e o público trocados) antes da
 * primeira ativação — criada pausada, ou com erro no meio da criação — e mesmo antes da primeira leitura da
 * estrutura: a posse vem do assistente.
 */
async function contexto(orgId: string, metaCampaignId: string, { antesDeAtivar = false } = {}) {
  if (!/^\d+$/.test(metaCampaignId)) throw new Error("Campanha inválida.");
  const { usuario, supabase } = await acessoOrganizacao(orgId, "gestor");
  const admin = criarClienteAdmin();
  const [{ data: lida }, { data: conjuntos }, { data: anuncios }, { data: montada }, { data: conexao }, { data: config }, { data: org }] = await Promise.all([
    admin.from("meta_campanhas").select("account_id, campaign_id, nome, effective_status, orcamento_total, fim").eq("organizacao_id", orgId).eq("campaign_id", metaCampaignId).maybeSingle(),
    admin
      .from("meta_conjuntos")
      .select("adset_id, campaign_id, nome, status, effective_status, orcamento_diario, orcamento_total, inicio, fim, otimizacao, evento, publico")
      .eq("organizacao_id", orgId)
      .eq("campaign_id", metaCampaignId),
    admin.from("meta_anuncios").select("ad_id, nome, adset_id, status").eq("organizacao_id", orgId).eq("campaign_id", metaCampaignId),
    admin.from("campanhas_assistente").select("id, nome, status, rascunho, account_id, meta_adset_id").eq("organizacao_id", orgId).eq("meta_campaign_id", metaCampaignId).maybeSingle(),
    admin.from("conexoes").select("id, status").eq("organizacao_id", orgId).eq("tipo", "meta_publicacao").maybeSingle(),
    admin.from("config_publicacao").select("teto_verba_diaria").eq("organizacao_id", orgId).maybeSingle(),
    admin.from("organizacoes").select("moeda, fuso").eq("id", orgId).single(),
  ]);
  const campanha =
    lida ??
    (antesDeAtivar && montada?.account_id
      ? { account_id: montada.account_id as string, campaign_id: metaCampaignId, nome: montada.nome as string, effective_status: null, orcamento_total: null, fim: null }
      : null);
  if (!campanha) throw new Error("A estrutura desta campanha ainda não foi lida da Meta. Peça uma nova leitura e tente de novo em alguns minutos.");
  if (removido(campanha.effective_status)) throw new Error("Esta campanha já foi excluída ou arquivada na Meta.");
  // Montada aqui e ainda não ativada: a primeira ativação liga tudo de uma vez (outro fluxo, na montagem).
  if (montada && montada.status !== "ativa" && !(antesDeAtivar && ["criada", "erro"].includes(montada.status)))
    throw new Error(
      ["criando", "ativando"].includes(montada.status)
        ? "A campanha ainda está sendo criada ou ativada na Meta. Espere terminar."
        : "Esta campanha ainda não foi ativada. Ative pela montagem antes de gerenciar por aqui.",
    );
  if (!conexao || conexao.status !== "ativa") throw new Error("Falta a conexão de publicação na Meta, com permissão de edição (Configurações → Meta (publicação)).");
  const segredo = await lerSegredo<SegredoMeta>(admin, orgId, conexao.id);
  if (!segredo) throw new Error("Falta a conexão de publicação na Meta, com permissão de edição (Configurações → Meta (publicação)).");
  const meta = new ClienteMetaEscrita({ token: segredo.token, admin, organizacaoId: orgId, campanhaId: montada?.id ?? null, metaCampaignId, usuarioId: usuario.id });
  return {
    orgId,
    metaCampaignId,
    usuario,
    supabase,
    admin,
    meta,
    token: segredo.token,
    campanha,
    conjuntos: (conjuntos ?? []) as EstruturaConjunto[],
    anuncios: anuncios ?? [],
    montada,
    teto: Number(config?.teto_verba_diaria) || 0,
    moeda: (org?.moeda as string) || "BRL",
    fuso: (org?.fuso as string) || "America/Sao_Paulo",
  };
}
type Contexto = Awaited<ReturnType<typeof contexto>>;

/** Relê a conta daqui a 2 minutos (a Meta já recalculou a veiculação) e atualiza a tela. */
async function refletir(admin: Admin, orgId: string, accountId: string) {
  await admin.rpc("enfileirar_sincronizacao", { p_org: orgId, p_tipo: "meta", p_alvo: accountId, p_modo: "manual", p_atraso: 120 });
  refresh();
}

const auditar = (ctx: Contexto, acao: string, detalhes: Record<string, unknown>) =>
  ctx.supabase.rpc("registrar_auditoria", { p_org: ctx.orgId, p_acao: acao, p_detalhes: { meta_campaign_id: ctx.metaCampaignId, campanha: ctx.montada?.id ?? null, ...detalhes } });

function conjuntoDa(ctx: Contexto, adsetId: string) {
  const c = ctx.conjuntos.find((x) => x.adset_id === adsetId);
  if (!c) throw new Error("Este conjunto não é desta campanha.");
  if (removido(c.effective_status)) throw new Error("Este conjunto foi excluído ou arquivado na Meta.");
  return c;
}

function anuncioDa(ctx: Contexto, adId: string) {
  const a = ctx.anuncios.find((x) => x.ad_id === adId);
  if (!a) throw new Error("Este anúncio não é desta campanha.");
  if (removido(a.status)) throw new Error("Este anúncio foi excluído ou arquivado na Meta.");
  return a;
}

/** O rascunho do assistente acompanha a verba do lugar onde ela foi montada (usado pelos testes de anúncio). */
async function anotarVerbaNoRascunho(admin: Admin, montada: Contexto["montada"], metaCampaignId: string, alvo: string, tipo: TipoVerba, valor: number) {
  if (!montada || (alvo !== metaCampaignId && alvo !== montada.meta_adset_id)) return;
  const r = (montada.rascunho ?? {}) as Record<string, unknown>;
  await admin
    .from("campanhas_assistente")
    .update({ rascunho: { ...r, [tipo === "total" ? "verba_total" : "verba_diaria"]: valor }, atualizado_em: new Date().toISOString() })
    .eq("id", montada.id);
}

// ───────────────────────────── Pausar e reativar conjunto ou anúncio ─────────────────────────────

export async function mudarSituacao(_: Resultado, dados: FormData): Promise<Resultado> {
  const objeto = dados.get("objeto") === "conjunto" ? "conjunto" : "anuncio";
  const alvo = String(dados.get("alvo"));
  const acao = dados.get("acao") === "reativar" ? "reativar" : "pausar";
  try {
    const ctx = await contexto(String(dados.get("organizacao_id")), String(dados.get("campanha")));
    const agora = new Date().toISOString();
    if (objeto === "conjunto") {
      const c = conjuntoDa(ctx, alvo);
      if (acao === "pausar" && c.status !== "ACTIVE") return { erro: "Este conjunto já está pausado." };
      if (acao === "reativar" && c.status !== "PAUSED") return { erro: "Este conjunto não está pausado." };
      await (acao === "pausar" ? ctx.meta.pausar(alvo) : ctx.meta.ativar(alvo));
      await ctx.admin
        .from("meta_conjuntos")
        .update({ status: acao === "pausar" ? "PAUSED" : "ACTIVE", effective_status: acao === "pausar" ? "PAUSED" : "ACTIVE", lido_em: agora })
        .eq("organizacao_id", ctx.orgId)
        .eq("adset_id", alvo);
      for (const a of ctx.anuncios.filter((x) => x.adset_id === alvo)) {
        const novo = statusAnuncioDepois("conjunto", acao, a.status);
        if (novo !== a.status) await ctx.admin.from("meta_anuncios").update({ status: novo }).eq("organizacao_id", ctx.orgId).eq("ad_id", a.ad_id);
      }
      await auditar(ctx, acao === "pausar" ? "conjunto.pausado" : "conjunto.reativado", { conjunto: alvo });
      await refletir(ctx.admin, ctx.orgId, ctx.campanha.account_id);
      return {
        mensagem:
          acao === "pausar"
            ? `“${c.nome ?? alvo}” foi pausado. Os anúncios dele param de veicular em alguns minutos.`
            : `“${c.nome ?? alvo}” foi reativado. Os anúncios ativos dele voltam a veicular em alguns minutos.`,
      };
    }
    const a = anuncioDa(ctx, alvo);
    if (acao === "pausar" && a.status === "PAUSED") return { erro: "Este anúncio já está pausado." };
    if (acao === "reativar" && a.status !== "PAUSED") return { erro: "Este anúncio não foi pausado por conta própria: o que está parado é o conjunto ou a campanha." };
    await (acao === "pausar" ? ctx.meta.pausar(alvo) : ctx.meta.ativar(alvo));
    await ctx.admin
      .from("meta_anuncios")
      .update({ status: statusAnuncioDepois("anuncio", acao, a.status) })
      .eq("organizacao_id", ctx.orgId)
      .eq("ad_id", alvo);
    await auditar(ctx, acao === "pausar" ? "anuncio.pausado" : "anuncio.reativado", { anuncio: alvo });
    await refletir(ctx.admin, ctx.orgId, ctx.campanha.account_id);
    return {
      mensagem:
        acao === "pausar"
          ? `“${a.nome ?? alvo}” foi pausado. Os outros anúncios do conjunto continuam e ficam com a verba dele.`
          : `“${a.nome ?? alvo}” voltou ao ar. A Meta pode analisá-lo de novo antes de veicular.`,
    };
  } catch (e) {
    return { erro: mensagem(e) };
  }
}

// ───────────────────────────── Verba ─────────────────────────────

interface VerbaViva {
  daily_budget?: string;
  lifetime_budget?: string;
  end_time?: string;
  stop_time?: string;
  start_time?: string;
}

/** O orçamento de uma campanha ou de um conjunto como a Meta tem agora, com o gasto lido. */
async function orcamentoAoVivo(
  meta: ClienteMetaEscrita,
  admin: Admin,
  orgId: string,
  objeto: "campanha" | "conjunto",
  alvo: string,
  campaignId: string,
  nome: string,
  conjuntos: EstruturaConjunto[],
  moedaOrg: string,
): Promise<Orcamento> {
  const vivo = await meta.get<VerbaViva>(alvo, { fields: objeto === "campanha" ? "daily_budget,lifetime_budget,stop_time" : "daily_budget,lifetime_budget,end_time" });
  const total = Number(vivo.lifetime_budget) > 0;
  if (!total && !(Number(vivo.daily_budget) > 0))
    throw new Error(objeto === "campanha" ? "A verba desta campanha fica nos conjuntos: mude a verba de cada conjunto." : "Este conjunto não tem verba própria: a verba fica na campanha.");
  const { data: gastos } =
    objeto === "campanha"
      ? await admin.from("meta_campanha_dia").select("gasto").eq("organizacao_id", orgId).eq("campaign_id", alvo)
      : await admin.from("meta_anuncio_dia").select("gasto").eq("organizacao_id", orgId).eq("adset_id", alvo);
  const fins = conjuntos
    .filter((c) => !removido(c.effective_status))
    .map((c) => c.fim)
    .filter((f): f is string => !!f)
    .sort();
  const centavos = Number(total ? vivo.lifetime_budget : vivo.daily_budget);
  return {
    objeto,
    id: alvo,
    campaignId,
    nome,
    tipo: total ? "total" : "diario",
    valor: centavos / (menorUnidade(1, moedaOrg) || 1),
    gasto: somar(gastos),
    fim: (objeto === "campanha" ? vivo.stop_time : vivo.end_time) ?? (objeto === "campanha" ? (fins.at(-1) ?? null) : null),
  };
}

export async function mudarVerba(_: Resultado, dados: FormData): Promise<Resultado> {
  const objeto = dados.get("objeto") === "conjunto" ? "conjunto" : "campanha";
  const alvo = String(dados.get("alvo"));
  const valor = numero(dados.get("verba"));
  try {
    const ctx = await contexto(String(dados.get("organizacao_id")), String(dados.get("campanha")));
    if (objeto === "campanha" && alvo !== ctx.metaCampaignId) return { erro: "Campanha inválida." };
    const nome = objeto === "conjunto" ? (conjuntoDa(ctx, alvo).nome ?? alvo) : (ctx.campanha.nome ?? alvo);
    const atual = await orcamentoAoVivo(ctx.meta, ctx.admin, ctx.orgId, objeto, alvo, ctx.metaCampaignId, nome, ctx.conjuntos, ctx.moeda);
    const agora = new Date();
    const erro = checarVerba({ tipo: atual.tipo, novo: valor, gasto: atual.gasto, fim: atual.fim ? new Date(atual.fim) : null, teto: ctx.teto, moeda: ctx.moeda, agora });
    if (erro) return { erro };
    if (valor === atual.valor) return { erro: "A verba informada é a mesma de agora." };
    const campo = atual.tipo === "total" ? "lifetime_budget" : "daily_budget";
    await ctx.meta.atualizar(alvo, { [campo]: menorUnidade(valor, ctx.moeda) });
    await ctx.admin
      .from(objeto === "campanha" ? "meta_campanhas" : "meta_conjuntos")
      .update({ [atual.tipo === "total" ? "orcamento_total" : "orcamento_diario"]: valor })
      .eq("organizacao_id", ctx.orgId)
      .eq(objeto === "campanha" ? "campaign_id" : "adset_id", alvo);
    await anotarVerbaNoRascunho(ctx.admin, ctx.montada, ctx.metaCampaignId, alvo, atual.tipo, valor);
    await auditar(ctx, "campanha.verba_ajustada", { objeto, alvo, tipo: atual.tipo, de: atual.valor, para: valor });
    await refletir(ctx.admin, ctx.orgId, ctx.campanha.account_id);
    const f = (v: number) => formatarMoeda(v, ctx.moeda);
    const grande = atual.valor && Math.abs(valor / atual.valor - 1) > 0.2 ? " Mudar a verba em mais de 20% pode fazer a Meta reaprender por alguns dias." : "";
    return { mensagem: `Verba de “${nome}”: de ${f(atual.valor)} para ${f(valor)}${atual.tipo === "diario" ? " por dia" : " no total"}.${grande}` };
  } catch (e) {
    return { erro: mensagem(e) };
  }
}

// ───────────────────────────── Data de fim ─────────────────────────────

/**
 * Nova data de fim de um conjunto ou da campanha inteira (todos os conjuntos vivos, e a própria campanha quando
 * ela tem data de fim). Com orçamento total, o que falta gastar passa a se espalhar até a nova data.
 */
export async function mudarFim(_: Resultado, dados: FormData): Promise<Resultado> {
  const objeto = dados.get("objeto") === "conjunto" ? "conjunto" : "campanha";
  const alvo = String(dados.get("alvo"));
  const local = String(dados.get("fim") ?? "");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return { erro: "Informe a nova data e hora de fim." };
  try {
    const ctx = await contexto(String(dados.get("organizacao_id")), String(dados.get("campanha")));
    if (objeto === "campanha" && alvo !== ctx.metaCampaignId) return { erro: "Campanha inválida." };
    const alvos = objeto === "conjunto" ? [conjuntoDa(ctx, alvo)] : ctx.conjuntos.filter((c) => !removido(c.effective_status));
    if (!alvos.length) return { erro: "Esta campanha não tem conjuntos para mudar." };
    const novoIso = horarioComFuso(local, ctx.fuso);
    const novoFim = new Date(novoIso);
    const agora = new Date();
    const campanhaViva = await ctx.meta.get<VerbaViva>(ctx.metaCampaignId, { fields: "lifetime_budget,stop_time" });
    const mexerNaCampanha = objeto === "campanha" && !!campanhaViva.stop_time;
    const totalCampanha = Number(campanhaViva.lifetime_budget) > 0;
    const gastoCampanha = totalCampanha ? somar((await ctx.admin.from("meta_campanha_dia").select("gasto").eq("organizacao_id", ctx.orgId).eq("campaign_id", ctx.metaCampaignId)).data) : 0;

    for (const c of alvos) {
      const vivo = await ctx.meta.get<VerbaViva>(c.adset_id, { fields: "lifetime_budget,start_time,end_time" });
      const totalConjunto = Number(vivo.lifetime_budget) > 0;
      const gasto = totalConjunto ? somar((await ctx.admin.from("meta_anuncio_dia").select("gasto").eq("organizacao_id", ctx.orgId).eq("adset_id", c.adset_id)).data) : gastoCampanha;
      const erro = checarFim({
        novoFim,
        agora,
        inicio: vivo.start_time ? new Date(vivo.start_time) : null,
        fimCampanha: !mexerNaCampanha && campanhaViva.stop_time ? new Date(campanhaViva.stop_time) : null,
        total: totalConjunto ? Number(vivo.lifetime_budget) / menorUnidade(1, ctx.moeda) : totalCampanha ? Number(campanhaViva.lifetime_budget) / menorUnidade(1, ctx.moeda) : null,
        gasto,
        teto: ctx.teto,
        moeda: ctx.moeda,
        fuso: ctx.fuso,
      });
      if (erro) return { erro: alvos.length > 1 ? `${c.nome ?? c.adset_id}: ${erro}` : erro };
    }

    // A campanha primeiro (o conjunto não pode terminar depois dela), depois os conjuntos.
    if (mexerNaCampanha) await ctx.meta.atualizar(ctx.metaCampaignId, { stop_time: novoIso });
    for (const c of alvos) await ctx.meta.atualizar(c.adset_id, { end_time: novoIso });
    if (mexerNaCampanha) await ctx.admin.from("meta_campanhas").update({ fim: novoFim.toISOString() }).eq("organizacao_id", ctx.orgId).eq("campaign_id", ctx.metaCampaignId);
    await ctx.admin
      .from("meta_conjuntos")
      .update({ fim: novoFim.toISOString() })
      .eq("organizacao_id", ctx.orgId)
      .in(
        "adset_id",
        alvos.map((c) => c.adset_id),
      );
    await auditar(ctx, "campanha.fim_alterado", { objeto, alvo, conjuntos: alvos.map((c) => c.adset_id), de: alvos.map((c) => c.fim), para: novoFim.toISOString() });
    await refletir(ctx.admin, ctx.orgId, ctx.campanha.account_id);
    const quando = novoFim.toLocaleString("pt-BR", { timeZone: ctx.fuso, dateStyle: "short", timeStyle: "short" });
    return { mensagem: objeto === "campanha" ? `A campanha agora termina em ${quando}.` : `“${alvos[0].nome ?? alvo}” agora termina em ${quando}.` };
  } catch (e) {
    return { erro: mensagem(e) };
  }
}

// ───────────────────────────── Nome ─────────────────────────────

export async function renomear(_: Resultado, dados: FormData): Promise<Resultado> {
  const objeto = (["campanha", "conjunto", "anuncio"] as const).find((o) => o === dados.get("objeto")) ?? "anuncio";
  const alvo = String(dados.get("alvo"));
  const nome = String(dados.get("nome") ?? "").trim();
  if (nome.length < 2 || nome.length > 200) return { erro: "O nome precisa ter de 2 a 200 caracteres." };
  try {
    const ctx = await contexto(String(dados.get("organizacao_id")), String(dados.get("campanha")));
    const org = ctx.orgId;
    let antes: string | null;
    if (objeto === "campanha") {
      if (alvo !== ctx.metaCampaignId) return { erro: "Campanha inválida." };
      antes = ctx.campanha.nome;
    } else antes = objeto === "conjunto" ? conjuntoDa(ctx, alvo).nome : anuncioDa(ctx, alvo).nome;
    if (antes === nome) return { erro: "O nome é o mesmo de agora." };
    await ctx.meta.atualizar(alvo, { name: nome });
    if (objeto === "campanha") {
      await ctx.admin.from("meta_campanhas").update({ nome }).eq("organizacao_id", org).eq("campaign_id", alvo);
      await ctx.admin.from("meta_anuncios").update({ campaign_name: nome }).eq("organizacao_id", org).eq("campaign_id", alvo);
      if (ctx.montada) await ctx.admin.from("campanhas_assistente").update({ nome, atualizado_em: new Date().toISOString() }).eq("id", ctx.montada.id);
    } else if (objeto === "conjunto") {
      await ctx.admin.from("meta_conjuntos").update({ nome }).eq("organizacao_id", org).eq("adset_id", alvo);
      await ctx.admin.from("meta_anuncios").update({ adset_name: nome }).eq("organizacao_id", org).eq("adset_id", alvo);
      if (ctx.montada) await ctx.admin.from("conjuntos_assistente").update({ nome }).eq("organizacao_id", org).eq("meta_adset_id", alvo);
    } else await ctx.admin.from("meta_anuncios").update({ nome }).eq("organizacao_id", org).eq("ad_id", alvo);
    await auditar(ctx, `${objeto}.renomeado`, { alvo, de: antes, para: nome });
    await refletir(ctx.admin, ctx.orgId, ctx.campanha.account_id);
    return { mensagem: `Nome trocado para “${nome}”.` };
  } catch (e) {
    return { erro: mensagem(e) };
  }
}

// ───────────────────────────── Passar verba para outra campanha ─────────────────────────────

/** "campanha:<id>" ou "conjunto:<id>" (o orçamento de origem ou de destino). */
const lerLugar = (v: FormDataEntryValue | null) => {
  const [objeto, id] = String(v ?? "").split(":");
  if ((objeto !== "campanha" && objeto !== "conjunto") || !/^\d+$/.test(id ?? "")) return null;
  return { objeto: objeto as "campanha" | "conjunto", id };
};

async function conjuntosDaCampanha(admin: SupabaseClient, orgId: string, campaignId: string) {
  const { data } = await admin
    .from("meta_conjuntos")
    .select("adset_id, campaign_id, nome, status, effective_status, orcamento_diario, orcamento_total, inicio, fim, otimizacao, evento, publico")
    .eq("organizacao_id", orgId)
    .eq("campaign_id", campaignId);
  return (data ?? []) as EstruturaConjunto[];
}

/**
 * Tira `valor` do orçamento de origem (desta campanha) e põe no de destino (outra campanha da organização).
 * Primeiro reduz a origem, depois aumenta o destino; se o destino falhar, devolve a verba à origem.
 */
export async function transferirVerba(_: Resultado, dados: FormData): Promise<Resultado> {
  const origemLugar = lerLugar(dados.get("origem"));
  const destinoLugar = lerLugar(dados.get("destino"));
  const destinoCampanha = String(dados.get("destino_campanha") ?? "");
  const valor = numero(dados.get("valor"));
  if (!origemLugar || !destinoLugar) return { erro: "Escolha de onde sai e para onde vai a verba." };
  try {
    const ctx = await contexto(String(dados.get("organizacao_id")), String(dados.get("campanha")));
    const outra = await contexto(ctx.orgId, destinoCampanha);
    const origemOk = origemLugar.objeto === "campanha" ? origemLugar.id === ctx.metaCampaignId : ctx.conjuntos.some((c) => c.adset_id === origemLugar.id && !removido(c.effective_status));
    const destinoOk =
      destinoLugar.objeto === "campanha" ? destinoLugar.id === outra.metaCampaignId : outra.conjuntos.some((c) => c.adset_id === destinoLugar.id && !removido(c.effective_status));
    if (!origemOk || !destinoOk) return { erro: "A origem precisa ser desta campanha e o destino, da campanha escolhida." };

    const nomeDe = (c: Contexto, l: { objeto: string; id: string }) =>
      l.objeto === "campanha" ? (c.campanha.nome ?? l.id) : `${c.campanha.nome ?? c.metaCampaignId} › ${c.conjuntos.find((x) => x.adset_id === l.id)?.nome ?? l.id}`;
    const origem = await orcamentoAoVivo(ctx.meta, ctx.admin, ctx.orgId, origemLugar.objeto, origemLugar.id, ctx.metaCampaignId, nomeDe(ctx, origemLugar), ctx.conjuntos, ctx.moeda);
    const destino = await orcamentoAoVivo(outra.meta, outra.admin, outra.orgId, destinoLugar.objeto, destinoLugar.id, outra.metaCampaignId, nomeDe(outra, destinoLugar), await conjuntosDaCampanha(outra.admin, outra.orgId, outra.metaCampaignId), ctx.moeda);
    const plano = planoTransferencia(origem, destino, valor, ctx.teto, ctx.moeda, new Date());
    if ("erro" in plano) return { erro: plano.erro };

    const campo = origem.tipo === "total" ? "lifetime_budget" : "daily_budget";
    const coluna = origem.tipo === "total" ? "orcamento_total" : "orcamento_diario";
    await ctx.meta.atualizar(origem.id, { [campo]: menorUnidade(plano.origem, ctx.moeda) });
    try {
      await outra.meta.atualizar(destino.id, { [campo]: menorUnidade(plano.destino, ctx.moeda) });
    } catch (e) {
      const devolvida = await ctx.meta
        .atualizar(origem.id, { [campo]: menorUnidade(origem.valor, ctx.moeda) })
        .then(() => true)
        .catch(() => false);
      return {
        erro: `A Meta recusou a verba nova de “${destino.nome}”: ${mensagem(e)} ${
          devolvida ? "A verba da origem voltou ao que era." : `Atenção: a origem ficou com ${formatarMoeda(plano.origem, ctx.moeda)}; ajuste a verba dela de volta.`
        }`,
      };
    }
    const gravarLocal = (c: Contexto, l: Orcamento, novo: number) =>
      c.admin
        .from(l.objeto === "campanha" ? "meta_campanhas" : "meta_conjuntos")
        .update({ [coluna]: novo })
        .eq("organizacao_id", c.orgId)
        .eq(l.objeto === "campanha" ? "campaign_id" : "adset_id", l.id);
    await gravarLocal(ctx, origem, plano.origem);
    await gravarLocal(outra, destino, plano.destino);
    await anotarVerbaNoRascunho(ctx.admin, ctx.montada, ctx.metaCampaignId, origem.id, origem.tipo, plano.origem);
    await anotarVerbaNoRascunho(outra.admin, outra.montada, outra.metaCampaignId, destino.id, destino.tipo, plano.destino);
    await auditar(ctx, "campanha.verba_transferida", {
      origem: origem.id,
      destino: destino.id,
      destino_campanha: outra.metaCampaignId,
      valor,
      tipo: origem.tipo,
      origem_de: origem.valor,
      origem_para: plano.origem,
      destino_de: destino.valor,
      destino_para: plano.destino,
    });
    await refletir(ctx.admin, ctx.orgId, ctx.campanha.account_id);
    if (outra.campanha.account_id !== ctx.campanha.account_id) await refletir(outra.admin, outra.orgId, outra.campanha.account_id);
    const f = (v: number) => formatarMoeda(v, ctx.moeda);
    const sufixo = origem.tipo === "diario" ? " por dia" : " no total";
    return {
      mensagem: `Passou ${f(valor)}${sufixo}: “${origem.nome}” foi de ${f(origem.valor)} para ${f(plano.origem)}, e “${destino.nome}” de ${f(destino.valor)} para ${f(plano.destino)}.`,
    };
  } catch (e) {
    return { erro: mensagem(e) };
  }
}

// ───────────────────────────── Excluir ─────────────────────────────

/**
 * Exclui na Meta (não tem volta). Campanha que nunca gastou sai também da plataforma — leitura, metas e, se foi
 * montada aqui, o rascunho, os criativos e os arquivos — e a pessoa volta para a lista. Com gasto, tudo fica
 * como histórico (Desempenho, Balanço) e a campanha aparece como Excluída. Conjunto e anúncio ficam no
 * histórico como excluídos; o último de cada nível não se exclui (exclui-se o de cima).
 */
export async function excluir(_: Resultado, dados: FormData): Promise<Resultado> {
  const objeto = (["campanha", "conjunto", "anuncio"] as const).find((o) => o === dados.get("objeto")) ?? "anuncio";
  const alvo = String(dados.get("alvo"));
  const slug = String(dados.get("slug") ?? "");
  if (String(dados.get("confirmacao") ?? "").trim().toUpperCase() !== "EXCLUIR") return { erro: "Digite EXCLUIR para confirmar." };
  let voltarParaLista = false;
  try {
    const ctx = await contexto(String(dados.get("organizacao_id")), String(dados.get("campanha")), { antesDeAtivar: objeto === "campanha" });
    const org = ctx.orgId;
    const agora = new Date().toISOString();

    if (objeto === "campanha") {
      if (alvo !== ctx.metaCampaignId) return { erro: "Campanha inválida." };
      const nunca = ctx.montada && ctx.montada.status !== "ativa";
      const gasto = nunca ? 0 : somar((await ctx.admin.from("meta_campanha_dia").select("gasto").eq("organizacao_id", org).eq("campaign_id", alvo)).data);
      await ctx.meta.excluir(alvo);
      if (semGasto(gasto)) {
        for (const tabela of ["meta_anuncios", "meta_conjuntos", "meta_campanhas"]) await ctx.admin.from(tabela).delete().eq("organizacao_id", org).eq("campaign_id", alvo);
        await ctx.admin.from("metas_campanha").delete().eq("organizacao_id", org).eq("meta_campaign_id", alvo);
        if (ctx.montada) {
          const { data: arquivos } = await ctx.admin.from("criativos_assistente").select("arquivo_path").eq("campanha_id", ctx.montada.id);
          await ctx.admin.from("campanhas_assistente").delete().eq("id", ctx.montada.id).eq("organizacao_id", org);
          if (arquivos?.length) await ctx.admin.storage.from(BUCKET_UPLOADS).remove(arquivos.map((a) => a.arquivo_path));
        }
      } else {
        await ctx.admin.from("meta_campanhas").update({ status: "DELETED", effective_status: "DELETED", lido_em: agora }).eq("organizacao_id", org).eq("campaign_id", alvo);
        await ctx.admin.from("meta_conjuntos").update({ status: "DELETED", effective_status: "DELETED", lido_em: agora }).eq("organizacao_id", org).eq("campaign_id", alvo);
        await ctx.admin.from("meta_anuncios").update({ status: "DELETED", atualizado_em: agora }).eq("organizacao_id", org).eq("campaign_id", alvo);
      }
      await auditar(ctx, "campanha.excluida", { nome: ctx.campanha.nome, gasto, saiu_da_plataforma: semGasto(gasto) });
      if (semGasto(gasto)) voltarParaLista = true;
      else {
        await refletir(ctx.admin, org, ctx.campanha.account_id);
        return { mensagem: "Campanha excluída na Meta. O que ela gastou e trouxe continua no Desempenho e no Balanço; na lista, ela aparece como Excluída." };
      }
    } else if (objeto === "conjunto") {
      const c = conjuntoDa(ctx, alvo);
      const erro = erroAoExcluir("conjunto", ctx.conjuntos.filter((x) => !removido(x.effective_status)).length);
      if (erro) return { erro };
      await ctx.meta.excluir(alvo);
      await ctx.admin.from("meta_conjuntos").update({ status: "DELETED", effective_status: "DELETED", lido_em: agora }).eq("organizacao_id", org).eq("adset_id", alvo);
      await ctx.admin.from("meta_anuncios").update({ status: "DELETED", atualizado_em: agora }).eq("organizacao_id", org).eq("adset_id", alvo);
      await auditar(ctx, "conjunto.excluido", { conjunto: alvo, nome: c.nome });
      await refletir(ctx.admin, org, ctx.campanha.account_id);
      return { mensagem: `“${c.nome ?? alvo}” foi excluído na Meta, com os anúncios dele. O histórico continua no Desempenho.` };
    } else {
      const a = anuncioDa(ctx, alvo);
      const erro = erroAoExcluir("anuncio", ctx.anuncios.filter((x) => x.adset_id === a.adset_id && !removido(x.status)).length);
      if (erro) return { erro };
      await ctx.meta.excluir(alvo);
      await ctx.admin.from("meta_anuncios").update({ status: "DELETED", atualizado_em: agora }).eq("organizacao_id", org).eq("ad_id", alvo);
      await auditar(ctx, "anuncio.excluido", { anuncio: alvo, nome: a.nome });
      await refletir(ctx.admin, org, ctx.campanha.account_id);
      return { mensagem: `“${a.nome ?? alvo}” foi excluído na Meta. O histórico continua no Desempenho.` };
    }
  } catch (e) {
    return { erro: mensagem(e) };
  }
  // Fora do try: o redirect do Next funciona lançando um erro próprio.
  if (voltarParaLista) redirect(rotaOrg(slug, "/campanhas"));
  return null;
}

// ───────────────────────────── Trocar o evento de otimização ─────────────────────────────

/** Conjuntos montados aqui (para a posse antes da primeira leitura e para manter o assistente em dia). */
async function conjuntosMontados(ctx: Contexto) {
  if (!ctx.montada) return [];
  const { data } = await ctx.admin.from("conjuntos_assistente").select("id, meta_adset_id, publico_id").eq("organizacao_id", ctx.orgId).eq("campanha_id", ctx.montada.id);
  return data ?? [];
}

/**
 * A Meta não deixa trocar o evento de um conjunto publicado. Aqui: cria um conjunto igual com o evento novo
 * (mesmo público, datas e atribuição; orçamento total leva o que falta gastar), copia os anúncios (mesmos
 * criativos), liga o que estava ligado e exclui o antigo. Se a cópia falhar no meio, desfaz o conjunto novo.
 * Vale antes da primeira ativação também (aí tudo fica pausado, para a ativação da montagem).
 */
export async function trocarEvento(_: Resultado, dados: FormData): Promise<Resultado> {
  const alvo = String(dados.get("alvo"));
  const evento = String(dados.get("evento"));
  if (!(evento in EVENTOS)) return { erro: "Escolha o evento." };
  try {
    const ctx = await contexto(String(dados.get("organizacao_id")), String(dados.get("campanha")), { antesDeAtivar: true });
    const org = ctx.orgId;
    const montados = await conjuntosMontados(ctx);
    const lido = ctx.conjuntos.find((c) => c.adset_id === alvo);
    if (lido && removido(lido.effective_status)) return { erro: "Este conjunto foi excluído ou arquivado na Meta." };
    if (!lido && !montados.some((m) => m.meta_adset_id === alvo)) return { erro: "Este conjunto não é desta campanha." };

    const original = await ctx.meta.get<ConjuntoVivo>(alvo, { fields: CAMPOS_CONJUNTO_COPIA });
    const gasto = somar((await ctx.admin.from("meta_anuncio_dia").select("gasto").eq("organizacao_id", org).eq("adset_id", alvo)).data);
    const plano = payloadTrocaEvento(original, ctx.metaCampaignId, evento, gasto, ctx.moeda, new Date());
    if ("erro" in plano) return { erro: plano.erro };
    const { data: doConjunto } = await ctx.meta.get<{ data?: Array<{ id: string; name?: string; status?: string; creative?: { id?: string } }> }>(`${alvo}/ads`, {
      fields: "id,name,status,creative{id}",
      limit: "100",
    });
    const anuncios = (doConjunto ?? []).filter((a) => a.creative?.id && a.status !== "DELETED" && a.status !== "ARCHIVED");
    if (!anuncios.length) return { erro: "O conjunto não tem anúncios para levar ao conjunto novo." };

    const conta = ctx.campanha.account_id;
    await ctx.meta.criar(conta, "adsets", plano.payload, true); // a Meta confere antes de criar
    const criado = await ctx.meta.criar(conta, "adsets", plano.payload);
    if (!criado.id) throw new Error("A Meta não devolveu o id do conjunto novo.");
    const novoId = criado.id;
    const ligar = original.status === "ACTIVE" && (!ctx.montada || ctx.montada.status === "ativa");
    const pares: Array<{ antigo: string; novo: string; ligado: boolean }> = [];
    try {
      for (const a of anuncios) {
        const ad = await ctx.meta.criar(conta, "ads", { name: a.name ?? "Anúncio", adset_id: novoId, creative: { creative_id: a.creative!.id }, status: "PAUSED" });
        if (!ad.id) throw new Error(`A Meta não devolveu o id do anúncio ${a.name ?? a.id}.`);
        pares.push({ antigo: a.id, novo: ad.id, ligado: a.status === "ACTIVE" });
      }
      if (ligar) {
        for (const p of pares.filter((x) => x.ligado)) await ctx.meta.ativar(p.novo);
        await ctx.meta.ativar(novoId);
      }
    } catch (e) {
      const desfeito = await ctx.meta
        .excluir(novoId)
        .then(() => true)
        .catch(() => false);
      return {
        erro: `Não consegui levar os anúncios para o conjunto novo: ${mensagem(e)} ${desfeito ? "O conjunto novo foi desfeito; o antigo continua como estava." : "Atenção: o conjunto novo ficou pausado na Meta; exclua-o aqui."}`,
      };
    }
    let aviso = "";
    try {
      await ctx.meta.excluir(alvo);
    } catch (e) {
      aviso = ` Atenção: o conjunto antigo não foi excluído (${mensagem(e)}). Pause ou exclua o antigo aqui, para os dois não ficarem no ar.`;
    }

    // Leitura local na hora (a releitura da conta confirma em 2 minutos).
    const agora = new Date().toISOString();
    const verbaNova = plano.payload as { lifetime_budget?: number; daily_budget?: number; start_time?: string; end_time?: string };
    const unidade = menorUnidade(1, ctx.moeda) || 1;
    await ctx.admin.from("meta_conjuntos").upsert({
      organizacao_id: org,
      account_id: conta,
      adset_id: novoId,
      campaign_id: ctx.metaCampaignId,
      nome: original.name ?? lido?.nome ?? null,
      status: ligar ? "ACTIVE" : "PAUSED",
      effective_status: ligar ? "ACTIVE" : "PAUSED",
      orcamento_diario: verbaNova.daily_budget ? verbaNova.daily_budget / unidade : null,
      orcamento_total: verbaNova.lifetime_budget ? verbaNova.lifetime_budget / unidade : null,
      inicio: verbaNova.start_time ?? null,
      fim: verbaNova.end_time ?? null,
      otimizacao: "OFFSITE_CONVERSIONS",
      evento,
      publico: resumirPublico(original.targeting),
      lido_em: agora,
    });
    if (!aviso) {
      await ctx.admin.from("meta_conjuntos").update({ status: "DELETED", effective_status: "DELETED", lido_em: agora }).eq("organizacao_id", org).eq("adset_id", alvo);
      await ctx.admin.from("meta_anuncios").update({ status: "DELETED", atualizado_em: agora }).eq("organizacao_id", org).eq("adset_id", alvo);
    }
    for (const p of pares) {
      const { data: velho } = await ctx.admin.from("meta_anuncios").select("*").eq("organizacao_id", org).eq("ad_id", p.antigo).maybeSingle();
      if (velho)
        await ctx.admin
          .from("meta_anuncios")
          .upsert({ ...velho, ad_id: p.novo, adset_id: novoId, status: ligar && p.ligado ? "PENDING_REVIEW" : "PAUSED", atualizado_em: agora }, { onConflict: "organizacao_id,account_id,ad_id" });
    }
    // Montada aqui: o assistente passa a apontar para o conjunto e os anúncios novos (a ativação e os testes usam).
    const montado = montados.find((m) => m.meta_adset_id === alvo);
    if (montado && ctx.montada) {
      await ctx.admin.from("conjuntos_assistente").update({ meta_adset_id: novoId }).eq("id", montado.id);
      for (const p of pares) await ctx.admin.from("anuncios_assistente").update({ meta_ad_id: p.novo }).eq("organizacao_id", org).eq("conjunto_id", montado.id).eq("meta_ad_id", p.antigo);
      const r = (ctx.montada.rascunho ?? {}) as Record<string, unknown>;
      await ctx.admin
        .from("campanhas_assistente")
        .update({
          ...(ctx.montada.meta_adset_id === alvo ? { meta_adset_id: novoId } : {}),
          ...(montados.length === 1 ? { rascunho: { ...r, evento } } : {}),
          atualizado_em: agora,
        })
        .eq("id", ctx.montada.id);
    }
    await auditar(ctx, "conjunto.evento_trocado", { conjunto_antigo: alvo, conjunto_novo: novoId, evento, anuncios: pares });
    await refletir(ctx.admin, org, conta);
    const nomeEvento = EVENTOS[evento as keyof typeof EVENTOS];
    return {
      mensagem: `Conjunto recriado otimizando para “${nomeEvento}”, com ${pares.length === 1 ? "o anúncio" : `os ${pares.length} anúncios`} de antes.${
        ligar ? " A Meta analisa os anúncios de novo e recomeça o aprendizado." : " Ficou pausado, como estava."
      }${aviso}`,
    };
  } catch (e) {
    return { erro: mensagem(e) };
  }
}

// ───────────────────────────── Trocar o público ─────────────────────────────

/**
 * Novo público e exclusões de um conjunto montado aqui, com o mesmo modelo da montagem (público salvo ou o
 * “público rápido” da campanha). A Meta recomeça o aprendizado. Campanha do Gerenciador: no Gerenciador.
 */
export async function trocarPublico(_: Resultado, dados: FormData): Promise<Resultado> {
  const alvo = String(dados.get("alvo"));
  const escolhido = String(dados.get("publico") ?? "rapido");
  const excluirIds = dados.getAll("excluir").map(String);
  try {
    const ctx = await contexto(String(dados.get("organizacao_id")), String(dados.get("campanha")), { antesDeAtivar: true });
    if (!ctx.montada) return { erro: "O público de campanhas criadas no Gerenciador ainda é mudado no Gerenciador." };
    const montados = await conjuntosMontados(ctx);
    const montado = montados.find((m) => m.meta_adset_id === alvo);
    const lido = ctx.conjuntos.find((c) => c.adset_id === alvo);
    if (!montado) return { erro: "Este conjunto não foi montado aqui: mude o público no Gerenciador." };
    if (lido && removido(lido.effective_status)) return { erro: "Este conjunto foi excluído ou arquivado na Meta." };

    const { data: lista } = await ctx.admin.from("publicos").select("id, nome, tipo, definicao, meta_audience_id, meta_tamanho, situacao").eq("organizacao_id", ctx.orgId);
    const publicos = (lista ?? []) as Publico[];
    const porId = new Map(publicos.map((p) => [p.id, p]));
    const publico = escolhido === "rapido" ? null : (porId.get(escolhido) ?? null);
    if (escolhido !== "rapido" && !publico) return { erro: "Público não encontrado." };
    const motivo = publico ? prontoParaUsar(publico) : null;
    if (motivo) return { erro: motivo };
    const excluidos: Publico[] = [];
    for (const id of excluirIds) {
      const p = porId.get(id);
      if (!p || p.tipo === "detalhado") return { erro: "Só públicos de clientes, site ou semelhantes podem ser excluídos." };
      if (!p.meta_audience_id) return { erro: `“${p.nome}” ainda não foi criado na Meta.` };
      if (p.id === publico?.id) return { erro: `“${p.nome}” está ao mesmo tempo incluído e excluído.` };
      excluidos.push(p);
    }
    const r = Rascunho.safeParse(ctx.montada.rascunho);
    const rapido = r.success
      ? { paises: r.data.paises, idade_min: r.data.idade_min, idade_max: r.data.idade_max, advantage: r.data.publico_advantage }
      : { paises: ["BR"], idade_min: 18, idade_max: 65, advantage: true };
    const targeting = targetingDoPublico(
      publico,
      rapido,
      excluidos.map((p) => p.meta_audience_id!),
    );
    await ctx.meta.atualizar(alvo, { targeting });

    // Resumo local com os nomes (a Meta devolve os nomes na próxima leitura).
    const nomes = new Map(publicos.filter((p) => p.meta_audience_id).map((p) => [p.meta_audience_id!, p.nome]));
    const comNomes = JSON.parse(JSON.stringify(targeting)) as { custom_audiences?: Array<{ id: string; name?: string }>; excluded_custom_audiences?: Array<{ id: string; name?: string }> };
    for (const lista of [comNomes.custom_audiences, comNomes.excluded_custom_audiences]) for (const x of lista ?? []) x.name = nomes.get(x.id) ?? x.id;
    await ctx.admin.from("meta_conjuntos").update({ publico: resumirPublico(comNomes) }).eq("organizacao_id", ctx.orgId).eq("adset_id", alvo);
    await ctx.admin.from("conjuntos_assistente").update({ publico_id: publico?.id ?? null }).eq("id", montado.id);
    // Com um conjunto só, o rascunho acompanha (é dele que sai a cópia ao duplicar).
    if (montados.length === 1)
      await ctx.admin
        .from("campanhas_assistente")
        .update({ rascunho: { ...((ctx.montada.rascunho ?? {}) as Record<string, unknown>), publicos: publico ? [publico.id] : [], excluir: excluirIds }, atualizado_em: new Date().toISOString() })
        .eq("id", ctx.montada.id);
    await auditar(ctx, "conjunto.publico_trocado", { conjunto: alvo, publico: publico?.id ?? "rapido", excluir: excluirIds });
    await refletir(ctx.admin, ctx.orgId, ctx.campanha.account_id);
    return {
      mensagem: `Público de “${lido?.nome ?? alvo}” trocado para ${publico ? `“${publico.nome}”` : "o público rápido"}${
        excluidos.length ? `, excluindo ${excluidos.map((p) => `“${p.nome}”`).join(" e ")}` : ", sem exclusões"
      }. A Meta recomeça o aprendizado do conjunto.`,
    };
  } catch (e) {
    return { erro: mensagem(e) };
  }
}
