import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AtualizarSozinho } from "@/components/AtualizarSozinho";
import { Formulario } from "@/components/Formulario";
import { IconeCheck, IconeCopiar, IconeEnviar, IconeExterno, IconeLapis, IconeLixeira, IconePlay, IconeSeta, IconeSincronizar, IconeVoltar, IconeX } from "@/components/Icones";
import { Aviso, BotaoLink, Campo, Cartao, classeAreaTexto, corAnuncio, Etiqueta, MiniaturaCriativo, Selecao, Tabela, Titulo } from "@/components/ui";
import { exigirGestao, temPapel } from "@/lib/auth/sessao";
import { carregarMetas } from "@/lib/campanhas/metas";
import { situacaoPelosAnuncios } from "@/lib/campanhas/veiculacao";
import { dataHora, moeda } from "@/lib/formato";
import {
  ativarCampanha,
  duplicarCampanha,
  copiarTextosParaTodos,
  enviarParaMeta,
  excluirRascunho,
  publicarNovos,
  removerCriativo,
  salvarCriativo,
  salvarRascunho,
  validarNaMeta,
} from "@/lib/publicacao/acoes";
import { BUCKET_UPLOADS } from "@/lib/publicacao/job";
import { opcoesDePublico } from "@/lib/campanhas/opcoesPublico";
import { CHAMADAS, EVENTOS, problemasDosCriativos, validarRascunho, type ConfigPublicacao, type CriativoRascunho } from "@/lib/publicacao/modelo";
import { TIPOS_PUBLICO, type Publico } from "@/lib/publicos/modelo";
import { rotaDesempenho, rotaOrg } from "@/lib/rotas";
import { SITUACAO_CAMPANHA } from "../situacao";
import { CartaoMetas } from "../CartaoMetas";
import { GestaoCampanha, LinhaAcao, Recolhido } from "../GestaoCampanha";
import { BotaoGestao, type ContextoGestao } from "../AcoesEstrutura";
import { CampanhaExterna } from "./CampanhaExterna";
import { CamposOrcamento } from "./CamposOrcamento";
import { EnviarArquivos } from "./EnviarArquivos";

export const metadata: Metadata = { title: "Campanha" };

const SITUACAO_CRIATIVO: Record<string, string> = {
  pendente: "aguardando envio",
  enviado: "vídeo enviado, a Meta está processando",
  processado: "mídia pronta",
  criado: "anúncio criado",
  erro: "erro",
};

