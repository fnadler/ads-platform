"use client";

/* eslint-disable @next/next/no-img-element -- miniaturas vêm de URL assinada do Storage, que expira */
import { useActionState, useState } from "react";
import { IconeEnviar, IconeLapis, IconeMais, IconePlay } from "@/components/Icones";
import { Modal } from "@/components/Modal";
import { Aviso, Botao, Campo, classeAreaTexto, Selecao } from "@/components/ui";
import { editarAnuncio } from "@/lib/publicacao/acoes";
import { EnviarArquivos } from "./[id]/EnviarArquivos";

// Peças do anúncio em Gerenciar: a miniatura no formato real (abre o anúncio maior, com o vídeo tocando), a
// edição numa janela (sem sair da lista) e o envio de anúncios novos.

export interface Peca {
  nome: string;
  cor?: string;
  /** Imagem (ou capa do vídeo). */
  imagem?: string | null;
  /** Vídeo enviado aqui: toca na janela. */
  video?: string | null;
  texto?: string | null;
  titulo?: string | null;
  chamada?: string | null;
}

/** A mídia no formato dela (quadrado, vertical, horizontal): nada de cortar para caber num molde. */
function Midia({ peca, grande }: { peca: Peca; grande?: boolean }) {
  if (grande && peca.video)
    return <video src={peca.video} controls autoPlay playsInline className="mx-auto block max-h-[70dvh] w-auto max-w-full rounded-md bg-black" poster={peca.imagem ?? undefined} />;
  if (peca.imagem)
    return <img src={peca.imagem} alt="" className={grande ? "mx-auto block h-auto max-h-[70dvh] w-auto max-w-full rounded-md" : "block h-auto w-full rounded-[inherit]"} />;
  if (peca.video) return <video src={`${peca.video}#t=0.1`} muted playsInline preload="metadata" className="block h-auto w-full rounded-[inherit]" />;
  return <div className="aspect-square w-full bg-sunken" />;
}

/** Miniatura clicável: abre o anúncio maior, com texto, título e botão como a pessoa vai ver. */
export function VerAnuncio({ peca, className = "w-14" }: { peca: Peca; className?: string }) {
  const [aberto, setAberto] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setAberto(true)}
        aria-label={`Ver o anúncio “${peca.nome}” maior`}
        className={`relative block shrink-0 self-start overflow-hidden rounded-md border border-line bg-sunken transition-shadow hover:shadow-pop focus-visible:outline-2 focus-visible:outline-accent ${className}`}
      >
        <span className="block max-h-28 overflow-hidden">
          <Midia peca={peca} />
        </span>
        {peca.cor && <span className="absolute inset-x-0 top-0 h-1" style={{ background: peca.cor }} />}
        {peca.video && (
          <span className="absolute inset-0 flex items-center justify-center">
            <span className="flex size-7 items-center justify-center rounded-full bg-[rgb(6_13_43/0.6)] text-white">
              <IconePlay tamanho={12} />
            </span>
          </span>
        )}
      </button>
      <Modal aberto={aberto} aoFechar={() => setAberto(false)} titulo={peca.nome} className="max-w-4xl">
        <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]">
          <div className="min-w-0">
            <Midia peca={peca} grande />
          </div>
          <dl className="flex flex-col gap-4 text-sm">
            <div className="flex flex-col gap-1">
              <dt className="text-xs font-[550] text-ink-3">Legenda</dt>
              <dd className="whitespace-pre-line text-ink">{peca.texto || <span className="text-ink-3">Sem legenda lida.</span>}</dd>
            </div>
            <div className="flex flex-col gap-1">
              <dt className="text-xs font-[550] text-ink-3">Título</dt>
              <dd className="font-[550] text-ink">{peca.titulo || <span className="font-normal text-ink-3">Sem título.</span>}</dd>
            </div>
            {peca.chamada && (
              <div className="flex flex-col items-start gap-1">
                <dt className="text-xs font-[550] text-ink-3">Botão</dt>
                <dd className="rounded-md border border-line-strong px-3 py-1.5 text-xs font-[550] text-ink">{peca.chamada}</dd>
              </div>
            )}
          </dl>
        </div>
      </Modal>
    </>
  );
}

