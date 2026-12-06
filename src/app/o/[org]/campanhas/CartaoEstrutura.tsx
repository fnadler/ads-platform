import type { SupabaseClient } from "@supabase/supabase-js";
import Link from "next/link";
import { Formulario } from "@/components/Formulario";
import { Aviso, Cartao, Etiqueta, type Tom } from "@/components/ui";
import { orcamentosDaCampanha, paraCampoLocal, podePausar, podeReativar, removido, semGasto, textoPublico, type EstruturaCampanha, type EstruturaConjunto, type Orcamento } from "@/lib/campanhas/gestao";
import { idsPorNome, opcoesDePublico } from "@/lib/campanhas/opcoesPublico";
import { ROTULO_VEICULACAO } from "@/lib/campanhas/veiculacao";
import { dataHora, moeda } from "@/lib/formato";
import { sincronizarConta } from "@/lib/jobs/acoes";
import { EVENTOS } from "@/lib/publicacao/modelo";
import { BotaoGestao, type ContextoGestao } from "./AcoesEstrutura";

// Gerenciar › campanha › Conjuntos e anúncios: a estrutura como a Meta tem agora (campanha, conjuntos com verba,
// datas, evento e público, e os anúncios de cada um) e o que dá para fazer em cada nível sem abrir o
// Gerenciador: pausar e reativar, verba, data de fim, nome, passar verba para outra campanha e excluir. Serve às duas
// origens. O que foi excluído ou arquivado aparece no fim, sem ações.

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

/** Motivo da reprovação (ou do problema de entrega), como a Meta escreveu, e o caminho para corrigir. */
function MotivosRevisao({ motivos, reprovado, montada }: { motivos: string[]; reprovado: boolean; montada: boolean }) {
  return (
    <div className="order-last w-full rounded-lg border border-err-line bg-err-soft px-3.5 py-2.5 text-sm">
      <div className="font-[550] text-err">{reprovado ? "Por que a Meta reprovou" : "O que a Meta apontou"}</div>
      <ul className="mt-1 flex list-disc flex-col gap-0.5 pl-5 text-ink">
        {motivos.map((m) => (
          <li key={m} className="[overflow-wrap:anywhere]">{m}</li>
        ))}
      </ul>
      <p className="mt-1.5 text-ink-2">
        {montada
          ? "Para corrigir, use “Editar texto” no anúncio, em “2. Criativos”: a versão nova passa por nova análise e esta é pausada quando ela for ao ar."
          : "Corrija o anúncio (texto, imagem ou página de destino) e ele volta para análise. Se achar que a Meta errou, peça nova análise na Central de Qualidade da Conta."}
      </p>
    </div>
  );
}

function situacao(status: string | null, fim: string | null): { rotulo: string; tom: Tom } {
  if (status === "ACTIVE" && fim && Date.parse(fim) < Date.now()) return { rotulo: "Concluído", tom: "info" };
  const rotulo = ROTULO_VEICULACAO[status ?? ""] ?? status ?? "—";
  if (status === "ACTIVE") return { rotulo, tom: "ok" };
  if (["PENDING_REVIEW", "IN_PROCESS", "PREAPPROVED"].includes(status ?? "")) return { rotulo, tom: "alerta" };
  if (["WITH_ISSUES", "DISAPPROVED"].includes(status ?? "")) return { rotulo, tom: "erro" };
  return { rotulo, tom: "info" };
}

const somarGasto = (linhas: Array<{ gasto: number | string }> | null) => (linhas ?? []).reduce((s, l) => s + Number(l.gasto), 0);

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

