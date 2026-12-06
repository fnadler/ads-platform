import type { SupabaseClient } from "@supabase/supabase-js";
import Link from "next/link";
import type { ReactNode } from "react";
import { Formulario } from "@/components/Formulario";
import { IconeChevron, IconeExterno, IconeRelogio, IconeSincronizar } from "@/components/Icones";
import { Aviso, Cartao, corAnuncio, Etiqueta, Indicador, Indicadores, type Tom } from "@/components/ui";
import { orcamentosDaCampanha, paraCampoLocal, podePausar, podeReativar, removido, semGasto, textoPublico, type EstruturaCampanha, type EstruturaConjunto, type Orcamento } from "@/lib/campanhas/gestao";
import { idsPorNome, opcoesDePublico } from "@/lib/campanhas/opcoesPublico";
import { ROTULO_VEICULACAO, veiculacaoPelosAnuncios, type Veiculacao } from "@/lib/campanhas/veiculacao";
import { dataHora, moeda } from "@/lib/formato";
import { sincronizarConta } from "@/lib/jobs/acoes";
import { BUCKET_CRIATIVOS } from "@/lib/meta/sincronizacao";
import { BUCKET_UPLOADS } from "@/lib/publicacao/job";
import { CHAMADAS, EVENTOS, nomeDaEdicao } from "@/lib/publicacao/modelo";
import { BotaoGestao, MenuAcoes, type ContextoGestao, type ItemMenu } from "./AcoesEstrutura";
import { AdicionarAnuncio, EditarAnuncio, VerAnuncio, type CriativoEditavel, type Peca } from "./PecasAnuncio";

// Gerenciar › campanha no ar, para as duas origens (montada aqui ou criada no Gerenciador). A tela segue o uso:
//   1. Resumo: está no ar? quanto gasta, quanto já gastou, até quando, e o que precisa de atenção. As ações de todo
//      dia (pausar/reativar, mudar verba, mudar data de fim) ficam junto do número que elas mudam.
//   2. Anúncios: por público, com a situação de cada anúncio, o motivo de reprovação e pausar/reativar à vista. O
//      que é raro (trocar nome, evento, excluir) fica em “Mais ações”, que abre ali mesmo.
//   3. O que a página põe no meio (anúncios novos e edições, metas).
//   4. Outras ações: duplicar, passar verba, renomear, excluir, cada uma com uma linha do que faz.
//   5. Detalhes e histórico, fechado: pausas, conjuntos excluídos e o que a página quiser (montagem, registro).

const OTIMIZACAO: Record<string, string> = {
  OFFSITE_CONVERSIONS: "Conversões no site",
  LINK_CLICKS: "Cliques no link",
  LANDING_PAGE_VIEWS: "Visualizações da página",
  REACH: "Alcance",
  IMPRESSIONS: "Exibições",
  LEAD_GENERATION: "Cadastros (formulário da Meta)",
  THRUPLAY: "Visualizações do vídeo",
  CONVERSATIONS: "Conversas",
  VALUE: "Valor das compras",
};
const EVENTO_EXTRA: Record<string, string> = { ADD_TO_CART: "Adicionar ao carrinho", INITIATED_CHECKOUT: "Iniciar finalização", CONTENT_VIEW: "Ver conteúdo" };

function rotuloOtimizacao(c: EstruturaConjunto) {
  if (c.evento) return (EVENTOS as Record<string, string>)[c.evento] ?? EVENTO_EXTRA[c.evento] ?? c.evento;
  return c.otimizacao ? (OTIMIZACAO[c.otimizacao] ?? c.otimizacao) : "—";
}

function situacao(status: string | null, fim: string | null): { rotulo: string; tom: Tom } {
  if (status === "ACTIVE" && fim && Date.parse(fim) < Date.now()) return { rotulo: "Concluído", tom: "info" };
  const rotulo = ROTULO_VEICULACAO[status ?? ""] ?? status ?? "—";
  if (status === "ACTIVE") return { rotulo, tom: "ok" };
  if (["PENDING_REVIEW", "IN_PROCESS", "PREAPPROVED"].includes(status ?? "")) return { rotulo, tom: "alerta" };
  if (["WITH_ISSUES", "DISAPPROVED"].includes(status ?? "")) return { rotulo, tom: "erro" };
  return { rotulo, tom: "info" };
}

const TITULO_VEICULACAO: Record<Veiculacao, string> = {
  ligada: "Campanha no ar",
  pausada: "Campanha pausada",
  parada: "Nada veiculando",
  encerrada: "Campanha encerrada",
};
const FRASE_VEICULACAO: Record<Veiculacao, string> = {
  ligada: "Os anúncios estão sendo exibidos (ou em análise da Meta). Pausar para o gasto em alguns minutos, e dá para reativar depois.",
  pausada: "A campanha está pausada e não gasta. Ao reativar, voltam os públicos e anúncios que estavam no ar antes da pausa.",
  parada: "A campanha está ligada, mas todos os públicos ou anúncios foram pausados. Reative o que quiser em Anúncios, abaixo.",
  encerrada: "A campanha terminou ou foi arquivada. O histórico continua no Desempenho.",
};

const somarGasto = (linhas: Array<{ gasto: number | string }> | null) => (linhas ?? []).reduce((s, l) => s + Number(l.gasto), 0);