export interface CriativoEditavel {
  id: string;
  /** Nome sugerido para a versão nova (ex.: “A1 | B gaveta v2”). */
  nome: string;
  nomeAtual: string;
  texto: string;
  titulo: string;
  chamada: string;
  url_destino: string | null;
  /** Reprovado ou com erro: aí o padrão é pausar já. */
  comProblema?: boolean;
}

/** Editar um anúncio publicado numa janela: muda os textos e publica a versão nova; a atual é pausada. */
export function EditarAnuncio({ orgId, criativo, peca, chamadas, destinoDaCampanha }: { orgId: string; criativo: CriativoEditavel; peca: Peca; chamadas: Record<string, string>; destinoDaCampanha: string }) {
  const [aberto, setAberto] = useState(false);
  const [vez, setVez] = useState(0);
  return (
    <>
      <Botao
        type="button"
        variante="secundario"
        className="px-3"
        onClick={() => {
          setVez((v) => v + 1);
          setAberto(true);
        }}
      >
        <IconeLapis tamanho={16} />
        Editar
      </Botao>
      <Modal aberto={aberto} aoFechar={() => setAberto(false)} titulo={`Editar “${criativo.nomeAtual}”`} className="max-w-4xl">
        <FormEdicao key={vez} orgId={orgId} criativo={criativo} peca={peca} chamadas={chamadas} destinoDaCampanha={destinoDaCampanha} fechar={() => setAberto(false)} />
      </Modal>
    </>
  );
}