export default async function Campanha({ params }: PageProps<"/o/[org]/campanhas/[id]">) {
  const { org: slug, id } = await params;
  // Id da Meta: campanha criada no Gerenciador (ou montada aqui, que redireciona para o id interno).
  if (/^\d+$/.test(id)) return <CampanhaExterna slug={slug} metaId={id} />;
  const { org, papel, supabase } = await exigirGestao(slug);
  const [{ data: c }, { data: criativos }, { data: config }, { data: operacoes }, { data: publicosOrg }, { data: conjuntos }] = await Promise.all([
    supabase.from("campanhas_assistente").select("*").eq("id", id).eq("organizacao_id", org.id).maybeSingle(),
    supabase.from("criativos_assistente").select("*").eq("campanha_id", id).eq("organizacao_id", org.id).order("ordem").order("criado_em"),
    supabase.from("config_publicacao").select("*").eq("organizacao_id", org.id).maybeSingle(),
    supabase.from("operacoes_meta").select("criado_em, caminho, validacao, status_http, resposta").eq("campanha_id", id).order("criado_em", { ascending: false }).limit(30),
    supabase.from("publicos").select("id, nome, tipo, definicao, meta_audience_id, meta_tamanho, situacao").eq("organizacao_id", org.id).order("nome"),
    supabase.from("conjuntos_assistente").select("id, nome, meta_adset_id, publico_id").eq("campanha_id", id).order("ordem"),
  ]);
  if (!c) notFound();
  // Depois da primeira ativação, a veiculação real (lida da Meta) é o que vale: no ar, pausada, encerrada.
  const [{ data: lidos }, { data: publicacao }] = await Promise.all([
    c.status === "ativa" && c.meta_campaign_id
      ? supabase.from("meta_anuncios").select("status").eq("organizacao_id", org.id).eq("campaign_id", c.meta_campaign_id)
      : Promise.resolve({ data: null as Array<{ status: string | null }> | null }),
    supabase.from("conexoes").select("status").eq("organizacao_id", org.id).eq("tipo", "meta_publicacao").maybeSingle(),
  ]);
  // Na Meta, as metas passam para Gerenciar (valem também para campanhas do Gerenciador).
  const metas = c.meta_campaign_id && temPapel(papel, "gestor") ? await carregarMetas(supabase, org.id, c.meta_campaign_id) : null;
  const statusLidos = (lidos ?? []).map((a) => a.status as string | null);
  const situacao = statusLidos.length ? situacaoPelosAnuncios(statusLidos) : SITUACAO_CAMPANHA[c.status];

  const gestor = temPapel(papel, "gestor");
  // A campanha (verba, datas, público) só muda antes de o conjunto existir na Meta; cada criativo, até virar
  // anúncio. Com erro no meio da criação, dá para corrigir o que ainda não foi criado e tentar de novo.
  const aberta = gestor && ["rascunho", "erro"].includes(c.status);
  // Campanha no ar: recebe anúncios novos e edições (criativo novo com a mesma mídia), publicados num passo próprio.
  const aceitaNovos = gestor && c.status === "ativa";
  const editavel = aberta && !c.meta_adset_id;
  const r = c.rascunho as Record<string, unknown>;
  const lista = (criativos ?? []) as Array<
    CriativoRascunho & {
      arquivo_path: string;
      status: string;
      erro: string | null;
      meta_creative_id: string | null;
      substitui_criativo_id: string | null;
    }
  >;
  const cfg: ConfigPublicacao | null = config ? { ...config, teto_verba_diaria: Number(config.teto_verba_diaria) } : null;
  const publicos = (publicosOrg ?? []) as Publico[];
  const escolhidos = new Set((r.publicos as string[] | undefined) ?? []);
  const excluidos = new Set((r.excluir as string[] | undefined) ?? []);
  const { problemas } = validarRascunho(r, lista, cfg, org.fuso, c.meta_campaign_id ? new Date(0) : new Date(), publicos);
  const { data: previas } = lista.length
    ? await supabase.storage.from(BUCKET_UPLOADS).createSignedUrls(
        lista.map((x) => x.arquivo_path),
        3600,
      )
    : { data: [] };
  const previa = new Map((previas ?? []).flatMap((p) => (p.path && p.signedUrl ? [[p.path, p.signedUrl] as const] : [])));
  const hidden = (
    <>
      <input type="hidden" name="organizacao_id" value={org.id} />
      <input type="hidden" name="id" value={id} />
    </>
  );
  // Formulários de um criativo: o "id" é o do criativo (com o da campanha junto, o FormData.get pegaria o primeiro).
  const soOrg = <input type="hidden" name="organizacao_id" value={org.id} />;
  const orcamento = r.tipo_orcamento === "total" ? `${moeda(Number(r.verba_total), org.moeda)} no total` : `${moeda(Number(r.verba_diaria), org.moeda)}/dia`;
  // Excluir na Meta antes da primeira ativação (montou errado, como o evento de otimização, que a Meta não deixa
  // trocar depois de publicado): sai da Meta e da plataforma, para montar de novo.
  const excluirNaMeta =
    gestor && c.meta_campaign_id && publicacao?.status === "ativa" && ["criada", "erro"].includes(c.status) ? (
      <BotaoGestao
        ctx={{ orgId: org.id, campanha: c.meta_campaign_id, moeda: org.moeda, fuso: org.fuso, teto: 0, slug } satisfies ContextoGestao}
        rotulo="Excluir campanha"
        variante="perigo"
        pedido={{ tipo: "excluir", objeto: "campanha", alvo: c.meta_campaign_id, nome: c.nome, semGasto: true }}
      />
    ) : null;
  const pendentes = aceitaNovos ? lista.filter((x) => x.status !== "criado") : [];
  const problemasNovos = pendentes.length ? problemasDosCriativos(lista) : [];
  const { data: publicando } = pendentes.length
    ? await supabase.from("sincronizacoes").select("id").eq("organizacao_id", org.id).eq("tipo", "meta_publicacao").eq("alvo", id).in("status", ["na_fila", "rodando"]).limit(1)
    : { data: [] };
  const criandoNovos = !!publicando?.length;
  const nomePorId = new Map(lista.map((x) => [x.id, x.nome]));
  // Antes da primeira ativação: trocar evento e público de cada conjunto direto aqui (a Meta não deixa editar o evento).
  const ajustarConjuntos = gestor && c.status === "criada" && !!c.meta_campaign_id && publicacao?.status === "ativa";
  const opcoesPublico = ajustarConjuntos ? await opcoesDePublico(supabase, org.id) : [];
  const ctxGestao: ContextoGestao | null = c.meta_campaign_id ? { orgId: org.id, campanha: c.meta_campaign_id, moeda: org.moeda, fuso: org.fuso, teto: 0, slug } : null;
  const linkGerenciador =
    c.meta_campaign_id && c.account_id
      ? `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${String(c.account_id).replace("act_", "")}&selected_campaign_ids=${c.meta_campaign_id}`
      : null;

  // ── Peças usadas em mais de um estado ──
  const formCriativo = (x: (typeof lista)[number], i: number) => (
    <div key={x.id} className="grid gap-4 border-t border-line pt-5 sm:grid-cols-[140px_1fr]">
      <div className="flex flex-col gap-1">
        <MiniaturaCriativo src={previa.get(x.arquivo_path)} tipo={x.tipo} cor={corAnuncio(i)} controles natural className="w-full self-start" />
        {c.status !== "rascunho" && <span className={`text-xs ${x.status === "erro" ? "text-err" : "text-ink-2"}`}>{x.erro ?? SITUACAO_CRIATIVO[x.status]}</span>}
      </div>
      <div className="flex flex-col gap-2">
        {x.substitui_criativo_id && (
          <p className="text-sm text-ink-2">
            Edição de “{nomePorId.get(x.substitui_criativo_id) ?? "anúncio publicado"}”: ao publicar, este anúncio entra no ar e o anterior é pausado.
          </p>
        )}
        <Formulario acao={salvarCriativo} rotulo="Salvar anúncio" variante="secundario" className="grid gap-2">
          {soOrg}
          <input type="hidden" name="id" value={x.id} />
          <Campo rotulo={`Anúncio ${i + 1}: nome`} name="nome" defaultValue={x.nome} required />
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Texto principal</span>
            <textarea name="texto" defaultValue={x.texto} rows={4} className={classeAreaTexto} />
          </label>
          <div className="grid gap-2 sm:grid-cols-2">
            <Campo rotulo="Título" name="titulo" defaultValue={x.titulo} />
            <Selecao rotulo="Botão" name="chamada" defaultValue={x.chamada}>
              {Object.entries(CHAMADAS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Selecao>
          </div>
          <Campo
            rotulo="Página de destino deste anúncio (opcional)"
            name="url_destino"
            type="url"
            defaultValue={x.url_destino ?? ""}
            placeholder={String(r.url_destino || "https://")}
            ajuda="Em branco, usa a da campanha. Use quando o anúncio fala de algo específico: a pessoa cai direto na parte do site que continua a promessa dele (ex.: ?para=vender)."
          />
        </Formulario>
        <div className="flex flex-wrap gap-2">
          {lista.length > 1 && !x.substitui_criativo_id && (
            <Formulario acao={copiarTextosParaTodos} rotulo="Usar este texto em todos" icone={<IconeCopiar tamanho={16} />} variante="fantasma" confirmar="Copiar texto, título e botão deste anúncio para todos os outros?">
              {soOrg}
              <input type="hidden" name="id" value={x.id} />
            </Formulario>
          )}
          <Formulario acao={removerCriativo} rotulo={x.substitui_criativo_id ? "Desistir da edição" : "Remover"} icone={x.substitui_criativo_id ? <IconeX tamanho={16} /> : <IconeLixeira tamanho={16} />} variante="perigo" confirmar={`Remover “${x.nome}”?`}>
            {soOrg}
            <input type="hidden" name="id" value={x.id} />
          </Formulario>
        </div>
      </div>
    </div>
  );
  const leituraCriativo = (x: (typeof lista)[number], i: number) => (
    <div key={x.id} className="grid gap-4 border-t border-line pt-5 first:border-t-0 first:pt-0 sm:grid-cols-[96px_1fr]">
      <div className="flex flex-col gap-1">
        <MiniaturaCriativo src={previa.get(x.arquivo_path)} tipo={x.tipo} cor={corAnuncio(i)} controles natural className="w-full self-start" />
        {c.status !== "rascunho" && x.status !== "criado" && <span className={`text-xs ${x.status === "erro" ? "text-err" : "text-ink-2"}`}>{x.erro ?? SITUACAO_CRIATIVO[x.status]}</span>}
      </div>
      <div className="flex flex-col gap-1 text-sm">
        <div className="font-medium">{x.nome}</div>
        <p className="whitespace-pre-line text-ink-2">{x.texto}</p>
        <p>
          <strong>{x.titulo}</strong> · {CHAMADAS[x.chamada as keyof typeof CHAMADAS] ?? x.chamada}
        </p>
        {x.url_destino && <p className="truncate text-xs text-ink-3">Destino: {x.url_destino}</p>}
        {x.substitui_criativo_id && <p className="text-xs text-ink-3">Substituiu “{nomePorId.get(x.substitui_criativo_id) ?? "anúncio anterior"}”.</p>}
      </div>
    </div>
  );
  const comoFoiMontada = (
    <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
      <div>
        <dt className="text-ink-2">Orçamento</dt>
        <dd>{orcamento}</dd>
      </div>
      <div>
        <dt className="text-ink-2">A Meta busca</dt>
        <dd>{EVENTOS[String(r.evento) as keyof typeof EVENTOS] ?? String(r.evento)}</dd>
      </div>
      <div>
        <dt className="text-ink-2">Início / fim</dt>
        <dd>
          {String(r.inicio).replace("T", " ")}
          {r.fim ? ` → ${String(r.fim).replace("T", " ")}` : ""}
        </dd>
      </div>
      <div className="sm:col-span-2">
        <dt className="text-ink-2">Página de destino</dt>
        <dd className="truncate">{String(r.url_destino)}</dd>
      </div>
      {(Number(r.meta_cadastro) > 0 || Number(r.meta_venda) > 0) && !c.meta_campaign_id && (
        <div>
          <dt className="text-ink-2">Metas</dt>
          <dd>
            {[
              Number(r.meta_cadastro) > 0 && `${moeda(Number(r.meta_cadastro), org.moeda)} por cadastro`,
              Number(r.meta_venda) > 0 && `${moeda(Number(r.meta_venda), org.moeda)} por ${org.funil === "cadastro_teste_venda" ? "assinante" : "venda"}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </dd>
        </div>
      )}
      <div className="sm:col-span-3">
        <dt className="text-ink-2">Público</dt>
        <dd>
          {escolhidos.size
            ? publicos
                .filter((p) => escolhidos.has(p.id))
                .map((p) => p.nome)
                .join(", ")
            : `Brasil, ${String(r.idade_min)}–${String(r.idade_max)}${r.publico_advantage !== false ? ", Advantage+" : ""}`}
          {excluidos.size
            ? ` · exclui ${publicos
                .filter((p) => excluidos.has(p.id))
                .map((p) => p.nome)
                .join(", ")}`
            : ""}
        </dd>
      </div>
    </dl>
  );
  const registro =
    gestor && !!operacoes?.length ? (
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-[550] text-ink">Registro de chamadas à Meta</h3>
        <p className="text-ink-2">Tudo o que o sistema enviou à Meta para esta campanha. Útil para o suporte.</p>
        <div className="overflow-hidden rounded-md border border-line">
          <Tabela>
            <thead>
              <tr>
                <th>Quando</th>
                <th>Chamada</th>
                <th>Resultado</th>
              </tr>
            </thead>
            <tbody>
              {operacoes.map((o, i) => {
                const resp = o.resposta as {
                  id?: string;
                  error?: { error_user_msg?: string; message?: string };
                } | null;
                return (
                  <tr key={i}>
                    <td className="whitespace-nowrap">{dataHora(o.criado_em, org.fuso)}</td>
                    <td className="font-mono text-xs">
                      {o.validacao ? "validar " : ""}
                      {o.caminho}
                    </td>
                    <td className="text-xs">
                      {resp?.error ? <span className="text-err">{resp.error.error_user_msg ?? resp.error.message}</span> : resp?.id ? `criado ${resp.id}` : `HTTP ${o.status_http}`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Tabela>
        </div>
      </div>
    ) : null;
  const linhaDuplicar = gestor && (
    <LinhaAcao titulo="Duplicar como rascunho" texto="Cria uma campanha nova com a mesma verba, públicos e anúncios, para ajustar e publicar. Esta não muda.">
      <Formulario acao={duplicarCampanha} rotulo="Duplicar" icone={<IconeCopiar tamanho={16} />} variante="secundario" className="flex flex-col items-end gap-2">
        {hidden}
        <input type="hidden" name="slug" value={slug} />
      </Formulario>
    </LinhaAcao>
  );
  const linkRastreio = (
    <p className="text-ink-2">
      Depois da análise da Meta, confira o rastreio em{" "}
      <Link href={rotaOrg(slug, c.meta_campaign_id ? `/rastreio/${c.meta_campaign_id}` : "/rastreio")}>Rastreio desta campanha</Link> e faça o teste de ponta a ponta.
    </p>
  );
  const detalhesFechados = (conteudo: ReactNode) => (
    <Recolhido titulo="Detalhes técnicos" resumo="O registro do que o sistema enviou à Meta.">
      <div className="flex flex-col gap-6 text-sm">{conteudo}</div>
    </Recolhido>
  );
  const podeRenomear = gestor && c.status === "ativa" && !!c.meta_campaign_id && publicacao?.status === "ativa" && ctxGestao;
  const titulo = (
    <Titulo
      aoLado={
        podeRenomear && ctxGestao ? (
          <BotaoGestao
            ctx={ctxGestao}
            rotulo="Trocar nome"
            variante="fantasma"
            icone={<IconeLapis tamanho={16} />}
            className="min-h-9 px-2.5"
            pedido={{ tipo: "nome", objeto: "campanha", alvo: c.meta_campaign_id!, nome: c.nome }}
          />
        ) : null
      }
      sobrancelha={
        <Link href={rotaOrg(slug, "/campanhas")} className="inline-flex items-center gap-1 normal-case tracking-normal text-accent-text">
          <IconeVoltar tamanho={14} /> Campanhas
        </Link>
      }
      acoes={
        <div className="flex flex-wrap items-center gap-3">
          <Etiqueta tom={situacao.tom}>{situacao.rotulo}</Etiqueta>
          {c.meta_campaign_id && (
            <BotaoLink variante="secundario" href={rotaDesempenho(slug, c.meta_campaign_id)}>
              Ver desempenho
              <IconeSeta tamanho={16} />
            </BotaoLink>
          )}
        </div>
      }
    >
      {c.nome}
    </Titulo>
  );

  // ── Campanha no ar: gestão do dia a dia ──
  if (c.status === "ativa" && c.meta_campaign_id) {
    const publicados = lista.filter((x) => x.status === "criado");
    const cartaoNovos = aceitaNovos && pendentes.length > 0 && (
      <Cartao
        titulo={<span id="novos">Anúncios novos</span>}
        descricao="Escreva o texto de cada um e publique. Cada anúncio novo entra em todos os públicos no ar da campanha, depois da análise da Meta."
      >
        <div className="flex flex-col gap-5">
          {pendentes.map((x) => formCriativo(x, lista.indexOf(x)))}
          <div className="flex flex-col gap-4 border-t border-line pt-5 text-sm">
            {criandoNovos && <AtualizarSozinho />}
            {criandoNovos ? (
              <Aviso>Criando na Meta. Esta página se atualiza sozinha; vídeos novos podem levar alguns minutos para a Meta processar.</Aviso>
            ) : problemasNovos.length ? (
              <Aviso tom="alerta">
                <div className="font-medium">Antes de publicar, falta resolver:</div>
                <ul className="mt-1 list-disc pl-5">
                  {problemasNovos.map((p, i) => (
                    <li key={i}>{p.texto}</li>
                  ))}
                </ul>
              </Aviso>
            ) : (
              <Formulario acao={publicarNovos} rotulo="Publicar" icone={<IconeEnviar tamanho={16} />} variante="peso" className="flex flex-col gap-3 rounded-lg border border-line bg-surface-2 p-4">
                {hidden}
                <div className="font-[550] text-ink">Publicar {pendentes.length === 1 ? "1 anúncio" : `${pendentes.length} anúncios`}</div>
                <ul className="list-disc pl-5">
                  {pendentes.map((x) => (
                    <li key={x.id}>
                      {x.nome}
                      {x.substitui_criativo_id ? ` (substitui “${nomePorId.get(x.substitui_criativo_id) ?? "anúncio anterior"}”, que será pausado)` : " (novo)"}
                    </li>
                  ))}
                </ul>
                <Campo rotulo="Digite PUBLICAR para confirmar" name="confirmacao" autoComplete="off" required />
              </Formulario>
            )}
          </div>
        </div>
      </Cartao>
    );
    return (
      <>
        {titulo}
        <div className="grid gap-6">
          {c.erro && <Aviso tom="erro">{c.erro}</Aviso>}
          <GestaoCampanha
            supabase={supabase}
            org={org}
            metaCampaignId={c.meta_campaign_id}
            podeAgir={gestor}
            publicacaoAtiva={publicacao?.status === "ativa"}
            rotaConfiguracoes={rotaOrg(slug, "/configuracoes")}
            rotaBalanco={`${rotaDesempenho(slug, c.meta_campaign_id)}?aba=balanco`}
            linkGerenciador={linkGerenciador}
            montadaAqui={aceitaNovos ? { id, destino: String(r.url_destino ?? "") } : null}
            meio={
              <>
                {cartaoNovos}
                {metas && <CartaoMetas orgId={org.id} metaCampaignId={c.meta_campaign_id} metas={metas} funil={org.funil} moeda={org.moeda} />}
              </>
            }
            outrasAcoes={linhaDuplicar}
            detalhes={
              <>
                <div className="flex flex-col gap-3">
                  <h3 className="text-sm font-[550] text-ink">Como foi montada</h3>
                  {comoFoiMontada}
                  <p className="text-xs text-ink-3">Ativada em {dataHora(c.ativada_em, org.fuso)}. Verba, datas e situação de agora estão no resumo, no topo.</p>
                </div>
                {publicados.length > 0 && (
                  <div className="flex flex-col gap-3">
                    <h3 className="text-sm font-[550] text-ink">Textos dos anúncios publicados</h3>
                    {publicados.map((x) => leituraCriativo(x, lista.indexOf(x)))}
                  </div>
                )}
                {linkRastreio}
                {registro}
              </>
            }
          />
        </div>
      </>
    );
  }

  // ── Antes da ativação: montar, revisar, criar e ativar ──
  return (
    <>
      {["criando", "ativando"].includes(c.status) && <AtualizarSozinho />}
      {titulo}

      <div className="grid gap-6">
        {c.erro && <Aviso tom="erro">{c.erro}</Aviso>}
        {c.status === "criando" && <Aviso>Criando na Meta. Esta página se atualiza sozinha; vídeos podem levar alguns minutos para a Meta processar.</Aviso>}

        {["criada", "ativando", "ativa"].includes(c.status) && (
          <Cartao
            titulo={c.status === "criada" ? "Criada na Meta, ainda pausada" : c.status === "ativando" ? "Ativando…" : "Campanha ativa"}
            descricao={
              c.status === "criada"
                ? "Nada foi gasto. Confira se está como você quer e ative quando estiver pronto."
                : c.status === "ativando"
                  ? "Ligando campanha, públicos e anúncios na Meta. Esta página se atualiza sozinha."
                  : `Ativada em ${dataHora(c.ativada_em, org.fuso)}.`
            }
          >
            <div className="flex flex-col gap-5 text-sm">
              {c.status === "criada" && gestor && (
                <Formulario acao={ativarCampanha} rotulo="Ativar campanha" icone={<IconePlay tamanho={16} />} variante="peso" className="flex flex-col gap-3 rounded-lg border border-line bg-surface-2 p-4">
                  {hidden}
                  <p>
                    Ativar liga os anúncios, os públicos e a campanha. O orçamento de <strong>{orcamento}</strong> passa a ser gasto a partir do início programado, depois da análise da Meta.
                  </p>
                  <Campo rotulo="Digite ATIVAR para confirmar" name="confirmacao" autoComplete="off" required />
                </Formulario>
              )}
              {!!conjuntos?.length && (
                <div className="flex flex-col gap-2">
                  <h3 className="font-[550] text-ink">{conjuntos.length === 1 ? "Público" : `${conjuntos.length} públicos (um conjunto de anúncios para cada)`}</h3>
                  {ajustarConjuntos && <p className="text-ink-2">Antes de ativar, ainda dá para trocar o público e o que a Meta busca em cada um. Depois, isso fica em “Mais ações”.</p>}
                  <ul className="flex flex-col divide-y divide-line">
                    {conjuntos.map((cj) => (
                      <li key={cj.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                        <span className="flex min-w-0 flex-wrap items-center gap-2">
                          <Etiqueta tom={cj.meta_adset_id ? "ok" : "info"}>{cj.meta_adset_id ? "Criado" : "Pendente"}</Etiqueta>
                          <span className="text-ink [overflow-wrap:anywhere]">{cj.nome}</span>
                        </span>
                        {ajustarConjuntos && ctxGestao && cj.meta_adset_id && (
                          <span className="flex flex-wrap gap-2">
                            <BotaoGestao
                              ctx={ctxGestao}
                              rotulo="Trocar público"
                              pedido={{
                                tipo: "publico",
                                alvo: cj.meta_adset_id,
                                nome: cj.nome,
                                opcoes: opcoesPublico,
                                atual: cj.publico_id ?? "rapido",
                                excluidos: [...excluidos].filter((x) => opcoesPublico.some((o) => o.id === x && o.excluivel)),
                              }}
                            />
                            <BotaoGestao
                              ctx={ctxGestao}
                              rotulo="Trocar o que a Meta busca"
                              pedido={{
                                tipo: "evento",
                                alvo: cj.meta_adset_id,
                                nome: cj.nome,
                                atual: String(r.evento ?? ""),
                                anuncios: lista.length,
                                ligado: false,
                                orcamentoTotal: r.tipo_orcamento === "total" && conjuntos.length === 1,
                              }}
                            />
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="flex flex-col gap-1.5 border-t border-line pt-4">
                {linkRastreio}
                {linkGerenciador && (
                  <a href={linkGerenciador} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 self-start font-medium text-accent-text">
                    Conferir no Gerenciador de Anúncios <IconeExterno tamanho={15} />
                  </a>
                )}
              </div>
            </div>
          </Cartao>
        )}

        {/* ── Rascunho ── */}
        <Cartao
          titulo={c.meta_adset_id ? "Como foi montada" : "1. Campanha"}
          descricao={
            c.meta_adset_id
              ? "O que foi enviado à Meta na criação."
              : "Objetivo Cadastros, destino site, atribuição 7 dias clique / 1 dia visualização e Parâmetros de URL: definidos pelo sistema."
          }
        >
          {editavel ? (
            <Formulario acao={salvarRascunho} rotulo="Salvar" className="grid gap-3 sm:grid-cols-2">
              {hidden}
              <Campo rotulo="Nome da campanha" name="nome" defaultValue={c.nome} required className="sm:col-span-2" />
              <CamposOrcamento
                tipo={r.tipo_orcamento === "total" ? "total" : "diario"}
                diaria={Number(r.verba_diaria) || 0}
                total={Number(r.verba_total) || 0}
                teto={cfg ? moeda(cfg.teto_verba_diaria, org.moeda) : null}
                inicio={String(r.inicio ?? "")}
                fim={String(r.fim ?? "")}
              />
              <Selecao rotulo="Otimizar para" name="evento" defaultValue={String(r.evento ?? "COMPLETE_REGISTRATION")}>
                {Object.entries(EVENTOS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Selecao>
              <Campo rotulo="Início" name="inicio" type="datetime-local" defaultValue={String(r.inicio ?? "")} required ajuda={`Horário de ${org.fuso}.`} />
              <Campo
                rotulo="Fim"
                name="fim"
                type="datetime-local"
                defaultValue={String(r.fim ?? "")}
                ajuda="Obrigatório com orçamento total. Com orçamento diário, em branco roda até você pausar."
              />
              <Campo
                rotulo="Página de destino"
                name="url_destino"
                type="url"
                defaultValue={String(r.url_destino ?? "")}
                placeholder="https://"
                required
                className="sm:col-span-2"
                ajuda="Sem utm_: o sistema acrescenta os Parâmetros de URL sozinho."
              />
              <fieldset className="flex flex-col gap-2 text-sm sm:col-span-2">
                <legend className="mb-1 font-[550]">Público</legend>
                <p className="text-xs text-ink-3">
                  Cada público marcado vira um conjunto de anúncios, e o Desempenho mostra qual vende. Com mais de um, o orçamento fica na campanha e a Meta distribui.{" "}
                  <Link href={rotaOrg(slug, "/publicos")}>Gerenciar públicos</Link>
                </p>
                {publicos.length ? (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {publicos.map((p) => (
                      <label
                        key={p.id}
                        className="flex min-h-11 items-center gap-2.5 rounded-md border border-line px-3 py-2 has-[:checked]:border-accent has-[:checked]:bg-accent-soft"
                      >
                        <input type="checkbox" name="publicos" value={p.id} defaultChecked={escolhidos.has(p.id)} className="size-4 accent-accent" />
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{p.nome}</span>
                          <span className="text-xs text-ink-3">{TIPOS_PUBLICO[p.tipo]}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                ) : (
                  <p className="text-ink-2">Nenhum público salvo: a campanha usa o público rápido abaixo.</p>
                )}
              </fieldset>
              {publicos.some((p) => p.tipo !== "detalhado") && (
                <fieldset className="flex flex-col gap-2 text-sm sm:col-span-2">
                  <legend className="mb-1 font-[550]">Excluir</legend>
                  <div className="flex flex-wrap gap-2">
                    {publicos
                      .filter((p) => p.tipo !== "detalhado")
                      .map((p) => (
                        <label
                          key={p.id}
                          className="flex min-h-10 items-center gap-2 rounded-full border border-line px-3 has-[:checked]:border-err-line has-[:checked]:bg-err-soft"
                        >
                          <input type="checkbox" name="excluir" value={p.id} defaultChecked={excluidos.has(p.id)} className="size-4" />
                          {p.nome}
                        </label>
                      ))}
                  </div>
                  <span className="text-xs text-ink-3">Ex.: excluir os pagantes para não gastar verba com quem já é cliente.</span>
                </fieldset>
              )}
              <fieldset className="grid gap-3 text-sm sm:col-span-2 sm:grid-cols-2">
                <legend className="mb-1 font-[550]">Metas (opcional)</legend>
                <p className="text-xs text-ink-3 sm:col-span-2">
                  Quanto você aceita pagar por resultado. Depois de 5 dias no ar, a leitura da campanha avisa se o custo passou da meta. Dá para mudar depois, em Gerenciar.
                </p>
                {org.funil !== "venda_direta" && (
                  <Campo rotulo="Custo por cadastro" name="meta_cadastro" inputMode="decimal" defaultValue={Number(r.meta_cadastro) || ""} placeholder="Ex.: 3,00" />
                )}
                <Campo
                  rotulo={org.funil === "cadastro_teste_venda" ? "Custo por assinante" : "Custo por venda"}
                  name="meta_venda"
                  inputMode="decimal"
                  defaultValue={Number(r.meta_venda) || ""}
                  placeholder="Ex.: 60,00"
                />
              </fieldset>
              <details className="sm:col-span-2" open={!publicos.length}>
                <summary className="flex min-h-10 cursor-pointer items-center text-sm font-[550] text-accent-text">Público rápido (quando nenhum público salvo é marcado)</summary>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <Campo rotulo="Idade mínima" name="idade_min" type="number" min="18" max="65" defaultValue={Number(r.idade_min ?? 18)} />
                  <Campo rotulo="Idade máxima" name="idade_max" type="number" min="18" max="65" defaultValue={Number(r.idade_max ?? 65)} />
                  <label className="flex items-start gap-2 text-sm sm:col-span-2">
                    <input type="checkbox" name="publico_advantage" defaultChecked={r.publico_advantage !== false} className="mt-1 size-4 accent-accent" />
                    <span>
                      <span className="font-medium">Deixar a Meta ampliar o público (Advantage+)</span>
                      <span className="block text-xs text-ink-2">Recomendado. A idade vira sugestão e a Meta busca quem tem mais chance de se cadastrar. Público: Brasil.</span>
                    </span>
                  </label>
                </div>
              </details>
            </Formulario>
          ) : (
            comoFoiMontada
          )}
        </Cartao>

        <Cartao
          titulo={aberta ? "2. Anúncios" : "Anúncios"}
          descricao={aberta ? "Cada arquivo vira um anúncio. O nome do anúncio é o que aparece no Desempenho: use o gancho (ex.: “A1 | B gaveta”)." : undefined}
        >
          <div className="flex flex-col gap-5">
            {aberta && <EnviarArquivos orgId={org.id} campanhaId={id} />}
            {lista.map((x, i) => (aberta && !x.meta_creative_id ? formCriativo(x, i) : leituraCriativo(x, i)))}
            {!lista.length && !aberta && <p className="text-sm text-ink-2">Sem anúncios.</p>}
          </div>
        </Cartao>

        {aberta && (
          <Cartao titulo="3. Revisar e criar" descricao="O sistema cria campanha, públicos e anúncios na Meta, todos pausados. Nada é gasto até você ativar.">
            <div className="flex flex-col gap-4">
              {problemas.length ? (
                <Aviso tom="alerta">
                  <div className="font-medium">Falta resolver:</div>
                  <ul className="mt-1 list-disc pl-5">
                    {problemas.map((p, i) => (
                      <li key={i}>{p.texto}</li>
                    ))}
                  </ul>
                </Aviso>
              ) : (
                <Aviso tom="ok">
                  Pronto para criar: {lista.length} anúncio(s) em “{c.nome}”, {orcamento}, a partir de {String(r.inicio).replace("T", " ")}. Rastreio automático (Parâmetros de URL
                  e conjunto de dados {cfg?.pixel_id}).
                </Aviso>
              )}
              <div className="flex flex-wrap gap-3">
                {!problemas.length && (
                  <Formulario
                    acao={enviarParaMeta}
                    rotulo={c.meta_campaign_id ? "Tentar de novo" : "Criar na Meta (pausada)"}
                    icone={c.meta_campaign_id ? <IconeSincronizar tamanho={16} /> : <IconeEnviar tamanho={16} />}
                    variante="peso"
                    confirmar={c.meta_campaign_id ? "Continuar a criação de onde parou?" : "Criar a campanha na Meta? Ela fica pausada até você ativar."}
                  >
                    {hidden}
                  </Formulario>
                )}
                <Formulario acao={validarNaMeta} rotulo="Só conferir com a Meta" icone={<IconeCheck tamanho={16} />} variante="secundario">
                  {hidden}
                </Formulario>
              </div>
            </div>
          </Cartao>
        )}

        {gestor && (
          <Recolhido titulo="Outras ações" resumo={c.meta_campaign_id ? "Duplicar e excluir." : "Duplicar e excluir o rascunho."}>
            <ul className="flex flex-col divide-y divide-line">
              {linhaDuplicar}
              {excluirNaMeta && (
                <LinhaAcao
                  titulo="Excluir campanha"
                  texto="Montou algo errado que a Meta não deixa mudar? Como nunca foi ativada, ela sai da Meta e da plataforma, sem gasto, e você monta de novo."
                >
                  {excluirNaMeta}
                </LinhaAcao>
              )}
              {!c.meta_campaign_id && (
                <LinhaAcao titulo="Excluir rascunho" texto="Apaga o rascunho e os arquivos enviados. Nada foi criado na Meta.">
                  <Formulario acao={excluirRascunho} rotulo="Excluir rascunho" icone={<IconeLixeira tamanho={16} />} variante="perigo" confirmar="Excluir este rascunho e os arquivos enviados?" className="flex flex-col items-end gap-2">
                    {hidden}
                    <input type="hidden" name="slug" value={slug} />
                  </Formulario>
                </LinhaAcao>
              )}
            </ul>
          </Recolhido>
        )}

        {registro && detalhesFechados(registro)}
      </div>
    </>
  );
}