/** Uma linha de “Outras ações”: o que é, o que faz e o botão. */
export function LinhaAcao({ titulo, texto, children }: { titulo: string; texto: ReactNode; children: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4 first:pt-0 last:pb-0">
      <div className="min-w-0 max-w-xl">
        <div className="font-[550] text-ink">{titulo}</div>
        <p className="mt-0.5 text-sm text-ink-2">{texto}</p>
      </div>
      <div className="shrink-0">{children}</div>
    </li>
  );
}

/** Cartão que começa fechado: o título e uma linha do que tem dentro ficam à vista; o conteúdo abre ali mesmo. */
export function Recolhido({ titulo, resumo, children }: { titulo: string; resumo: string; children: ReactNode }) {
  return (
    <details className="group/recolhido overflow-hidden rounded-lg border border-line bg-surface shadow-card">
      <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-3 px-5 py-4 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
        <span>
          <span className="block text-lg font-[550] text-ink">{titulo}</span>
          <span className="block text-sm text-ink-2">{resumo}</span>
        </span>
        <IconeChevron tamanho={20} className="shrink-0 text-ink-3 transition-transform group-open/recolhido:rotate-180" />
      </summary>
      <div className="border-t border-line p-5">{children}</div>
    </details>
  );
}

/** Motivo da reprovação (ou do problema de entrega), como a Meta escreveu, e o caminho para corrigir. */
function MotivosRevisao({ motivos, reprovado, editavel }: { motivos: string[]; reprovado: boolean; editavel: boolean }) {
  return (
    <div className="mt-2 rounded-md border border-err-line bg-err-soft px-3.5 py-2.5 text-sm">
      <div className="font-[550] text-err">{reprovado ? "Por que a Meta reprovou" : "O que a Meta apontou"}</div>
      <ul className="mt-1 flex list-disc flex-col gap-0.5 pl-5 text-ink">
        {motivos.map((m) => (
          <li key={m} className="[overflow-wrap:anywhere]">
            {m}
          </li>
        ))}
      </ul>
      <p className="mt-1.5 text-ink-2">
        {editavel
          ? "Para corrigir, clique em “Editar” neste anúncio e mude o que a Meta apontou. A versão nova passa por nova análise."
          : "Corrija o anúncio (texto, imagem ou página de destino) e ele volta para análise. Se achar que a Meta errou, peça nova análise na Central de Qualidade da Conta."}
      </p>
    </div>
  );
}

/** Orçamentos das outras campanhas no ar da organização (destinos de “Passar verba”). */
async function outrosOrcamentos(supabase: SupabaseClient, orgId: string, metaCampaignId: string): Promise<Orcamento[]> {
  const { data: campanhas } = await supabase
    .from("meta_campanhas")
    .select("campaign_id, account_id, nome, status, effective_status, orcamento_diario, orcamento_total, inicio, fim, lido_em")
    .eq("organizacao_id", orgId)
    .eq("effective_status", "ACTIVE")
    .neq("campaign_id", metaCampaignId);
  const lista = (campanhas ?? []) as EstruturaCampanha[];
  if (!lista.length) return [];
  const ids = lista.map((c) => c.campaign_id);
  const [{ data: conjuntos }, { data: gastosC }, { data: gastosJ }, { data: naoAtivadas }] = await Promise.all([
    supabase
      .from("meta_conjuntos")
      .select("adset_id, campaign_id, nome, status, effective_status, orcamento_diario, orcamento_total, inicio, fim, otimizacao, evento, publico")
      .eq("organizacao_id", orgId)
      .in("campaign_id", ids),
    supabase.from("meta_campanha_dia").select("campaign_id, gasto").eq("organizacao_id", orgId).in("campaign_id", ids),
    supabase.from("meta_anuncio_dia").select("adset_id, gasto").eq("organizacao_id", orgId).in("campaign_id", ids),
    supabase.from("campanhas_assistente").select("meta_campaign_id").eq("organizacao_id", orgId).neq("status", "ativa").in("meta_campaign_id", ids),
  ]);
  const bloqueadas = new Set((naoAtivadas ?? []).map((c) => c.meta_campaign_id));
  const gastoJ = new Map<string, number>();
  for (const g of gastosJ ?? []) gastoJ.set(g.adset_id, (gastoJ.get(g.adset_id) ?? 0) + Number(g.gasto));
  const encerrou = (o: Orcamento) => !!o.fim && Date.parse(o.fim) < Date.now();
  return lista
    .filter((c) => !bloqueadas.has(c.campaign_id))
    .flatMap((c) =>
      orcamentosDaCampanha(
        c,
        ((conjuntos ?? []) as EstruturaConjunto[]).filter((j) => j.campaign_id === c.campaign_id),
        somarGasto((gastosC ?? []).filter((g) => g.campaign_id === c.campaign_id)),
        gastoJ,
      ),
    )
    .filter((o) => !encerrou(o))
    .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
}

interface Operacao {
  criado_em: string;
  usuario_id: string | null;
  parametros: { status?: string } | null;
  status_http: number | null;
  resposta: { error?: { message?: string } } | null;
}