export async function CartaoEstrutura({
  supabase,
  org,
  metaCampaignId,
  podeAgir,
  publicacaoAtiva,
  rotaConfiguracoes,
}: {
  supabase: SupabaseClient;
  org: { id: string; slug: string; moeda: string; fuso: string };
  metaCampaignId: string;
  /** Gestor, com a campanha já ativada (as montadas aqui ativam pela montagem). */
  podeAgir: boolean;
  /** Conexão de publicação (ads_management) ligada: sem ela, não dá para escrever na Meta. */
  publicacaoAtiva: boolean;
  rotaConfiguracoes: string;
}) {
  const [{ data: campanha }, { data: conjuntosLidos }, { data: anunciosLidos }, { data: gastosC }, { data: gastosJ }, { data: config }] = await Promise.all([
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
    supabase.from("meta_anuncios").select("ad_id, nome, adset_id, adset_name, account_id, status, motivos_revisao").eq("organizacao_id", org.id).eq("campaign_id", metaCampaignId).order("nome"),
    supabase.from("meta_campanha_dia").select("gasto").eq("organizacao_id", org.id).eq("campaign_id", metaCampaignId),
    supabase.from("meta_anuncio_dia").select("adset_id, gasto").eq("organizacao_id", org.id).eq("campaign_id", metaCampaignId),
    supabase.from("config_publicacao").select("teto_verba_diaria").eq("organizacao_id", org.id).maybeSingle(),
  ]);
  const anuncios = anunciosLidos ?? [];
  const accountId = (campanha?.account_id as string | undefined) ?? anuncios[0]?.account_id;

  // Antes da primeira leitura da estrutura: os anúncios como estão, e o pedido de leitura.
  if (!campanha) {
    return (
      <Cartao titulo="Conjuntos e anúncios" descricao="Como a última leitura da Meta encontrou cada anúncio.">
        <div className="flex flex-col gap-4 text-sm">
          <Aviso>A verba, as datas e o evento de cada conjunto aparecem depois da próxima leitura da Meta, e com eles as ações de gestão.</Aviso>
          <ul className="flex flex-col gap-1.5">
            {anuncios.map((a) => (
              <li key={a.ad_id} className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-ink">{a.nome ?? a.ad_id}</span>
                <span className="text-ink-3">{a.adset_name}</span>
                <span className="text-ink-2">{ROTULO_VEICULACAO[a.status ?? ""] ?? a.status}</span>
              </li>
            ))}
          </ul>
          {podeAgir && accountId && (
            <Formulario acao={sincronizarConta} rotulo="Ler a Meta agora" variante="secundario">
              <input type="hidden" name="organizacao_id" value={org.id} />
              <input type="hidden" name="account_id" value={accountId} />
            </Formulario>
          )}
        </div>
      </Cartao>
    );
  }

  const c = campanha as EstruturaCampanha;
  const conjuntos = (conjuntosLidos ?? []) as EstruturaConjunto[];
  const gastoJ = new Map<string, number>();
  for (const g of gastosJ ?? []) gastoJ.set(g.adset_id, (gastoJ.get(g.adset_id) ?? 0) + Number(g.gasto));
  const gastoCampanha = somarGasto(gastosC);
  const campanhaRemovida = removido(c.effective_status);
  const agir = podeAgir && publicacaoAtiva && !campanhaRemovida;
  const ctx: ContextoGestao = { orgId: org.id, campanha: metaCampaignId, moeda: org.moeda, fuso: org.fuso, teto: Number(config?.teto_verba_diaria) || 0, slug: org.slug };
  const orcamentos = orcamentosDaCampanha(c, conjuntos, gastoCampanha, gastoJ);
  const daCampanha = orcamentos.find((o) => o.objeto === "campanha") ?? null;
  const destinos = agir && orcamentos.length ? await outrosOrcamentos(supabase, org.id, metaCampaignId) : [];
  // Montada aqui: o público de cada conjunto pode ser trocado com os públicos salvos da organização.
  const { data: montada } = await supabase.from("campanhas_assistente").select("id").eq("organizacao_id", org.id).eq("meta_campaign_id", metaCampaignId).maybeSingle();
  const [opcoes, { data: montados }] = montada && agir
    ? await Promise.all([opcoesDePublico(supabase, org.id), supabase.from("conjuntos_assistente").select("meta_adset_id, publico_id").eq("campanha_id", montada.id)])
    : [[], { data: [] as Array<{ meta_adset_id: string | null; publico_id: string | null }> }];
  const publicoDe = new Map((montados ?? []).map((m) => [m.meta_adset_id, m.publico_id] as const));
  const f = (v: number | null) => moeda(v, org.moeda);
  const verbaTexto = (o: Orcamento) => `${f(o.valor)}${o.tipo === "diario" ? " por dia" : " no total"}`;
  const quando = (iso: string | null) => (iso ? dataHora(iso, org.fuso) : null);

  const vivos = conjuntos.filter((j) => !removido(j.effective_status));
  const removidos = conjuntos.filter((j) => removido(j.effective_status));
  const anunciosDe = (adsetId: string) => anuncios.filter((a) => a.adset_id === adsetId);
  const anunciosSoltos = anuncios.filter((a) => !conjuntos.some((j) => j.adset_id === a.adset_id));
  const noAr = (s: string | null) => podePausar(s);
  const fimCampanha = daCampanha?.fim ?? c.fim ?? vivos.map((j) => j.fim).filter((x): x is string => !!x).sort().at(-1) ?? null;
  const totalDaCampanha = daCampanha?.tipo === "total" ? { valor: daCampanha.valor, gasto: daCampanha.gasto } : null;

  return (
    <Cartao
      titulo="Conjuntos e anúncios"
      descricao={
        <>
          Como a Meta está agora (lido em {dataHora(c.lido_em, org.fuso)}). O que você muda aqui vale na hora na Meta e fica no registro de chamadas.
        </>
      }
    >
      <div className="flex flex-col gap-5 text-sm">
        {campanhaRemovida && <Aviso>Esta campanha foi {c.effective_status === "ARCHIVED" ? "arquivada" : "excluída"} na Meta. O histórico continua no Desempenho.</Aviso>}
        {podeAgir && !publicacaoAtiva && !campanhaRemovida && (
          <Aviso tom="alerta">
            Para mudar por aqui, conecte a <strong>Meta (publicação)</strong>, com permissão de edição na conta, em{" "}
            <Link href={rotaConfiguracoes} className="underline">
              Configurações
            </Link>
            .
          </Aviso>
        )}

        {/* ── Campanha ── */}
        <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface-2 p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="min-w-0">
              <div className="sobrancelha">Campanha</div>
              <div className="font-[550] text-ink [overflow-wrap:anywhere]">{c.nome ?? c.campaign_id}</div>
            </div>
            <Etiqueta tom={situacao(c.effective_status, fimCampanha).tom}>{situacao(c.effective_status, fimCampanha).rotulo}</Etiqueta>
          </div>
          <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-3">
            <div>
              <dt className="text-xs text-ink-3">Verba</dt>
              <dd className="text-ink">{daCampanha ? verbaTexto(daCampanha) : "Em cada conjunto"}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-3">Gasto até agora</dt>
              <dd className="tabular-nums text-ink">{f(gastoCampanha)}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-3">Termina em</dt>
              <dd className="text-ink">{quando(fimCampanha) ?? "Sem data: roda até pausar"}</dd>
            </div>
          </dl>
          {agir && (
            <div className="flex flex-wrap gap-2">
              {daCampanha && <BotaoGestao ctx={ctx} rotulo="Mudar verba" pedido={{ tipo: "verba", objeto: "campanha", alvo: c.campaign_id, nome: c.nome ?? c.campaign_id, verba: daCampanha }} />}
              {vivos.length > 0 && (
                <BotaoGestao
                  ctx={ctx}
                  rotulo={fimCampanha ? "Mudar data de fim" : "Pôr data de fim"}
                  pedido={{ tipo: "fim", objeto: "campanha", alvo: c.campaign_id, nome: c.nome ?? c.campaign_id, atual: paraCampoLocal(fimCampanha, org.fuso), conjuntos: vivos.length, total: totalDaCampanha }}
                />
              )}
              {orcamentos.length > 0 && <BotaoGestao ctx={ctx} rotulo="Passar verba para outra campanha" pedido={{ tipo: "transferir", origens: orcamentos, destinos }} />}
              <BotaoGestao ctx={ctx} rotulo="Trocar nome" variante="fantasma" pedido={{ tipo: "nome", objeto: "campanha", alvo: c.campaign_id, nome: c.nome ?? "" }} />
              <BotaoGestao
                ctx={ctx}
                rotulo="Excluir campanha"
                variante="perigo"
                pedido={{ tipo: "excluir", objeto: "campanha", alvo: c.campaign_id, nome: c.nome ?? c.campaign_id, semGasto: semGasto(gastoCampanha) }}
              />
            </div>
          )}
        </div>

        {/* ── Conjuntos ── */}
        {vivos.map((j) => {
          const s = situacao(j.effective_status, j.fim);
          const verba = orcamentos.find((o) => o.objeto === "conjunto" && o.id === j.adset_id) ?? null;
          const seus = anunciosDe(j.adset_id);
          const vivosNoConjunto = seus.filter((a) => !removido(a.status));
          const outrosNoAr = vivos.filter((x) => x.adset_id !== j.adset_id && x.status === "ACTIVE").length;
          const publico = textoPublico(j.publico ?? {});
          const totalDoConjunto = verba?.tipo === "total" ? { valor: verba.valor, gasto: verba.gasto } : totalDaCampanha;
          return (
            <div key={j.adset_id} className="flex flex-col gap-3 rounded-lg border border-line p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="min-w-0">
                  <div className="sobrancelha">Conjunto</div>
                  <div className="font-[550] text-ink [overflow-wrap:anywhere]">{j.nome ?? j.adset_id}</div>
                </div>
                <Etiqueta tom={s.tom}>{j.status === "PAUSED" ? "Pausado" : s.rotulo}</Etiqueta>
              </div>
              <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-3">
                <div>
                  <dt className="text-xs text-ink-3">Otimiza para</dt>
                  <dd className="text-ink">{rotuloOtimizacao(j)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-3">Verba</dt>
                  <dd className="text-ink">{verba ? `${verbaTexto(verba)} · gasto ${f(verba.gasto)}` : "Da campanha"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-3">Período</dt>
                  <dd className="text-ink">
                    {quando(j.inicio) ?? "—"} → {quando(j.fim) ?? "sem fim"}
                  </dd>
                </div>
                {publico && (
                  <div className="sm:col-span-3">
                    <dt className="text-xs text-ink-3">Público</dt>
                    <dd className="text-ink-2 [overflow-wrap:anywhere]">{publico}</dd>
                  </div>
                )}
              </dl>
              {agir && (
                <div className="flex flex-wrap gap-2">
                  {j.status === "ACTIVE" && (
                    <BotaoGestao ctx={ctx} rotulo="Pausar conjunto" variante="perigo" pedido={{ tipo: "situacao", objeto: "conjunto", alvo: j.adset_id, nome: j.nome ?? j.adset_id, acao: "pausar", outrosNoAr }} />
                  )}
                  {j.status === "PAUSED" && (
                    <BotaoGestao ctx={ctx} rotulo="Reativar conjunto" variante="peso" pedido={{ tipo: "situacao", objeto: "conjunto", alvo: j.adset_id, nome: j.nome ?? j.adset_id, acao: "reativar", outrosNoAr }} />
                  )}
                  {verba && <BotaoGestao ctx={ctx} rotulo="Mudar verba" pedido={{ tipo: "verba", objeto: "conjunto", alvo: j.adset_id, nome: j.nome ?? j.adset_id, verba }} />}
                  <BotaoGestao
                    ctx={ctx}
                    rotulo={j.fim ? "Mudar data de fim" : "Pôr data de fim"}
                    pedido={{ tipo: "fim", objeto: "conjunto", alvo: j.adset_id, nome: j.nome ?? j.adset_id, atual: paraCampoLocal(j.fim, org.fuso), conjuntos: 1, total: totalDoConjunto }}
                  />
                  <BotaoGestao ctx={ctx} rotulo="Trocar nome" variante="fantasma" pedido={{ tipo: "nome", objeto: "conjunto", alvo: j.adset_id, nome: j.nome ?? "" }} />
                  {j.otimizacao === "OFFSITE_CONVERSIONS" && seus.some((a) => !removido(a.status)) && (
                    <BotaoGestao
                      ctx={ctx}
                      rotulo="Trocar evento"
                      pedido={{
                        tipo: "evento",
                        alvo: j.adset_id,
                        nome: j.nome ?? j.adset_id,
                        atual: j.evento,
                        anuncios: vivosNoConjunto.length,
                        ligado: j.status === "ACTIVE",
                        orcamentoTotal: Number(j.orcamento_total) > 0,
                      }}
                    />
                  )}
                  {publicoDe.has(j.adset_id) && (
                    <BotaoGestao
                      ctx={ctx}
                      rotulo="Trocar público"
                      pedido={{
                        tipo: "publico",
                        alvo: j.adset_id,
                        nome: j.nome ?? j.adset_id,
                        opcoes,
                        atual: publicoDe.get(j.adset_id) ?? "rapido",
                        excluidos: idsPorNome(opcoes, (j.publico as { excluidos?: string[] }).excluidos),
                      }}
                    />
                  )}
                  {vivos.length > 1 && (
                    <BotaoGestao ctx={ctx} rotulo="Excluir conjunto" variante="perigo" pedido={{ tipo: "excluir", objeto: "conjunto", alvo: j.adset_id, nome: j.nome ?? j.adset_id, semGasto: false }} />
                  )}
                </div>
              )}

              {seus.length > 0 && (
                <ul className="flex flex-col divide-y divide-line border-t border-line">
                  {seus.map((a) => {
                    const sa = situacao(a.status, null);
                    const outros = vivosNoConjunto.filter((x) => x.ad_id !== a.ad_id && noAr(x.status)).length;
                    return (
                      <li key={a.ad_id} className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 ${removido(a.status) ? "opacity-60" : ""}`}>
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="sobrancelha">Anúncio</span>
                          <span className="font-medium text-ink [overflow-wrap:anywhere]">{a.nome ?? a.ad_id}</span>
                          <Etiqueta tom={sa.tom}>{sa.rotulo}</Etiqueta>
                        </div>
                        {!removido(a.status) && !!a.motivos_revisao?.length && <MotivosRevisao motivos={a.motivos_revisao} reprovado={a.status === "DISAPPROVED"} montada={!!montada} />}
                        {agir && !removido(a.status) && (
                          <div className="flex flex-wrap gap-2">
                            {podeReativar(a.status) ? (
                              <BotaoGestao ctx={ctx} rotulo="Reativar" variante="peso" pedido={{ tipo: "situacao", objeto: "anuncio", alvo: a.ad_id, nome: a.nome ?? a.ad_id, acao: "reativar", outrosNoAr: outros }} />
                            ) : (
                              a.status !== "PAUSED" && (
                                <BotaoGestao ctx={ctx} rotulo="Pausar" variante="perigo" pedido={{ tipo: "situacao", objeto: "anuncio", alvo: a.ad_id, nome: a.nome ?? a.ad_id, acao: "pausar", outrosNoAr: outros }} />
                              )
                            )}
                            <BotaoGestao ctx={ctx} rotulo="Trocar nome" variante="fantasma" pedido={{ tipo: "nome", objeto: "anuncio", alvo: a.ad_id, nome: a.nome ?? "" }} />
                            {vivosNoConjunto.length > 1 && (
                              <BotaoGestao ctx={ctx} rotulo="Excluir" variante="perigo" pedido={{ tipo: "excluir", objeto: "anuncio", alvo: a.ad_id, nome: a.nome ?? a.ad_id, semGasto: false }} />
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}

        {anunciosSoltos.length > 0 && (
          <p className="text-xs text-ink-3">
            {anunciosSoltos.length === 1 ? "1 anúncio" : `${anunciosSoltos.length} anúncios`} sem conjunto lido ainda: {anunciosSoltos.map((a) => a.nome ?? a.ad_id).join(", ")}.
          </p>
        )}

        {removidos.length > 0 && (
          <details className="text-ink-2">
            <summary className="flex min-h-10 cursor-pointer items-center font-[550] text-ink-2">
              {removidos.length === 1 ? "1 conjunto excluído ou arquivado" : `${removidos.length} conjuntos excluídos ou arquivados`}
            </summary>
            <ul className="mt-2 flex flex-col gap-1">
              {removidos.map((j) => (
                <li key={j.adset_id}>
                  {j.nome ?? j.adset_id} · {situacao(j.effective_status, null).rotulo}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Cartao>
  );
}