function FormEdicao({
  orgId,
  criativo,
  peca,
  chamadas,
  destinoDaCampanha,
  fechar,
}: {
  orgId: string;
  criativo: CriativoEditavel;
  peca: Peca;
  chamadas: Record<string, string>;
  destinoDaCampanha: string;
  fechar: () => void;
}) {
  const [estado, enviar, enviando] = useActionState(editarAnuncio, null);
  const [troca, setTroca] = useState<"na_aprovacao" | "agora">(criativo.comProblema ? "agora" : "na_aprovacao");
  if (estado?.mensagem)
    return (
      <div className="flex flex-col gap-3">
        <Aviso tom="ok">{estado.mensagem}</Aviso>
        <p className="text-xs text-ink-3">A lista de anúncios mostra o novo depois da próxima leitura da Meta, em cerca de 2 minutos.</p>
        <div>
          <Botao type="button" variante="secundario" onClick={fechar}>
            Fechar
          </Botao>
        </div>
      </div>
    );
  return (
    <form action={enviar} className="grid gap-5 md:grid-cols-[12rem_minmax(0,1fr)]">
      <input type="hidden" name="organizacao_id" value={orgId} />
      <input type="hidden" name="id" value={criativo.id} />
      <div className="flex flex-col gap-2">
        <div className="overflow-hidden rounded-md border border-line">
          <Midia peca={peca} />
        </div>
        <p className="text-xs text-ink-3">A imagem ou o vídeo continua o mesmo. Para trocar o arquivo, adicione um anúncio novo.</p>
      </div>
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-[550] text-ink">Legenda</span>
          <textarea name="texto" defaultValue={criativo.texto} rows={6} className={classeAreaTexto} />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <Campo rotulo="Título" name="titulo" defaultValue={criativo.titulo} />
          <Selecao rotulo="Botão" name="chamada" defaultValue={criativo.chamada}>
            {Object.entries(chamadas).map(([k, v]) => (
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
          defaultValue={criativo.url_destino ?? ""}
          placeholder={destinoDaCampanha || "https://"}
          ajuda="Em branco, usa a página da campanha."
        />
        <Campo rotulo="Nome da versão nova" name="nome" defaultValue={criativo.nome} required ajuda="É o nome que aparece no Desempenho." />
        <fieldset className="flex flex-col gap-2 text-sm">
          <legend className="mb-1.5 font-[550] text-ink">Quando pausar “{criativo.nomeAtual}”?</legend>
          {(
            [
              ["na_aprovacao", "Quando a Meta aprovar o novo", "O anúncio atual segue no ar enquanto o novo está em análise, sem dias parados. Por algumas horas os dois dividem a verba."],
              ["agora", "Agora, assim que o novo for criado", "Bom quando o atual foi reprovado, tem erro ou não deve mais aparecer. Até a Meta aprovar o novo, nenhuma das duas versões aparece."],
            ] as const
          ).map(([valor, rotulo, ajuda]) => (
            <label
              key={valor}
              className={`flex cursor-pointer gap-3 rounded-md border p-3 transition-colors ${troca === valor ? "border-accent bg-accent-soft" : "border-line hover:border-line-strong"}`}
            >
              <input type="radio" name="troca" value={valor} checked={troca === valor} onChange={() => setTroca(valor)} className="mt-0.5 accent-[var(--color-accent)]" />
              <span className="flex flex-col gap-0.5">
                <span className="font-[550] text-ink">{rotulo}</span>
                <span className="text-ink-2">{ajuda}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <div className="rounded-md bg-surface-2 p-4 text-sm text-ink">
          <span className="font-[550]">O que vai acontecer</span>
          <ol className="mt-1.5 flex list-decimal flex-col gap-1 pl-5">
            <li>A Meta não deixa mudar um anúncio publicado: o sistema cria um anúncio novo, com a mesma mídia e estes textos, em cada público da campanha.</li>
            <li>O novo passa pela análise da Meta (costuma levar de minutos a algumas horas).</li>
            {troca === "agora" ? (
              <li>“{criativo.nomeAtual}” é pausado assim que o novo for criado. O histórico dele continua no Desempenho.</li>
            ) : (
              <li>Quando o novo for aprovado e começar a aparecer, “{criativo.nomeAtual}” é pausado (o sistema confere a cada 10 minutos). Se a Meta não aprovar em 3 dias, o atual continua no ar.</li>
            )}
          </ol>
        </div>
        {estado?.erro && <Aviso tom="erro">{estado.erro}</Aviso>}
        <div className="flex flex-wrap gap-2">
          <Botao type="submit" variante="peso" disabled={enviando}>
            {!enviando && <IconeEnviar tamanho={16} />}
            {enviando ? "Enviando à Meta…" : "Publicar edição"}
          </Botao>
          <Botao type="button" variante="fantasma" onClick={fechar}>
            Cancelar
          </Botao>
        </div>
      </div>
    </form>
  );
}

/** Adicionar anúncios numa campanha no ar: envia os arquivos aqui; textos e publicação ficam em “Anúncios novos”. */
export function AdicionarAnuncio({ orgId, campanhaId }: { orgId: string; campanhaId: string }) {
  const [aberto, setAberto] = useState(false);
  return (
    <>
      <Botao type="button" variante="peso" onClick={() => setAberto(true)}>
        <IconeMais tamanho={16} />
        Adicionar anúncio
      </Botao>
      <Modal aberto={aberto} aoFechar={() => setAberto(false)} titulo="Adicionar anúncios">
        <div className="flex flex-col gap-4 text-sm">
          <p className="text-ink-2">
            Cada arquivo vira um anúncio novo, que entra em todos os públicos no ar da campanha. Depois de enviar, você escreve o texto de cada um e publica, em “Anúncios novos”, logo abaixo da lista.
          </p>
          <EnviarArquivos
            orgId={orgId}
            campanhaId={campanhaId}
            aoTerminar={(enviados) => {
              if (!enviados) return;
              setAberto(false);
              window.setTimeout(() => document.getElementById("novos")?.scrollIntoView({ behavior: "smooth", block: "start" }), 400);
            }}
          />
        </div>
      </Modal>
    </>
  );
}