/** Quem pausou e reativou a campanha, e quando. */
async function historicoDePausas(supabase: SupabaseClient, orgId: string, metaCampaignId: string) {
  const [{ data: operacoes }, { data: membros }] = await Promise.all([
    supabase
      .from("operacoes_meta")
      .select("criado_em, usuario_id, parametros, status_http, resposta")
      .eq("organizacao_id", orgId)
      .eq("meta_campaign_id", metaCampaignId)
      .eq("caminho", metaCampaignId)
      .eq("validacao", false)
      .order("criado_em", { ascending: false })
      .limit(10),
    supabase.rpc("membros_da_organizacao", { p_org: orgId }),
  ]);
  const email = new Map(((membros as Array<{ usuario_id: string; email: string }>) ?? []).map((m) => [m.usuario_id, m.email]));
  return ((operacoes as Operacao[]) ?? [])
    .filter((o) => o.parametros?.status === "ACTIVE" || o.parametros?.status === "PAUSED")
    .map((o) => ({
      quando: o.criado_em,
      acao: o.parametros?.status === "PAUSED" ? "Pausou" : "Ativou",
      quem: (o.usuario_id && email.get(o.usuario_id)) || "Sistema",
      ok: !!o.status_http && o.status_http < 300 && !o.resposta?.error,
      erro: o.resposta?.error?.message ?? null,
    }));
}

interface CriativoMontado {
  id: string;
  nome: string;
  texto: string;
  titulo: string;
  chamada: string;
  url_destino: string | null;
  tipo: "video" | "imagem";
  arquivo_path: string;
  status: string;
  substitui_criativo_id: string | null;
  troca: "agora" | "na_aprovacao" | "expirada";
  troca_concluida_em: string | null;
}

/** Montada aqui: anúncio da Meta → criativo (a mídia enviada, que toca na janela, e os textos para editar). */
async function criativosDosAnuncios(supabase: SupabaseClient, campanhaId: string) {
  const { data: criativos } = await supabase
    .from("criativos_assistente")
    .select("id, nome, texto, titulo, chamada, url_destino, tipo, arquivo_path, status, substitui_criativo_id, troca, troca_concluida_em")
    .eq("campanha_id", campanhaId);
  const lista = (criativos ?? []) as CriativoMontado[];
  const porId = new Map(lista.map((c) => [c.id, c]));
  const { data: anuncios } = lista.length
    ? await supabase.from("anuncios_assistente").select("meta_ad_id, criativo_id").in("criativo_id", [...porId.keys()]).not("meta_ad_id", "is", null)
    : { data: [] as Array<{ meta_ad_id: string | null; criativo_id: string }> };
  const porAnuncio = new Map<string, CriativoMontado>();
  for (const a of anuncios ?? []) {
    const c = porId.get(a.criativo_id);
    if (a.meta_ad_id && c) porAnuncio.set(a.meta_ad_id, c);
  }
  const caminhos = [...new Set(lista.map((c) => c.arquivo_path))];
  const urls = new Map<string, string>();
  if (caminhos.length) {
    const { data: assinadas } = await supabase.storage.from(BUCKET_UPLOADS).createSignedUrls(caminhos, 3600);
    for (const x of assinadas ?? []) if (x.path && x.signedUrl) urls.set(x.path, x.signedUrl);
  }
  // Criativo antigo → a edição que espera a aprovação para pausá-lo.
  const esperaAprovacao = new Map<string, string>();
  for (const c of lista)
    if (c.substitui_criativo_id && c.troca === "na_aprovacao" && !c.troca_concluida_em && c.status !== "erro") esperaAprovacao.set(c.substitui_criativo_id, c.nome);
  return { porAnuncio, urls, nomes: lista.map((c) => c.nome), esperaAprovacao };
}

