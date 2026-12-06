import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { lerSegredo, type SegredoMeta } from "@/lib/conexoes/segredos";
import { ClienteMetaEscrita } from "@/lib/integracoes/metaEscrita";
import type { ResultadoJob, Sincronizacao } from "@/lib/jobs/tipos";
import type { Publico } from "@/lib/publicos/modelo";
import {
  payloadAnuncio,
  payloadCampanha,
  payloadConjunto,
  payloadCriativo,
  planoConjuntos,
  problemasDosCriativos,
  Rascunho,
  validarRascunho,
  type ConfigPublicacao,
  type CriativoRascunho,
} from "./modelo";

// Publicação de uma campanha do assistente (job da fila, alvo = id da campanha). Passos idempotentes — o id
// de cada objeto criado na Meta é gravado na hora, então uma retomada continua de onde parou sem duplicar:
//   1. mídias: vídeo vai por URL assinada (a Meta baixa), imagem vai em base64;
//   2. espera o processamento dos vídeos e pega a miniatura (reenfileira com atraso enquanto processa);
//   3. campanha → um conjunto por público → criativo de cada peça → anúncio de cada peça em cada conjunto,
//      tudo PAUSADO (com mais de um público, o orçamento fica na campanha).
// Ativar é outro passo (ação na tela), nunca automático.
// Campanha já ativa: o mesmo job cria só os anúncios novos (e as edições) — ver executarAdicao.

export const BUCKET_UPLOADS = "uploads-criativos";
const ESPERA_VIDEO_S = 30;

interface CriativoLinha extends CriativoRascunho {
  arquivo_path: string;
  mime: string | null;
  status: string;
  meta_video_id: string | null;
  meta_image_hash: string | null;
  meta_thumb_url: string | null;
  meta_creative_id: string | null;
  meta_ad_id: string | null;
  substitui_criativo_id: string | null;
  troca: "agora" | "na_aprovacao" | "expirada";
  troca_concluida_em: string | null;
  criado_em: string;
}

/** Alvo do acompanhamento de aprovação (fila separada da publicação, para não segurar publicações novas). */
export const alvoAprovacao = (campanhaId: string) => `${campanhaId}:aprovacao`;
const ESPERA_APROVACAO_S = 600;
const LIMITE_APROVACAO_MS = 72 * 3600_000;

export async function carregarContextoPublicacao(admin: SupabaseClient, organizacaoId: string, campanhaId: string) {
  const [{ data: campanha }, { data: criativos }, { data: config }, { data: org }, { data: conexao }, { data: publicos }] = await Promise.all([
    admin.from("campanhas_assistente").select("*").eq("id", campanhaId).eq("organizacao_id", organizacaoId).maybeSingle(),
    admin.from("criativos_assistente").select("*").eq("campanha_id", campanhaId).eq("organizacao_id", organizacaoId).order("ordem").order("criado_em"),
    admin.from("config_publicacao").select("*").eq("organizacao_id", organizacaoId).maybeSingle(),
    admin.from("organizacoes").select("fuso, moeda").eq("id", organizacaoId).single(),
    admin.from("conexoes").select("id, status").eq("organizacao_id", organizacaoId).eq("tipo", "meta_publicacao").maybeSingle(),
    admin.from("publicos").select("id, nome, tipo, definicao, meta_audience_id, meta_tamanho, situacao").eq("organizacao_id", organizacaoId),
  ]);
  if (!campanha) throw new Error("Campanha não encontrada nesta organização.");
  const segredo = conexao ? await lerSegredo<SegredoMeta>(admin, organizacaoId, conexao.id) : null;
  if (!segredo) throw new Error("Organização sem conexão de publicação na Meta (Configurações → Meta (publicação)).");
  const { data: conta } = config?.account_id
    ? await admin.from("contas_anuncio").select("moeda, fuso").eq("organizacao_id", organizacaoId).eq("account_id", config.account_id).maybeSingle()
    : { data: null };
  return {
    campanha,
    criativos: (criativos ?? []) as CriativoLinha[],
    config: config ? ({ ...config, teto_verba_diaria: Number(config.teto_verba_diaria) } as ConfigPublicacao) : null,
    fuso: (conta?.fuso as string) || (org?.fuso as string) || "America/Sao_Paulo",
    moeda: (conta?.moeda as string) || (org?.moeda as string) || "BRL",
    token: segredo.token,
    publicos: (publicos ?? []) as Publico[],
  };
}

export async function executarPublicacao(admin: SupabaseClient, s: Sincronizacao, temTempo: () => boolean): Promise<ResultadoJob> {
  const vigia = s.alvo.endsWith(":aprovacao");
  const ctx = await carregarContextoPublicacao(admin, s.organizacao_id, vigia ? s.alvo.slice(0, -":aprovacao".length) : s.alvo);
  if (vigia) return acompanharAprovacao(admin, s, ctx);
  if (ctx.campanha.status === "ativa") return executarAdicao(admin, s, ctx, temTempo);
  const { campanha, criativos, config, fuso, moeda, publicos } = ctx;
  const atualizarCampanha = (campos: Record<string, unknown>) =>
    admin.from("campanhas_assistente").update({ ...campos, atualizado_em: new Date().toISOString() }).eq("id", campanha.id);
  const atualizarCriativo = (id: string, campos: Record<string, unknown>) => admin.from("criativos_assistente").update(campos).eq("id", id).eq("organizacao_id", s.organizacao_id);

  try {
    // Revalida no servidor (as mesmas regras da tela; o início no passado só vale para quem ainda não criou nada).
    const { rascunho, problemas } = validarRascunho(campanha.rascunho, criativos, config, fuso, campanha.meta_campaign_id ? new Date(0) : new Date(), publicos);
    if (!rascunho || !config || problemas.length) throw new Error(problemas.map((p) => p.texto).join(" "));
    const accountId = config.account_id!;
    await atualizarCampanha({ status: "criando", erro: null, account_id: accountId });
    const meta = new ClienteMetaEscrita({ token: ctx.token, admin, organizacaoId: s.organizacao_id, campanhaId: campanha.id, usuarioId: campanha.criado_por });

    // 1. Mídias
    for (const c of criativos) {
      if (!temTempo()) return { status: "continuar", cursor: { fase: "midias" }, linhas: 0 };
      if (c.tipo === "video" && !c.meta_video_id) {
        const { data: assinada, error } = await admin.storage.from(BUCKET_UPLOADS).createSignedUrl(c.arquivo_path, 3600);
        if (error || !assinada) throw new Error(`Arquivo de “${c.nome}” não encontrado no Storage.`);
        const id = await meta.enviarVideo(accountId, assinada.signedUrl, c.nome);
        await atualizarCriativo(c.id, { meta_video_id: id, status: "enviado", erro: null });
        c.meta_video_id = id;
      }
      if (c.tipo === "imagem" && !c.meta_image_hash) {
        const { data: arquivo, error } = await admin.storage.from(BUCKET_UPLOADS).download(c.arquivo_path);
        if (error || !arquivo) throw new Error(`Arquivo de “${c.nome}” não encontrado no Storage.`);
        const hash = await meta.enviarImagem(accountId, Buffer.from(await arquivo.arrayBuffer()).toString("base64"), c.nome);
        await atualizarCriativo(c.id, { meta_image_hash: hash, status: "processado", erro: null });
        c.meta_image_hash = hash;
      }
    }

    // 2. Processamento dos vídeos (a Meta leva de segundos a alguns minutos)
    for (const c of criativos.filter((x) => x.tipo === "video" && !x.meta_thumb_url)) {
      const { situacao } = await meta.situacaoVideo(c.meta_video_id!);
      if (situacao === "error") throw new Error(`A Meta não conseguiu processar o vídeo “${c.nome}”. Confira o arquivo (MP4/MOV, até 50 MB) e envie de novo.`);
      if (situacao !== "ready") return { status: "continuar", cursor: { fase: "processando" }, linhas: 0, atrasoSegundos: ESPERA_VIDEO_S };
      const thumb = await meta.miniaturaVideo(c.meta_video_id!);
      if (!thumb) return { status: "continuar", cursor: { fase: "miniatura" }, linhas: 0, atrasoSegundos: ESPERA_VIDEO_S };
      await atualizarCriativo(c.id, { meta_thumb_url: thumb, status: "processado" });
      c.meta_thumb_url = thumb;
    }

    // 3. Campanha → conjuntos (um por público) → criativos → anúncios em cada conjunto (tudo pausado)
    const plano = planoConjuntos(campanha.nome, rascunho, publicos);
    const orcamentoNaCampanha = plano.length > 1;
    const porId = new Map(publicos.map((p) => [p.id, p]));
    const excluirMetaIds = rascunho.excluir.map((id) => porId.get(id)?.meta_audience_id).filter((x): x is string => !!x);

    let campaignId = campanha.meta_campaign_id as string | null;
    if (!campaignId) {
      campaignId = (await meta.criar(accountId, "campaigns", payloadCampanha(campanha.nome, rascunho, moeda, orcamentoNaCampanha))).id!;
      await atualizarCampanha({ meta_campaign_id: campaignId });
    }

    const { data: existentes } = await admin.from("conjuntos_assistente").select("*").eq("campanha_id", campanha.id).eq("organizacao_id", s.organizacao_id);
    const conjuntos: Array<{ id: string; meta_adset_id: string | null }> = [];
    for (const [ordem, item] of plano.entries()) {
      let linha = (existentes ?? []).find((x) => x.ordem === ordem);
      if (!linha) {
        const { data, error } = await admin
          .from("conjuntos_assistente")
          .insert({ organizacao_id: s.organizacao_id, campanha_id: campanha.id, publico_id: item.publico?.id ?? null, ordem, nome: item.nome })
          .select("*")
          .single();
        if (error || !data) throw new Error(`Não foi possível registrar o conjunto: ${error?.message}`);
        linha = data;
      }
      if (!linha.meta_adset_id) {
        const adsetId = (await meta.criar(accountId, "adsets", payloadConjunto(item.nome, campaignId, rascunho, config, moeda, fuso, item.publico, excluirMetaIds, orcamentoNaCampanha))).id!;
        await admin.from("conjuntos_assistente").update({ meta_adset_id: adsetId }).eq("id", linha.id);
        // O primeiro conjunto criado trava a edição da campanha (RLS de campanhas_assistente).
        if (!campanha.meta_adset_id) {
          await atualizarCampanha({ meta_adset_id: adsetId });
          campanha.meta_adset_id = adsetId;
        }
        linha = { ...linha, meta_adset_id: adsetId };
      }
      conjuntos.push({ id: linha.id, meta_adset_id: linha.meta_adset_id });
    }

    const { data: anunciosExistentes } = await admin.from("anuncios_assistente").select("criativo_id, conjunto_id, meta_ad_id").eq("organizacao_id", s.organizacao_id).in("conjunto_id", conjuntos.map((c) => c.id));
    const jaCriado = new Set((anunciosExistentes ?? []).filter((x) => x.meta_ad_id).map((x) => `${x.criativo_id}:${x.conjunto_id}`));
    let criados = 0;
    for (const c of criativos) {
      if (!temTempo()) return { status: "continuar", cursor: { fase: "anuncios" }, linhas: criados };
      let creativeId = c.meta_creative_id;
      if (!creativeId) {
        creativeId = (await meta.criar(accountId, "adcreatives", payloadCriativo(c, rascunho, config, { video_id: c.meta_video_id, thumb_url: c.meta_thumb_url, image_hash: c.meta_image_hash }))).id!;
        await atualizarCriativo(c.id, { meta_creative_id: creativeId });
      }
      for (const cj of conjuntos) {
        if (jaCriado.has(`${c.id}:${cj.id}`)) continue;
        const adId = (await meta.criar(accountId, "ads", payloadAnuncio(c, cj.meta_adset_id!, creativeId))).id!;
        const { error } = await admin
          .from("anuncios_assistente")
          .upsert({ organizacao_id: s.organizacao_id, criativo_id: c.id, conjunto_id: cj.id, meta_ad_id: adId }, { onConflict: "criativo_id,conjunto_id" });
        if (error) throw new Error(`Anúncio criado na Meta (${adId}), mas não foi possível registrar: ${error.message}`);
        criados++;
      }
      await atualizarCriativo(c.id, { status: "criado" });
    }
    await atualizarCampanha({ status: "criada", erro: null });
    return { status: "pronto", linhas: criados };
  } catch (e) {
    await atualizarCampanha({ status: "erro", erro: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

// ───────────────────────────── Anúncios novos em campanha ativa ─────────────────────────────

const ESTADOS_REMOVIDOS = ["DELETED", "ARCHIVED"];

/**
 * Campanha já no ar: cria os criativos que ainda não viraram anúncio (enviados depois, ou edições de um anúncio
 * publicado) em cada conjunto vivo da campanha, e já ativa — a pessoa confirmou na tela. Edição: depois que o
 * anúncio novo está criado e ativo, o anúncio que ele substitui é pausado. A campanha continua “ativa”; erro
 * fica no criativo e no aviso da campanha. Mesmos passos idempotentes da publicação.
 */
async function executarAdicao(admin: SupabaseClient, s: Sincronizacao, ctx: Awaited<ReturnType<typeof carregarContextoPublicacao>>, temTempo: () => boolean): Promise<ResultadoJob> {
  const { campanha, config, criativos } = ctx;
  const org = s.organizacao_id;
  const atualizarCriativo = (id: string, campos: Record<string, unknown>) => admin.from("criativos_assistente").update(campos).eq("id", id).eq("organizacao_id", org);
  const novos = criativos.filter((c) => c.status !== "criado");
  let atual: CriativoLinha | null = null;
  try {
    if (!novos.length) return { status: "pronto", linhas: 0 };
    if (!config?.account_id || !config.page_id) throw new Error("Complete a configuração de publicação (conta e Página) em Configurações.");
    const r = Rascunho.safeParse(campanha.rascunho);
    if (!r.success) throw new Error("Não consegui ler o destino da campanha. Informe a página de destino em cada anúncio novo.");
    const problemas = problemasDosCriativos(criativos);
    if (problemas.length) throw new Error(problemas.map((p) => p.texto).join(" "));
    const accountId = campanha.account_id ?? config.account_id;
    const meta = new ClienteMetaEscrita({ token: ctx.token, admin, organizacaoId: org, campanhaId: campanha.id, metaCampaignId: campanha.meta_campaign_id, usuarioId: campanha.criado_por });

    // Conjuntos vivos: os montados aqui que a leitura não tem como excluídos ou arquivados.
    const [{ data: conjuntosMontados }, { data: lidos }] = await Promise.all([
      admin.from("conjuntos_assistente").select("id, meta_adset_id").eq("campanha_id", campanha.id).eq("organizacao_id", org).not("meta_adset_id", "is", null),
      admin.from("meta_conjuntos").select("adset_id, effective_status").eq("organizacao_id", org).eq("campaign_id", campanha.meta_campaign_id),
    ]);
    const removidos = new Set((lidos ?? []).filter((l) => ESTADOS_REMOVIDOS.includes(l.effective_status ?? "")).map((l) => l.adset_id));
    const conjuntos = (conjuntosMontados ?? []).filter((c) => !removidos.has(c.meta_adset_id!));
    if (!conjuntos.length) throw new Error("A campanha não tem conjunto no ar para receber os anúncios.");

    // 1. Mídias (as edições já têm: reaproveitam a do anúncio original)
    for (const c of novos) {
      atual = c;
      if (!temTempo()) return { status: "continuar", cursor: { fase: "midias" }, linhas: 0 };
      if (c.tipo === "video" && !c.meta_video_id) {
        const { data: assinada, error } = await admin.storage.from(BUCKET_UPLOADS).createSignedUrl(c.arquivo_path, 3600);
        if (error || !assinada) throw new Error(`Arquivo de “${c.nome}” não encontrado no Storage.`);
        c.meta_video_id = await meta.enviarVideo(accountId, assinada.signedUrl, c.nome);
        await atualizarCriativo(c.id, { meta_video_id: c.meta_video_id, status: "enviado", erro: null });
      }
      if (c.tipo === "imagem" && !c.meta_image_hash) {
        const { data: arquivo, error } = await admin.storage.from(BUCKET_UPLOADS).download(c.arquivo_path);
        if (error || !arquivo) throw new Error(`Arquivo de “${c.nome}” não encontrado no Storage.`);
        c.meta_image_hash = await meta.enviarImagem(accountId, Buffer.from(await arquivo.arrayBuffer()).toString("base64"), c.nome);
        await atualizarCriativo(c.id, { meta_image_hash: c.meta_image_hash, status: "processado", erro: null });
      }
    }
    // 2. Vídeos processados
    for (const c of novos.filter((x) => x.tipo === "video" && !x.meta_thumb_url)) {
      atual = c;
      const { situacao } = await meta.situacaoVideo(c.meta_video_id!);
      if (situacao === "error") throw new Error(`A Meta não conseguiu processar o vídeo “${c.nome}”. Confira o arquivo (MP4/MOV, até 50 MB) e envie de novo.`);
      if (situacao !== "ready") return { status: "continuar", cursor: { fase: "processando" }, linhas: 0, atrasoSegundos: ESPERA_VIDEO_S };
      const thumb = await meta.miniaturaVideo(c.meta_video_id!);
      if (!thumb) return { status: "continuar", cursor: { fase: "miniatura" }, linhas: 0, atrasoSegundos: ESPERA_VIDEO_S };
      c.meta_thumb_url = thumb;
      await atualizarCriativo(c.id, { meta_thumb_url: thumb, status: "processado" });
    }

    // 3. Criativo → anúncio em cada conjunto vivo → ativa → pausa o substituído
    const { data: existentes } = await admin
      .from("anuncios_assistente")
      .select("criativo_id, conjunto_id, meta_ad_id")
      .eq("organizacao_id", org)
      .in(
        "conjunto_id",
        conjuntos.map((c) => c.id),
      );
    const jaCriado = new Set((existentes ?? []).filter((x) => x.meta_ad_id).map((x) => `${x.criativo_id}:${x.conjunto_id}`));
    let criados = 0;
    let aguardarAprovacao = false;
    for (const c of novos) {
      atual = c;
      if (!temTempo()) return { status: "continuar", cursor: { fase: "anuncios" }, linhas: criados };
      if (!c.meta_creative_id) {
        c.meta_creative_id = (await meta.criar(accountId, "adcreatives", payloadCriativo(c, r.data, config, { video_id: c.meta_video_id, thumb_url: c.meta_thumb_url, image_hash: c.meta_image_hash }))).id!;
        await atualizarCriativo(c.id, { meta_creative_id: c.meta_creative_id });
      }
      for (const cj of conjuntos) {
        if (jaCriado.has(`${c.id}:${cj.id}`)) continue;
        const adId = (await meta.criar(accountId, "ads", payloadAnuncio(c, cj.meta_adset_id!, c.meta_creative_id))).id!;
        const { error } = await admin.from("anuncios_assistente").upsert({ organizacao_id: org, criativo_id: c.id, conjunto_id: cj.id, meta_ad_id: adId }, { onConflict: "criativo_id,conjunto_id" });
        if (error) throw new Error(`Anúncio criado na Meta (${adId}), mas não foi possível registrar: ${error.message}`);
        await meta.ativar(adId);
        criados++;
      }
      if (c.substitui_criativo_id && c.troca === "na_aprovacao") {
        aguardarAprovacao = true;
      } else if (c.substitui_criativo_id) {
        await pausarSubstituido(admin, meta, org, c.substitui_criativo_id);
        await atualizarCriativo(c.id, { troca_concluida_em: new Date().toISOString() });
      }
      await atualizarCriativo(c.id, { status: "criado", erro: null });
    }
    await admin.from("campanhas_assistente").update({ erro: null, atualizado_em: new Date().toISOString() }).eq("id", campanha.id);
    // Os anúncios novos aparecem em Conjuntos e anúncios depois da releitura da conta.
    await admin.rpc("enfileirar_sincronizacao", { p_org: org, p_tipo: "meta", p_alvo: accountId, p_modo: "manual", p_atraso: 60 });
    if (aguardarAprovacao)
      await admin.rpc("enfileirar_sincronizacao", { p_org: org, p_tipo: "meta_publicacao", p_alvo: alvoAprovacao(campanha.id), p_modo: "manual", p_atraso: ESPERA_APROVACAO_S });
    return { status: "pronto", linhas: criados };
  } catch (e) {
    const texto = e instanceof Error ? e.message : String(e);
    if (atual) await atualizarCriativo(atual.id, { status: "erro", erro: texto });
    await admin.from("campanhas_assistente").update({ erro: `Anúncios novos: ${texto}`, atualizado_em: new Date().toISOString() }).eq("id", campanha.id);
    throw e;
  }
}

/** Pausa os anúncios de um criativo substituído. Já excluído ou pausado na Meta: segue (a pausa é só para não ficarem os dois no ar). */
async function pausarSubstituido(admin: SupabaseClient, meta: ClienteMetaEscrita, org: string, criativoId: string) {
  const { data: antigos } = await admin.from("anuncios_assistente").select("meta_ad_id").eq("organizacao_id", org).eq("criativo_id", criativoId).not("meta_ad_id", "is", null);
  for (const a of antigos ?? []) await meta.pausar(a.meta_ad_id!).catch((e) => console.error("[adicao] pausar substituído", a.meta_ad_id, (e as Error).message));
}

/**
 * Edições com “pausar quando aprovar”: a cada 10 minutos, lê na Meta a veiculação dos anúncios novos. O primeiro que
 * estiver ACTIVE (aprovado e veiculando) faz pausar os anúncios do criativo antigo. Sem aprovação em 72 h, desiste: o
 * antigo continua no ar.
 */
async function acompanharAprovacao(admin: SupabaseClient, s: Sincronizacao, ctx: Awaited<ReturnType<typeof carregarContextoPublicacao>>): Promise<ResultadoJob> {
  const org = s.organizacao_id;
  const { campanha } = ctx;
  const esperando = ctx.criativos.filter((c) => c.substitui_criativo_id && c.status === "criado" && c.troca === "na_aprovacao" && !c.troca_concluida_em);
  if (!esperando.length || campanha.status !== "ativa") return { status: "pronto", linhas: 0 };
  const meta = new ClienteMetaEscrita({ token: ctx.token, admin, organizacaoId: org, campanhaId: campanha.id, metaCampaignId: campanha.meta_campaign_id, usuarioId: campanha.criado_por });
  let pausados = 0;
  let restantes = 0;
  for (const c of esperando) {
    if (Date.now() - Date.parse(c.criado_em) > LIMITE_APROVACAO_MS) {
      await admin.from("criativos_assistente").update({ troca: "expirada" }).eq("id", c.id).eq("organizacao_id", org);
      continue;
    }
    const { data: novos } = await admin.from("anuncios_assistente").select("meta_ad_id").eq("organizacao_id", org).eq("criativo_id", c.id).not("meta_ad_id", "is", null);
    const situacoes = await Promise.all(
      (novos ?? []).map((a) =>
        meta
          .get<{ effective_status?: string }>(a.meta_ad_id!, { fields: "effective_status" })
          .then((r) => r.effective_status ?? null)
          .catch(() => null),
      ),
    );
    if (situacoes.includes("ACTIVE")) {
      await pausarSubstituido(admin, meta, org, c.substitui_criativo_id!);
      await admin.from("criativos_assistente").update({ troca_concluida_em: new Date().toISOString() }).eq("id", c.id).eq("organizacao_id", org);
      pausados++;
    } else restantes++;
  }
  if (pausados && campanha.account_id)
    await admin.rpc("enfileirar_sincronizacao", { p_org: org, p_tipo: "meta", p_alvo: campanha.account_id, p_modo: "manual", p_atraso: 60 });
  return restantes ? { status: "continuar", cursor: { fase: "aprovacao" }, linhas: pausados, atrasoSegundos: ESPERA_APROVACAO_S } : { status: "pronto", linhas: pausados };
}