export async function GestaoCampanha({
  supabase,
  org,
  metaCampaignId,
  podeAgir,
  publicacaoAtiva,
  rotaConfiguracoes,
  rotaBalanco,
  linkGerenciador,
  montadaAqui,
  meio,
  outrasAcoes,
  detalhes,
}: {
  supabase: SupabaseClient;
  org: { id: string; slug: string; moeda: string; fuso: string };
  metaCampaignId: string;
  /** Gestor da organização. */
  podeAgir: boolean;
  /** Conexão de publicação (ads_management) ligada: sem ela, não dá para escrever na Meta. */
  publicacaoAtiva: boolean;
  rotaConfiguracoes: string;
  rotaBalanco: string;
  linkGerenciador: string | null;
  /** Campanha montada aqui e já ativada: aceita anúncios novos e edição de anúncio (#novos fica no meio). */
  montadaAqui: { id: string; destino: string } | null;
  /** Entre os anúncios e as outras ações (anúncios novos e edições, metas). */
  meio?: ReactNode;
  /** Linhas a mais em “Outras ações” (ex.: duplicar). */
  outrasAcoes?: ReactNode;
  /** Conteúdo a mais em “Detalhes e histórico” (ex.: como foi montada, registro de chamadas). */
  detalhes?: ReactNode;
}) {
  const [{ data: campanha }, { data: conjuntosLidos }, { data: anunciosLidos }, { data: gastosC }, { data: gastosJ }, { data: config }, historico] = await Promise.all([
    supabase
      .from("meta_campanhas")
      .select("campaign_id, account_id, nome, status, effective_status, orcamento_diario, orcamento_total, inicio, fim, lido_em")
      .eq("organizacao_id", org.id)
      .eq("campaign_id", metaCampaignId)
      .maybeSingle(),
    supabase
      .from("meta_conjuntos")
      .select("adset_id, campaign_id, nome, status, effective_status, orcamento_diario, orcamento_total, inicio, fim, otimizacao, evento, publico")
      .eq("organizacao_id", org.id)
      .eq("campaign_id", metaCampaignId)
      .order("nome"),
    supabase
      .from("meta_anuncios")
      .select("ad_id, nome, adset_id, adset_name, account_id, status, motivos_revisao, imagem_path, texto, titulo, chamada")
      .eq("organizacao_id", org.id)
      .eq("campaign_id", metaCampaignId)
      .order("nome"),
    supabase.from("meta_campanha_dia").select("gasto").eq("organizacao_id", org.id).eq("campaign_id", metaCampaignId),
    supabase.from("meta_anuncio_dia").select("adset_id, gasto").eq("organizacao_id", org.id).eq("campaign_id", metaCampaignId),
    supabase.from("config_publicacao").select("teto_verba_diaria").eq("organizacao_id", org.id).maybeSingle(),
    historicoDePausas(supabase, org.id, metaCampaignId),
  ]);
  const anuncios = anunciosLidos ?? [];
  const accountId = (campanha?.account_id as string | undefined) ?? anuncios[0]?.account_id;
  const veiculacao = veiculacaoPelosAnuncios(anuncios.map((a) => a.status));
  const ctx: ContextoGestao = { orgId: org.id, campanha: metaCampaignId, moeda: org.moeda, fuso: org.fuso, teto: Number(config?.teto_verba_diaria) || 0, slug: org.slug };
  const f = (v: number | null) => moeda(v, org.moeda);
  const quando = (iso: string | null) => (iso ? dataHora(iso, org.fuso) : null);
  const semConexao = podeAgir && !publicacaoAtiva;
  const avisoConexao = (
    <Aviso tom="alerta">
      Para mudar a campanha por aqui, conecte a <strong>Meta (publicação)</strong>, com permissão de edição na conta, em{" "}
      <Link href={rotaConfiguracoes} className="underline">
        Configurações
      </Link>
      .
    </Aviso>
  );
  const nomeCampanha = (campanha?.nome as string | null) ?? anuncios[0]?.adset_name ?? metaCampaignId;
  const pausarOuReativar =
    podeAgir && publicacaoAtiva && (veiculacao === "ligada" || veiculacao === "pausada") ? (
      <BotaoGestao
        ctx={ctx}
        rotulo={veiculacao === "ligada" ? "Pausar campanha" : "Reativar campanha"}
        variante={veiculacao === "ligada" ? "secundario" : "peso"}
        pedido={{ tipo: "campanha", acao: veiculacao === "ligada" ? "pausar" : "reativar", nome: nomeCampanha }}
      />
    ) : null;
  const historicoPausas = historico.length > 0 && (
    <div>
      <h3 className="text-sm font-[550] text-ink">Quem pausou e reativou</h3>
      <ul className="mt-2 flex flex-col gap-1.5 text-sm">
        {historico.map((h, i) => (
          <li key={`${h.quando}-${i}`} className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Etiqueta tom={h.ok ? (h.acao === "Pausou" ? "info" : "ok") : "erro"}>{h.ok ? h.acao : `${h.acao} (falhou)`}</Etiqueta>
            <span className="text-ink-2">
              {dataHora(h.quando, org.fuso)} · {h.quem}
            </span>
            {!h.ok && h.erro && <span className="text-xs text-err">{h.erro}</span>}
          </li>
        ))}
      </ul>
    </div>
  );

  // Antes da primeira leitura da estrutura: os anúncios como estão, o pausar/reativar e o pedido de leitura.
  if (!campanha) {
    return (
      <>
        <Cartao
          titulo={anuncios.length ? TITULO_VEICULACAO[veiculacao] : "Esperando a primeira leitura da Meta"}
          descricao={anuncios.length ? FRASE_VEICULACAO[veiculacao] : "Depois de ativar, a plataforma lê a campanha na Meta. Leva alguns minutos; esta página mostra tudo assim que a leitura terminar."}
          acoes={pausarOuReativar}
        >
          <div className="flex flex-col gap-4 text-sm">
            {semConexao && avisoConexao}
            <Aviso>A verba, as datas e os públicos aparecem depois da próxima leitura da Meta, e com eles as outras ações.</Aviso>
            <ul className="flex flex-col gap-1.5">
              {anuncios.map((a) => (
                <li key={a.ad_id} className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink">{a.nome ?? a.ad_id}</span>
                  <Etiqueta tom={situacao(a.status, null).tom}>{situacao(a.status, null).rotulo}</Etiqueta>
                </li>
              ))}
            </ul>
            {podeAgir && accountId && (
              <div>
                <Formulario acao={sincronizarConta} rotulo="Ler a Meta agora" icone={<IconeSincronizar tamanho={16} />} variante="secundario">
                  <input type="hidden" name="organizacao_id" value={org.id} />
                  <input type="hidden" name="account_id" value={accountId} />
                </Formulario>
              </div>
            )}
          </div>
        </Cartao>
        {meio}
      </>
    );
  }

  const c = campanha as EstruturaCampanha;
  const conjuntos = (conjuntosLidos ?? []) as EstruturaConjunto[];
  const gastoJ = new Map<string, number>();
  for (const g of gastosJ ?? []) gastoJ.set(g.adset_id, (gastoJ.get(g.adset_id) ?? 0) + Number(g.gasto));
  const gastoCampanha = somarGasto(gastosC);
  const campanhaRemovida = removido(c.effective_status);
  const agir = podeAgir && publicacaoAtiva && !campanhaRemovida;
  const orcamentos = orcamentosDaCampanha(c, conjuntos, gastoCampanha, gastoJ);
  const daCampanha = orcamentos.find((o) => o.objeto === "campanha") ?? null;
  const destinos = agir && orcamentos.length ? await outrosOrcamentos(supabase, org.id, metaCampaignId) : [];

  // Montada aqui: trocar público dos conjuntos e editar anúncios publicados.
  const [opcoes, { data: montados }, montagem] = montadaAqui
    ? await Promise.all([
        agir ? opcoesDePublico(supabase, org.id) : Promise.resolve([]),
        supabase.from("conjuntos_assistente").select("meta_adset_id, publico_id").eq("campanha_id", montadaAqui.id),
        criativosDosAnuncios(supabase, montadaAqui.id),
      ])
    : [[], { data: [] as Array<{ meta_adset_id: string | null; publico_id: string | null }> }, null];
  const publicoDe = new Map((montados ?? []).map((m) => [m.meta_adset_id, m.publico_id] as const));

  // Miniaturas dos anúncios (URL assinada de 1 h).
  const caminhos = [...new Set(anuncios.map((a) => a.imagem_path).filter((p): p is string => !!p))];
  const urls = new Map<string, string>();
  if (caminhos.length) {
    const { data: assinadas } = await supabase.storage.from(BUCKET_CRIATIVOS).createSignedUrls(caminhos, 3600);
    for (const a of assinadas ?? []) if (a.path && a.signedUrl) urls.set(a.path, a.signedUrl);
  }
  const cor = new Map(anuncios.map((a, i) => [a.ad_id, corAnuncio(i)]));
  const rotuloChamada = (k: string | null | undefined) => (k ? ((CHAMADAS as Record<string, string>)[k] ?? k) : null);
  const pecaDe = (a: (typeof anuncios)[number]): Peca => {
    const cr = montagem?.porAnuncio.get(a.ad_id);
    const arquivo = cr ? montagem?.urls.get(cr.arquivo_path) : null;
    const lida = a.imagem_path ? urls.get(a.imagem_path) : null;
    return {
      nome: a.nome ?? a.ad_id,
      cor: cor.get(a.ad_id),
      imagem: cr?.tipo === "imagem" ? (arquivo ?? lida) : lida,
      video: cr?.tipo === "video" ? arquivo : null,
      texto: a.texto ?? cr?.texto,
      titulo: a.titulo ?? cr?.titulo,
      chamada: rotuloChamada(a.chamada ?? cr?.chamada),
    };
  };
  const editavelDe = (a: (typeof anuncios)[number]): CriativoEditavel | null => {
    const cr = montagem?.porAnuncio.get(a.ad_id);
    if (!agir || !montadaAqui || !cr || cr.status !== "criado") return null;
    return {
      id: cr.id,
      nome: nomeDaEdicao(cr.nome, montagem?.nomes ?? []),
      nomeAtual: cr.nome,
      texto: cr.texto,
      titulo: cr.titulo,
      chamada: cr.chamada,
      url_destino: cr.url_destino,
      comProblema: ["DISAPPROVED", "WITH_ISSUES"].includes(a.status ?? ""),
    };
  };

  const vivos = conjuntos.filter((j) => !removido(j.effective_status));
  const removidos = conjuntos.filter((j) => removido(j.effective_status));
  const anunciosDe = (adsetId: string) => anuncios.filter((a) => a.adset_id === adsetId);
  const anunciosSoltos = anuncios.filter((a) => !conjuntos.some((j) => j.adset_id === a.adset_id));
  const fimCampanha = daCampanha?.fim ?? c.fim ?? vivos.map((j) => j.fim).filter((x): x is string => !!x).sort().at(-1) ?? null;
  const totalDaCampanha = daCampanha?.tipo === "total" ? { valor: daCampanha.valor, gasto: daCampanha.gasto } : null;
  const comProblema = anuncios.filter((a) => !removido(a.status) && ["DISAPPROVED", "WITH_ISSUES"].includes(a.status ?? ""));
  const verbasDosConjuntos = orcamentos.filter((o) => o.objeto === "conjunto");

  // ── 1. Resumo ──
  const resumo = (
    <Cartao
      titulo={campanhaRemovida ? (c.effective_status === "ARCHIVED" ? "Campanha arquivada" : "Campanha excluída") : TITULO_VEICULACAO[veiculacao]}
      descricao={
        <>
          {campanhaRemovida ? "Ela saiu da Meta. O histórico continua no Desempenho." : FRASE_VEICULACAO[veiculacao]}{" "}
          {(veiculacao === "pausada" || veiculacao === "encerrada") && (
            <Link href={rotaBalanco} className="font-medium text-accent-text">
              Ver o balanço: o que funcionou e o que fazer na próxima etapa
            </Link>
          )}
        </>
      }
      acoes={!campanhaRemovida && pausarOuReativar}
    >
      <div className="flex flex-col gap-4">
        {semConexao && !campanhaRemovida && avisoConexao}
        {comProblema.length > 0 && (
          <Aviso tom="erro">
            {comProblema.length === 1 ? "1 anúncio foi reprovado ou está com problema" : `${comProblema.length} anúncios foram reprovados ou estão com problema`} na Meta.{" "}
            <a href="#anuncios" className="font-[550] underline">
              Ver o motivo e corrigir
            </a>
          </Aviso>
        )}
        <Indicadores className="sm:grid-cols-3">
          <Indicador
            rotulo="Verba"
            valor={daCampanha ? f(daCampanha.valor) : verbasDosConjuntos.length === 1 ? f(verbasDosConjuntos[0].valor) : "Por público"}
            detalhe={
              daCampanha
                ? daCampanha.tipo === "diario"
                  ? "por dia"
                  : "no total da campanha"
                : verbasDosConjuntos.length === 1
                  ? verbasDosConjuntos[0].tipo === "diario"
                    ? "por dia"
                    : "no total"
                  : "Cada público tem a sua: mude em Anúncios, abaixo."
            }
            acao={
              agir &&
              (daCampanha ? (
                <BotaoGestao ctx={ctx} rotulo="Mudar verba" pedido={{ tipo: "verba", objeto: "campanha", alvo: c.campaign_id, nome: c.nome ?? c.campaign_id, verba: daCampanha }} />
              ) : verbasDosConjuntos.length === 1 ? (
                <BotaoGestao
                  ctx={ctx}
                  rotulo="Mudar verba"
                  pedido={{ tipo: "verba", objeto: "conjunto", alvo: verbasDosConjuntos[0].id, nome: c.nome ?? c.campaign_id, verba: verbasDosConjuntos[0] }}
                />
              ) : null)
            }
          />
          <Indicador
            rotulo="Gasto até agora"
            valor={f(gastoCampanha)}
            detalhe={totalDaCampanha ? `de ${f(totalDaCampanha.valor)} · faltam ${f(Math.max(0, totalDaCampanha.valor - gastoCampanha))}` : "desde o início da campanha"}
          />
          <Indicador
            rotulo="Termina em"
            valor={quando(fimCampanha) ?? "Sem data"}
            detalhe={fimCampanha ? (org.fuso === "America/Sao_Paulo" ? "Horário de Brasília" : `Horário de ${org.fuso.replace(/_/g, " ")}`) : "Roda até você pausar."}
            acao={
              agir &&
              vivos.length > 0 && (
                <BotaoGestao
                  ctx={ctx}
                  rotulo={fimCampanha ? "Mudar data" : "Pôr data de fim"}
                  pedido={{ tipo: "fim", objeto: "campanha", alvo: c.campaign_id, nome: c.nome ?? c.campaign_id, atual: paraCampoLocal(fimCampanha, org.fuso), conjuntos: vivos.length, total: totalDaCampanha }}
                />
              )
            }
          />
        </Indicadores>
      </div>
    </Cartao>
  );

  // ── 2. Anúncios, por público ──
  const linhaAnuncio = (a: (typeof anuncios)[number], vivosNoConjunto: typeof anuncios) => {
    const sa = situacao(a.status, null);
    const outros = vivosNoConjunto.filter((x) => x.ad_id !== a.ad_id && podePausar(x.status)).length;
    const peca = pecaDe(a);
    const editavel = editavelDe(a);
    const crAtual = montagem?.porAnuncio.get(a.ad_id);
    const substituto = crAtual && podePausar(a.status) ? montagem?.esperaAprovacao.get(crAtual.id) : undefined;
    const raras: ItemMenu[] = [
      { rotulo: "Trocar nome", pedido: { tipo: "nome", objeto: "anuncio", alvo: a.ad_id, nome: a.nome ?? "" } },
      ...(vivosNoConjunto.length > 1
        ? [{ rotulo: "Excluir anúncio", perigo: true, pedido: { tipo: "excluir", objeto: "anuncio", alvo: a.ad_id, nome: a.nome ?? a.ad_id, semGasto: false } } satisfies ItemMenu]
        : []),
    ];
    return (
      <li key={a.ad_id} className="flex gap-3 py-3.5 sm:gap-4">
        <VerAnuncio peca={peca} className="w-12 sm:w-16" />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="font-[550] text-ink [overflow-wrap:anywhere]">{a.nome ?? a.ad_id}</span>
              <Etiqueta tom={sa.tom}>{sa.rotulo}</Etiqueta>
            </div>
            {agir && (
              <div className="flex flex-wrap items-center gap-2">
                {editavel && <EditarAnuncio orgId={org.id} criativo={editavel} peca={peca} chamadas={CHAMADAS} destinoDaCampanha={montadaAqui?.destino ?? ""} />}
                {podeReativar(a.status) ? (
                  <BotaoGestao ctx={ctx} rotulo="Reativar" variante="peso" pedido={{ tipo: "situacao", objeto: "anuncio", alvo: a.ad_id, nome: a.nome ?? a.ad_id, acao: "reativar", outrosNoAr: outros }} />
                ) : (
                  podePausar(a.status) && (
                    <BotaoGestao ctx={ctx} rotulo="Pausar" pedido={{ tipo: "situacao", objeto: "anuncio", alvo: a.ad_id, nome: a.nome ?? a.ad_id, acao: "pausar", outrosNoAr: outros }} />
                  )
                )}
                <MenuAcoes ctx={ctx} itens={raras} rotulo="Mais" />
              </div>
            )}
          </div>
          {substituto && (
            <p className="flex items-start gap-1.5 text-sm text-ink-2">
              <IconeRelogio tamanho={16} className="mt-0.5 shrink-0 text-ink-3" />
              <span>
                Continua no ar até a Meta aprovar a versão nova, “{substituto}”. Depois é pausado sozinho.
              </span>
            </p>
          )}
          {!!a.motivos_revisao?.length && <MotivosRevisao motivos={a.motivos_revisao} reprovado={a.status === "DISAPPROVED"} editavel={!!editavel} />}
        </div>
      </li>
    );
  };

  const blocos = vivos.map((j) => {
    const s = situacao(j.effective_status, j.fim);
    const verba = orcamentos.find((o) => o.objeto === "conjunto" && o.id === j.adset_id) ?? null;
    const seus = anunciosDe(j.adset_id);
    const vivosNoConjunto = seus.filter((a) => !removido(a.status));
    const excluidos = seus.filter((a) => removido(a.status));
    const outrosNoAr = vivos.filter((x) => x.adset_id !== j.adset_id && x.status === "ACTIVE").length;
    const publico = textoPublico(j.publico ?? {});
    const totalDoConjunto = verba?.tipo === "total" ? { valor: verba.valor, gasto: verba.gasto } : totalDaCampanha;
    const varios = vivos.length > 1;
    return (
      <section key={j.adset_id} className="flex flex-col gap-1 [&+&]:mt-4 [&+&]:border-t [&+&]:border-line [&+&]:pt-5">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-[550] text-ink [overflow-wrap:anywhere]">{publico ? `Público: ${publico}` : (j.nome ?? j.adset_id)}</h3>
              {(varios || j.status === "PAUSED") && <Etiqueta tom={s.tom}>{j.status === "PAUSED" ? "Pausado" : s.rotulo}</Etiqueta>}
            </div>
            <p className="mt-1 text-sm text-ink-2">
              A Meta busca: {rotuloOtimizacao(j)}
              {verba && ` · ${f(verba.valor)}${verba.tipo === "diario" ? " por dia" : " no total"}, ${f(verba.gasto)} gastos`}
              {varios && j.fim && ` · até ${quando(j.fim)}`}
            </p>
            {publico && <p className="mt-0.5 text-xs text-ink-3 [overflow-wrap:anywhere]">Conjunto de anúncios “{j.nome ?? j.adset_id}”</p>}
          </div>
          {agir && (
            <div className="flex flex-wrap items-start gap-2">
              {varios && verba && <BotaoGestao ctx={ctx} rotulo="Mudar verba" pedido={{ tipo: "verba", objeto: "conjunto", alvo: j.adset_id, nome: j.nome ?? j.adset_id, verba }} />}
              {varios && j.status === "ACTIVE" && (
                <BotaoGestao ctx={ctx} rotulo="Pausar público" pedido={{ tipo: "situacao", objeto: "conjunto", alvo: j.adset_id, nome: j.nome ?? j.adset_id, acao: "pausar", outrosNoAr }} />
              )}
              {j.status === "PAUSED" && (
                <BotaoGestao ctx={ctx} rotulo="Reativar público" variante="peso" pedido={{ tipo: "situacao", objeto: "conjunto", alvo: j.adset_id, nome: j.nome ?? j.adset_id, acao: "reativar", outrosNoAr }} />
              )}
              <MenuAcoes
                ctx={ctx}
                itens={[
                  ...(publicoDe.has(j.adset_id)
                    ? [
                        {
                          rotulo: "Trocar público",
                          pedido: {
                            tipo: "publico",
                            alvo: j.adset_id,
                            nome: j.nome ?? j.adset_id,
                            opcoes,
                            atual: publicoDe.get(j.adset_id) ?? "rapido",
                            excluidos: idsPorNome(opcoes, (j.publico as { excluidos?: string[] }).excluidos),
                          },
                        } satisfies ItemMenu,
                      ]
                    : []),
                  ...(j.otimizacao === "OFFSITE_CONVERSIONS" && vivosNoConjunto.length > 0
                    ? [
                        {
                          rotulo: "Trocar o que a Meta busca",
                          pedido: {
                            tipo: "evento",
                            alvo: j.adset_id,
                            nome: j.nome ?? j.adset_id,
                            atual: j.evento,
                            anuncios: vivosNoConjunto.length,
                            ligado: j.status === "ACTIVE",
                            orcamentoTotal: Number(j.orcamento_total) > 0,
                          },
                        } satisfies ItemMenu,
                      ]
                    : []),
                  ...(varios
                    ? [
                        {
                          rotulo: j.fim ? "Mudar data de fim deste público" : "Pôr data de fim neste público",
                          pedido: { tipo: "fim", objeto: "conjunto", alvo: j.adset_id, nome: j.nome ?? j.adset_id, atual: paraCampoLocal(j.fim, org.fuso), conjuntos: 1, total: totalDoConjunto },
                        } satisfies ItemMenu,
                      ]
                    : []),
                  ...(!varios && j.status === "ACTIVE"
                    ? [
                        {
                          rotulo: "Pausar só este público",
                          pedido: { tipo: "situacao", objeto: "conjunto", alvo: j.adset_id, nome: j.nome ?? j.adset_id, acao: "pausar", outrosNoAr },
                        } satisfies ItemMenu,
                      ]
                    : []),
                  { rotulo: "Trocar nome do conjunto", pedido: { tipo: "nome", objeto: "conjunto", alvo: j.adset_id, nome: j.nome ?? "" } },
                  ...(varios
                    ? [
                        {
                          rotulo: "Excluir público",
                          perigo: true,
                          pedido: { tipo: "excluir", objeto: "conjunto", alvo: j.adset_id, nome: j.nome ?? j.adset_id, semGasto: false },
                        } satisfies ItemMenu,
                      ]
                    : []),
                ]}
              />
            </div>
          )}
        </div>

        {vivosNoConjunto.length > 0 ? (
          <ul className="mt-2 flex flex-col divide-y divide-line">{vivosNoConjunto.map((a) => linhaAnuncio(a, vivosNoConjunto))}</ul>
        ) : (
          <p className="mt-2 text-sm text-ink-2">Nenhum anúncio neste público.</p>
        )}
        {excluidos.length > 0 && (
          <p className="text-xs text-ink-3">
            {excluidos.length === 1 ? "1 anúncio excluído" : `${excluidos.length} anúncios excluídos`}: {excluidos.map((a) => a.nome ?? a.ad_id).join(", ")}.
          </p>
        )}
      </section>
    );
  });

  const cartaoAnuncios = (
    <Cartao
      titulo={<span id="anuncios">Anúncios</span>}
      descricao={`Como estão na Meta agora (lido em ${dataHora(c.lido_em, org.fuso)}). O que você muda aqui vale na hora na Meta.`}
      acoes={montadaAqui && agir ? <AdicionarAnuncio orgId={org.id} campanhaId={montadaAqui.id} /> : null}
    >
      <div className="flex flex-col text-sm">
        {blocos.length ? blocos : <p className="text-ink-2">Nenhum público no ar nesta campanha.</p>}
        {anunciosSoltos.length > 0 && (
          <p className="mt-4 text-xs text-ink-3">
            {anunciosSoltos.length === 1 ? "1 anúncio" : `${anunciosSoltos.length} anúncios`} ainda sem público lido: {anunciosSoltos.map((a) => a.nome ?? a.ad_id).join(", ")}.
          </p>
        )}
        {!montadaAqui && podeAgir && (
          <p className="mt-4 border-t border-line pt-4 text-ink-2">
            Esta campanha foi criada no Gerenciador de Anúncios: para criar anúncios nela ou mudar o público, use o Gerenciador.
            {linkGerenciador && (
              <>
                {" "}
                <a href={linkGerenciador} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-accent-text">
                  Abrir no Gerenciador <IconeExterno tamanho={14} />
                </a>
              </>
            )}
          </p>
        )}
      </div>
    </Cartao>
  );

  // ── 4. Outras ações (menos usadas, recolhidas) ──
  const temOutras = agir || !!outrasAcoes || !!linkGerenciador;
  const cartaoOutras = temOutras && (
    <Recolhido titulo="Outras ações" resumo="Duplicar, passar verba para outra campanha, abrir no Gerenciador e excluir.">
      <ul className="flex flex-col divide-y divide-line">
        {outrasAcoes}
        {agir && orcamentos.length > 0 && (
          <LinhaAcao titulo="Passar verba para outra campanha" texto="Tira verba desta campanha e põe em outra que está no ar, sem mudar o total que você gasta.">
            <BotaoGestao ctx={ctx} rotulo="Passar verba" pedido={{ tipo: "transferir", origens: orcamentos, destinos }} />
          </LinhaAcao>
        )}
        {linkGerenciador && (
          <LinhaAcao titulo="Abrir no Gerenciador de Anúncios" texto="Para o que ainda não dá para fazer por aqui.">
            <a
              href={linkGerenciador}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-11 items-center gap-2 rounded-md border border-line-strong bg-surface px-4 text-sm font-[550] text-ink no-underline hover:bg-surface-2"
            >
              Abrir <IconeExterno tamanho={15} />
            </a>
          </LinhaAcao>
        )}
        {agir && (
          <LinhaAcao
            titulo="Excluir campanha"
            texto={semGasto(gastoCampanha) ? "Sai da Meta e da plataforma. Como nunca gastou, não fica histórico." : "Sai da Meta e para de gastar na hora. O histórico de gasto e resultados continua no Desempenho."}
          >
            <BotaoGestao
              ctx={ctx}
              rotulo="Excluir campanha"
              variante="perigo"
              pedido={{ tipo: "excluir", objeto: "campanha", alvo: c.campaign_id, nome: c.nome ?? c.campaign_id, semGasto: semGasto(gastoCampanha) }}
            />
          </LinhaAcao>
        )}
      </ul>
    </Recolhido>
  );

  // ── 5. Detalhes e histórico (fechado) ──
  const temDetalhes = historico.length > 0 || removidos.length > 0 || !!detalhes || (podeAgir && !!accountId);
  const cartaoDetalhes = temDetalhes && (
    <Recolhido titulo="Detalhes e histórico" resumo="Quem pausou e reativou, como a campanha foi montada, o que foi excluído e o registro técnico.">
      <div className="flex flex-col gap-6 text-sm">
        {historicoPausas}
        {removidos.length > 0 && (
          <div>
            <h3 className="text-sm font-[550] text-ink">Públicos excluídos ou arquivados</h3>
            <ul className="mt-2 flex flex-col gap-1 text-ink-2">
              {removidos.map((j) => (
                <li key={j.adset_id}>
                  {j.nome ?? j.adset_id} · {situacao(j.effective_status, null).rotulo}
                </li>
              ))}
            </ul>
          </div>
        )}
        {detalhes}
        {podeAgir && accountId && (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-ink-2">Algo diferente do que está na Meta?</span>
            <Formulario acao={sincronizarConta} rotulo="Ler a Meta agora" icone={<IconeSincronizar tamanho={16} />} variante="secundario" className="contents">
              <input type="hidden" name="organizacao_id" value={org.id} />
              <input type="hidden" name="account_id" value={accountId} />
            </Formulario>
          </div>
        )}
      </div>
    </Recolhido>
  );

  return (
    <>
      {resumo}
      {cartaoAnuncios}
      {meio}
      {cartaoOutras}
      {cartaoDetalhes}
    </>
  );
}
