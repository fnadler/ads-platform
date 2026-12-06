"use client";

import { useActionState, useId, useRef, useState, type ReactNode } from "react";
import { IconeCalendario, IconeChevron, IconeLapis, IconeLixeira, IconePausa, IconePlay, IconeReticencias, IconeTransferir } from "@/components/Icones";
import type { Resultado } from "@/components/Formulario";
import { Modal } from "@/components/Modal";
import { Aviso, Botao, Campo } from "@/components/ui";
import { planoTransferencia, restantePorDia, type Orcamento, type TipoVerba } from "@/lib/campanhas/gestao";
import { pausarCampanha, reativarCampanha } from "@/lib/campanhas/acoes";
import { excluir, mudarFim, mudarSituacao, mudarVerba, renomear, transferirVerba, trocarEvento, trocarPublico } from "@/lib/campanhas/gestaoAcoes";
import type { OpcaoPublico } from "@/lib/campanhas/opcoesPublico";
import { EVENTOS } from "@/lib/publicacao/modelo";
import { moeda as formatarMoeda } from "@/lib/formato";

// Ações de Gerenciar › Conjuntos e anúncios. Cada botão abre uma confirmação que diz o que vai acontecer na
// Meta antes de mexer em qualquer coisa; o servidor confere tudo de novo (posse, teto, gasto) antes de escrever.

export interface ContextoGestao {
  orgId: string;
  campanha: string;
  moeda: string;
  fuso: string;
  teto: number;
  /** Para voltar à lista depois de excluir uma campanha que nunca gastou. */
  slug: string;
}

type Objeto = "campanha" | "conjunto" | "anuncio";

export type Pedido =
  | { tipo: "campanha"; acao: "pausar" | "reativar"; nome: string }
  | { tipo: "situacao"; objeto: "conjunto" | "anuncio"; alvo: string; nome: string; acao: "pausar" | "reativar"; outrosNoAr: number }
  | { tipo: "verba"; objeto: "campanha" | "conjunto"; alvo: string; nome: string; verba: { tipo: TipoVerba; valor: number; gasto: number; fim: string | null } }
  | { tipo: "fim"; objeto: "campanha" | "conjunto"; alvo: string; nome: string; atual: string; conjuntos: number; total: { valor: number; gasto: number } | null }
  | { tipo: "nome"; objeto: Objeto; alvo: string; nome: string }
  | { tipo: "transferir"; origens: Orcamento[]; destinos: Orcamento[] }
  | { tipo: "excluir"; objeto: Objeto; alvo: string; nome: string; semGasto: boolean }
  | { tipo: "evento"; alvo: string; nome: string; atual: string | null; anuncios: number; ligado: boolean; orcamentoTotal: boolean }
  | { tipo: "publico"; alvo: string; nome: string; opcoes: OpcaoPublico[]; atual: string; excluidos: string[] };


const TITULO: Record<Pedido["tipo"], string> = {
  campanha: "Pausar ou reativar a campanha",
  situacao: "Pausar ou reativar",
  verba: "Mudar a verba",
  fim: "Mudar a data de fim",
  nome: "Trocar o nome",
  transferir: "Passar verba para outra campanha",
  excluir: "Excluir",
  evento: "Trocar o evento de otimização",
  publico: "Trocar o público",
};

const NOME_OBJETO: Record<Objeto, string> = { campanha: "campanha", conjunto: "conjunto", anuncio: "anúncio" };

const tituloDe = (p: Pedido) =>
  p.tipo === "campanha"
    ? `${p.acao === "pausar" ? "Pausar" : "Reativar"} a campanha`
    : p.tipo === "situacao"
    ? `${p.acao === "pausar" ? "Pausar" : "Reativar"} ${NOME_OBJETO[p.objeto]}`
    : p.tipo === "excluir"
      ? `Excluir ${NOME_OBJETO[p.objeto]}`
      : TITULO[p.tipo];

/** Um ícone por tipo de ação, igual em todos os botões e menus: pausar, reativar, mudar, data, passar verba, excluir. */
export function iconeDe(p: Pedido, tamanho = 16): ReactNode {
  if (p.tipo === "campanha" || p.tipo === "situacao") return p.acao === "pausar" ? <IconePausa tamanho={tamanho} /> : <IconePlay tamanho={tamanho - 4} />;
  if (p.tipo === "fim") return <IconeCalendario tamanho={tamanho} />;
  if (p.tipo === "transferir") return <IconeTransferir tamanho={tamanho} />;
  if (p.tipo === "excluir") return <IconeLixeira tamanho={tamanho} />;
  return <IconeLapis tamanho={tamanho} />;
}

/** A janela de uma ação: diz o que vai acontecer na Meta e só então envia. */
export function JanelaGestao({ pedido, ctx, vez, aoFechar }: { pedido: Pedido | null; ctx: ContextoGestao; vez: number; aoFechar: () => void }) {
  return (
    <Modal aberto={!!pedido} aoFechar={aoFechar} titulo={pedido ? tituloDe(pedido) : ""}>
      {pedido?.tipo === "campanha" && <FormCampanha key={vez} p={pedido} ctx={ctx} fechar={aoFechar} />}
      {pedido?.tipo === "situacao" && <FormSituacao key={vez} p={pedido} ctx={ctx} fechar={aoFechar} />}
      {pedido?.tipo === "verba" && <FormVerba key={vez} p={pedido} ctx={ctx} fechar={aoFechar} />}
      {pedido?.tipo === "fim" && <FormFim key={vez} p={pedido} ctx={ctx} fechar={aoFechar} />}
      {pedido?.tipo === "nome" && <FormNome key={vez} p={pedido} ctx={ctx} fechar={aoFechar} />}
      {pedido?.tipo === "transferir" && <FormTransferir key={vez} p={pedido} ctx={ctx} fechar={aoFechar} />}
      {pedido?.tipo === "excluir" && <FormExcluir key={vez} p={pedido} ctx={ctx} fechar={aoFechar} />}
      {pedido?.tipo === "evento" && <FormEvento key={vez} p={pedido} ctx={ctx} fechar={aoFechar} />}
      {pedido?.tipo === "publico" && <FormPublico key={vez} p={pedido} ctx={ctx} fechar={aoFechar} />}
    </Modal>
  );
}

export function BotaoGestao({
  pedido,
  ctx,
  rotulo,
  variante = "secundario",
  icone,
  className = "px-3",
}: {
  pedido: Pedido;
  ctx: ContextoGestao;
  rotulo: string;
  variante?: "peso" | "secundario" | "fantasma" | "perigo";
  icone?: ReactNode;
  className?: string;
}) {
  const [aberto, setAberto] = useState(false);
  const [vez, setVez] = useState(0);
  return (
    <>
      <Botao
        type="button"
        variante={variante}
        className={className}
        onClick={() => {
          setVez((v) => v + 1);
          setAberto(true);
        }}
      >
        {icone === undefined ? iconeDe(pedido) : icone}
        {rotulo}
      </Botao>
      <JanelaGestao pedido={aberto ? pedido : null} ctx={ctx} vez={vez} aoFechar={() => setAberto(false)} />
    </>
  );
}

export interface ItemMenu {
  rotulo: string;
  pedido: Pedido;
  /** Ação destrutiva: vai para o fim, em vermelho, separada das outras. */
  perigo?: boolean;
}

/**
 * “Mais ações”: um botão que abre um menu suspenso (popover nativo, fecha com Esc, clique fora ou rolagem). Escolher
 * um item fecha o menu e abre a janela da ação, fora do menu.
 */
export function MenuAcoes({ ctx, itens, rotulo = "Mais ações" }: { ctx: ContextoGestao; itens: ItemMenu[]; rotulo?: string }) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const [pedido, setPedido] = useState<Pedido | null>(null);
  const [vez, setVez] = useState(0);
  if (!itens.length) return null;
  const comuns = itens.filter((i) => !i.perigo);
  const perigosos = itens.filter((i) => i.perigo);

  function posicionar() {
    const m = menu.current;
    const b = botao.current;
    if (!m || !b) return;
    const r = b.getBoundingClientRect();
    const largura = m.offsetWidth;
    const altura = m.offsetHeight;
    const esquerda = Math.min(Math.max(8, r.right - largura), window.innerWidth - largura - 8);
    const abaixo = r.bottom + 6;
    const topo = abaixo + altura > window.innerHeight - 8 ? Math.max(8, r.top - altura - 6) : abaixo;
    m.style.left = `${esquerda}px`;
    m.style.top = `${topo}px`;
  }
  function abrir() {
    const m = menu.current;
    if (!m) return;
    m.showPopover();
    posicionar();
    m.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
  }
  function escolher(p: Pedido) {
    menu.current?.hidePopover();
    setVez((v) => v + 1);
    setPedido(p);
  }
  function teclas(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const lista = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? []);
    const atual = lista.indexOf(document.activeElement as HTMLButtonElement);
    lista[(atual + (e.key === "ArrowDown" ? 1 : -1) + lista.length) % lista.length]?.focus();
  }
  const item = (i: ItemMenu) => (
    <button
      key={i.rotulo}
      type="button"
      role="menuitem"
      onClick={() => escolher(i.pedido)}
      className={`flex min-h-11 w-full items-center gap-2.5 rounded-md px-3 text-left text-sm font-medium outline-none hover:bg-surface-2 focus-visible:bg-surface-2 ${i.perigo ? "text-err" : "text-ink"}`}
    >
      <span className={i.perigo ? "text-err" : "text-ink-3"}>{iconeDe(i.pedido)}</span>
      {i.rotulo}
    </button>
  );
  return (
    <>
      <button
        ref={botao}
        type="button"
        onClick={abrir}
        aria-haspopup="menu"
        aria-controls={id}
        className="inline-flex min-h-11 items-center gap-1.5 rounded-md px-3 text-sm font-[550] text-ink-2 hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
      >
        <IconeReticencias tamanho={16} />
        {rotulo}
        <IconeChevron tamanho={14} className="text-ink-3" />
      </button>
      <div
        ref={menu}
        id={id}
        popover="auto"
        role="menu"
        aria-label={rotulo}
        onKeyDown={teclas}
        onToggle={(e) => {
          if ((e as unknown as ToggleEvent).newState !== "open") return;
          const fechar = () => {
            if (menu.current?.matches(":popover-open")) menu.current.hidePopover();
          };
          window.addEventListener("scroll", fechar, { once: true, capture: true });
          window.addEventListener("resize", fechar, { once: true });
        }}
        className="fixed inset-auto m-0 w-64 rounded-lg border border-line bg-surface p-1.5 text-ink shadow-pop"
      >
        {comuns.map(item)}
        {perigosos.length > 0 && comuns.length > 0 && <div className="my-1.5 h-px bg-line" />}
        {perigosos.map(item)}
      </div>
      <JanelaGestao pedido={pedido} ctx={ctx} vez={vez} aoFechar={() => setPedido(null)} />
    </>
  );
}

// ───────────────────────────── Peças comuns ─────────────────────────────

function Escondidos({ ctx, objeto, alvo }: { ctx: ContextoGestao; objeto?: Objeto; alvo?: string }) {
  return (
    <>
      <input type="hidden" name="organizacao_id" value={ctx.orgId} />
      <input type="hidden" name="campanha" value={ctx.campanha} />
      {objeto && <input type="hidden" name="objeto" value={objeto} />}
      {alvo && <input type="hidden" name="alvo" value={alvo} />}
    </>
  );
}

function Passos({ itens }: { itens: ReactNode[] }) {
  return (
    <div className="flex flex-col gap-2 rounded-md bg-surface-2 p-4">
      <span className="sobrancelha">O que vai acontecer</span>
      <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm text-ink">
        {itens.map((t, i) => (
          <li key={i}>{t}</li>
        ))}
      </ol>
    </div>
  );
}

function Rodape({ estado, enviando, rotulo, variante = "peso", desabilitado, fechar }: { estado: Resultado; enviando: boolean; rotulo: string; variante?: "peso" | "perigo"; desabilitado?: boolean; fechar: () => void }) {
  return (
    <>
      {estado?.erro && <Aviso tom="erro">{estado.erro}</Aviso>}
      <div className="flex flex-wrap gap-2">
        <Botao type="submit" variante={variante} disabled={enviando || desabilitado}>
          {enviando ? "Enviando à Meta…" : rotulo}
        </Botao>
        <Botao type="button" variante="fantasma" onClick={fechar}>
          Cancelar
        </Botao>
      </div>
    </>
  );
}

function Feito({ estado, fechar }: { estado: Resultado; fechar: () => void }) {
  return (
    <div className="flex flex-col gap-3">
      <Aviso tom="ok">{estado?.mensagem}</Aviso>
      <p className="text-xs text-ink-3">A plataforma relê a Meta em cerca de 2 minutos para confirmar a situação de cada item.</p>
      <div>
        <Botao type="button" variante="secundario" onClick={fechar}>
          Fechar
        </Botao>
      </div>
    </div>
  );
}

const lerValor = (s: string) => {
  const limpo = s.trim().replace(/[^\d.,]/g, "");
  return Number(limpo.includes(",") ? limpo.replace(/\./g, "").replace(",", ".") : limpo) || 0;
};

function CampoValor({ rotulo, name, valor, aoMudar }: { rotulo: string; name: string; valor: string; aoMudar: (v: string) => void }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <span className="font-[550] text-ink">{rotulo}</span>
      <div className="flex items-center gap-2">
        <span className="text-ink-2">R$</span>
        <input
          name={name}
          inputMode="decimal"
          value={valor}
          onChange={(e) => aoMudar(e.target.value)}
          className="min-h-11 w-36 rounded-md border border-line-strong bg-surface px-3 text-base tabular-nums text-ink outline-none focus:border-accent"
        />
      </div>
    </label>
  );
}

// ───────────────────────────── Pausar / reativar ─────────────────────────────

function FormCampanha({ p, ctx, fechar }: { p: Extract<Pedido, { tipo: "campanha" }>; ctx: ContextoGestao; fechar: () => void }) {
  const pausar = p.acao === "pausar";
  const [estado, enviar, enviando] = useActionState(pausar ? pausarCampanha : reativarCampanha, null);
  const [confirmacao, setConfirmacao] = useState("");
  if (estado?.mensagem) return <Feito estado={estado} fechar={fechar} />;
  const itens: ReactNode[] = pausar
    ? [
        <>“{p.nome}” para de gastar em alguns minutos.</>,
        "Conjuntos e anúncios ficam como estão: ao reativar, volta exatamente o que estava no ar.",
        "Pausar e reativar faz a Meta recomeçar o aprendizado, e os primeiros dias depois da volta costumam custar mais. Se o motivo é verba, reduzir a verba costuma ser melhor.",
      ]
    : [<>“{p.nome}” volta a veicular em alguns minutos, com os conjuntos e anúncios que estavam no ar antes da pausa.</>, "A verba volta a ser gasta a partir de agora."];
  return (
    <form action={enviar} className="flex flex-col gap-5">
      <Escondidos ctx={ctx} />
      <Passos itens={itens} />
      {!pausar && <Campo rotulo="Digite ATIVAR para confirmar" name="confirmacao" autoComplete="off" value={confirmacao} onChange={(e) => setConfirmacao(e.target.value)} />}
      <Rodape
        estado={estado}
        enviando={enviando}
        rotulo={pausar ? "Pausar campanha" : "Reativar campanha"}
        variante={pausar ? "perigo" : "peso"}
        desabilitado={!pausar && confirmacao.trim() !== "ATIVAR"}
        fechar={fechar}
      />
    </form>
  );
}

function FormSituacao({ p, ctx, fechar }: { p: Extract<Pedido, { tipo: "situacao" }>; ctx: ContextoGestao; fechar: () => void }) {
  const [estado, enviar, enviando] = useActionState(mudarSituacao, null);
  if (estado?.mensagem) return <Feito estado={estado} fechar={fechar} />;
  const pausar = p.acao === "pausar";
  const itens: ReactNode[] =
    p.objeto === "conjunto"
      ? pausar
        ? [
            <>“{p.nome}” para de veicular em alguns minutos, com todos os anúncios dele.</>,
            p.outrosNoAr ? `Os outros conjuntos da campanha continuam no ar.` : "É o único conjunto no ar: a campanha para de gastar até você reativar.",
            "Pausar e reativar faz a Meta recomeçar o aprendizado do conjunto. Se o motivo é verba, reduzir a verba costuma ser melhor.",
          ]
        : [<>“{p.nome}” volta a veicular os anúncios ativos dele em alguns minutos.</>, "Os primeiros dias depois da volta costumam custar mais, enquanto a Meta reaprende."]
      : pausar
        ? [
            <>“{p.nome}” para de aparecer em alguns minutos.</>,
            p.outrosNoAr
              ? `${p.outrosNoAr === 1 ? "O outro anúncio do conjunto continua" : `Os outros ${p.outrosNoAr} anúncios do conjunto continuam`} no ar e ficam com a verba dele.`
              : "É o único anúncio no ar deste conjunto: o conjunto para de gastar até você reativar.",
          ]
        : [<>“{p.nome}” volta a disputar a verba com os outros anúncios do conjunto. A Meta pode analisá-lo de novo antes.</>];
  return (
    <form action={enviar} className="flex flex-col gap-5">
      <Escondidos ctx={ctx} objeto={p.objeto} alvo={p.alvo} />
      <input type="hidden" name="acao" value={p.acao} />
      <Passos itens={itens} />
      <Rodape estado={estado} enviando={enviando} rotulo={pausar ? "Pausar" : "Reativar"} variante={pausar ? "perigo" : "peso"} fechar={fechar} />
    </form>
  );
}

// ───────────────────────────── Verba ─────────────────────────────

function FormVerba({ p, ctx, fechar }: { p: Extract<Pedido, { tipo: "verba" }>; ctx: ContextoGestao; fechar: () => void }) {
  const [estado, enviar, enviando] = useActionState(mudarVerba, null);
  const [valor, setValor] = useState(String(p.verba.valor).replace(".", ","));
  const [agora] = useState(() => new Date());
  if (estado?.mensagem) return <Feito estado={estado} fechar={fechar} />;
  const f = (v: number) => formatarMoeda(v, ctx.moeda);
  const novo = lerValor(valor);
  const variacao = p.verba.valor ? novo / p.verba.valor - 1 : 0;
  const total = p.verba.tipo === "total";
  const fim = p.verba.fim ? new Date(p.verba.fim) : null;
  return (
    <form action={enviar} className="flex flex-col gap-5">
      <Escondidos ctx={ctx} objeto={p.objeto} alvo={p.alvo} />
      <dl className="grid grid-cols-2 gap-3 rounded-md bg-surface-2 p-4 text-sm">
        <div>
          <dt className="text-xs text-ink-3">{total ? "Orçamento total" : "Verba por dia"}</dt>
          <dd className="font-[600] tabular-nums text-ink">{f(p.verba.valor)}</dd>
        </div>
        <div>
          <dt className="text-xs text-ink-3">Já gasto</dt>
          <dd className="font-[600] tabular-nums text-ink">{f(p.verba.gasto)}</dd>
        </div>
        {total && fim && (
          <div className="col-span-2">
            <dt className="text-xs text-ink-3">Termina em</dt>
            <dd className="text-ink">{fim.toLocaleString("pt-BR", { timeZone: ctx.fuso, dateStyle: "short", timeStyle: "short" })}</dd>
          </div>
        )}
        {ctx.teto > 0 && (
          <div className="col-span-2">
            <dt className="text-xs text-ink-3">Teto da organização</dt>
            <dd className="tabular-nums text-ink">{f(ctx.teto)} por dia</dd>
          </div>
        )}
      </dl>
      <CampoValor rotulo={total ? "Novo orçamento total" : "Nova verba por dia"} name="verba" valor={valor} aoMudar={setValor} />
      {total && fim && novo > p.verba.gasto && fim > agora && (
        <p className="text-sm text-ink-2">
          Daqui até o fim, a Meta passa a ter cerca de <strong className="text-ink">{f(restantePorDia(novo, p.verba.gasto, fim, agora))} por dia</strong> para gastar.
        </p>
      )}
      {Math.abs(variacao) > 0.2 && <Aviso tom="alerta">Uma mudança de mais de 20% na verba pode fazer a Meta recomeçar o aprendizado por alguns dias. Se puder, mude aos poucos.</Aviso>}
      <Passos itens={[<>A verba de “{p.nome}” passa de {f(p.verba.valor)} para {f(novo)}{total ? " no total" : " por dia"}, na hora.</>, "Os conjuntos e anúncios continuam como estão."]} />
      <Rodape estado={estado} enviando={enviando} rotulo="Salvar nova verba" desabilitado={!(novo > 0) || novo === p.verba.valor} fechar={fechar} />
    </form>
  );
}

// ───────────────────────────── Data de fim ─────────────────────────────

function FormFim({ p, ctx, fechar }: { p: Extract<Pedido, { tipo: "fim" }>; ctx: ContextoGestao; fechar: () => void }) {
  const [estado, enviar, enviando] = useActionState(mudarFim, null);
  const [fim, setFim] = useState(p.atual);
  const [agora] = useState(() => new Date());
  if (estado?.mensagem) return <Feito estado={estado} fechar={fechar} />;
  // Prévia no relógio do navegador (a organização e quem usa costumam estar no mesmo fuso); o servidor usa o da organização.
  const novo = fim ? new Date(fim) : null;
  const porDia = p.total && novo && novo > agora ? restantePorDia(p.total.valor, p.total.gasto, novo, agora) : null;
  return (
    <form action={enviar} className="flex flex-col gap-5">
      <Escondidos ctx={ctx} objeto={p.objeto} alvo={p.alvo} />
      <Campo rotulo="Termina em" name="fim" type="datetime-local" value={fim} onChange={(e) => setFim(e.target.value)} required ajuda={`Horário de ${ctx.fuso}.`} />
      {porDia !== null && p.total && (
        <p className="text-sm text-ink-2">
          O que falta gastar ({formatarMoeda(Math.max(p.total.valor - p.total.gasto, 0), ctx.moeda)}) passa a se espalhar até a nova data: cerca de{" "}
          <strong className="text-ink">{formatarMoeda(porDia, ctx.moeda)} por dia</strong>.
        </p>
      )}
      <Passos
        itens={[
          p.objeto === "campanha"
            ? `${p.conjuntos === 1 ? "O conjunto da campanha passa" : `Os ${p.conjuntos} conjuntos da campanha passam`} a terminar na nova data.`
            : <>“{p.nome}” passa a terminar na nova data.</>,
          p.total ? "O orçamento total não muda: muda só até quando ele é gasto." : "A verba por dia não muda: a campanha roda até a nova data.",
        ]}
      />
      <Rodape estado={estado} enviando={enviando} rotulo="Salvar data de fim" desabilitado={!fim || fim === p.atual} fechar={fechar} />
    </form>
  );
}

// ───────────────────────────── Nome ─────────────────────────────

function FormNome({ p, ctx, fechar }: { p: Extract<Pedido, { tipo: "nome" }>; ctx: ContextoGestao; fechar: () => void }) {
  const [estado, enviar, enviando] = useActionState(renomear, null);
  const [nome, setNome] = useState(p.nome);
  if (estado?.mensagem) return <Feito estado={estado} fechar={fechar} />;
  return (
    <form action={enviar} className="flex flex-col gap-5">
      <Escondidos ctx={ctx} objeto={p.objeto} alvo={p.alvo} />
      <Campo rotulo="Novo nome" name="nome" value={nome} onChange={(e) => setNome(e.target.value)} required maxLength={200} />
      {p.objeto === "anuncio" && <p className="text-sm text-ink-2">O nome do anúncio é o que aparece no Desempenho: use o gancho dele (ex.: “V1 | Reel gaveta”). Quem vê o anúncio não vê o nome.</p>}
      <Rodape estado={estado} enviando={enviando} rotulo="Salvar nome" desabilitado={nome.trim().length < 2 || nome.trim() === p.nome} fechar={fechar} />
    </form>
  );
}

// ───────────────────────────── Passar verba ─────────────────────────────

const chave = (o: Orcamento) => `${o.objeto}:${o.id}`;

function FormTransferir({ p, ctx, fechar }: { p: Extract<Pedido, { tipo: "transferir" }>; ctx: ContextoGestao; fechar: () => void }) {
  const [estado, enviar, enviando] = useActionState(transferirVerba, null);
  const [origemChave, setOrigem] = useState(p.origens[0] ? chave(p.origens[0]) : "");
  const origem = p.origens.find((o) => chave(o) === origemChave) ?? null;
  const destinos = p.destinos.filter((d) => d.tipo === origem?.tipo);
  const [destinoChave, setDestino] = useState("");
  const destino = destinos.find((d) => chave(d) === destinoChave) ?? null;
  const [valor, setValor] = useState("");
  const [agora] = useState(() => new Date());
  if (estado?.mensagem) return <Feito estado={estado} fechar={fechar} />;
  const f = (v: number) => formatarMoeda(v, ctx.moeda);
  const v = lerValor(valor);
  const plano = origem && destino && v > 0 ? planoTransferencia(origem, destino, v, ctx.teto, ctx.moeda, agora) : null;
  const sufixo = origem?.tipo === "diario" ? " por dia" : " no total";
  const classeSelecao = "min-h-11 w-full rounded-md border border-line-strong bg-surface px-3 text-sm text-ink outline-none focus:border-accent";
  return (
    <form action={enviar} className="flex flex-col gap-5">
      <Escondidos ctx={ctx} />
      <p className="text-sm text-ink-2">Tira verba desta campanha e põe em outra, sem mudar o gasto total. Os dois orçamentos precisam ser do mesmo tipo (diário com diário, total com total).</p>
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="font-[550] text-ink">Sai de</span>
        <select name="origem" value={origemChave} onChange={(e) => {
            setOrigem(e.target.value);
            setDestino("");
          }} className={classeSelecao}>
          {p.origens.map((o) => (
            <option key={chave(o)} value={chave(o)}>
              {o.nome} ({f(o.valor)}
              {o.tipo === "diario" ? "/dia" : " total"})
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="font-[550] text-ink">Vai para</span>
        {destinos.length ? (
          <select name="destino" value={destinoChave} onChange={(e) => setDestino(e.target.value)} className={classeSelecao} required>
            <option value="">Escolha a campanha</option>
            {destinos.map((d) => (
              <option key={chave(d)} value={chave(d)}>
                {d.nome} ({f(d.valor)}
                {d.tipo === "diario" ? "/dia" : " total"})
              </option>
            ))}
          </select>
        ) : (
          <span className="text-ink-2">Nenhuma outra campanha no ar com orçamento {origem?.tipo === "total" ? "total" : "diário"}.</span>
        )}
      </label>
      {destino && <input type="hidden" name="destino_campanha" value={destino.campaignId} />}
      <CampoValor rotulo={`Quanto passar${origem?.tipo === "diario" ? " (por dia)" : ""}`} name="valor" valor={valor} aoMudar={setValor} />
      {plano && "erro" in plano && <Aviso tom="alerta">{plano.erro}</Aviso>}
      {plano && !("erro" in plano) && origem && destino && (
        <Passos
          itens={[
            <>
              “{origem.nome}” passa de {f(origem.valor)} para {f(plano.origem)}
              {sufixo}.
            </>,
            <>
              “{destino.nome}” passa de {f(destino.valor)} para {f(plano.destino)}
              {sufixo}.
            </>,
            "Se a Meta recusar a verba nova do destino, a origem volta ao que era.",
          ]}
        />
      )}
      <Rodape estado={estado} enviando={enviando} rotulo="Passar verba" desabilitado={!plano || "erro" in plano} fechar={fechar} />
    </form>
  );
}

// ───────────────────────────── Excluir ─────────────────────────────

function FormExcluir({ p, ctx, fechar }: { p: Extract<Pedido, { tipo: "excluir" }>; ctx: ContextoGestao; fechar: () => void }) {
  const [estado, enviar, enviando] = useActionState(excluir, null);
  const [confirmacao, setConfirmacao] = useState("");
  if (estado?.mensagem) return <Feito estado={estado} fechar={fechar} />;
  const itens: ReactNode[] =
    p.objeto === "campanha"
      ? [
          <>“{p.nome}” é excluída na Meta, com todos os conjuntos e anúncios. Não dá para desfazer nem reativar depois.</>,
          p.semGasto
            ? "Como ela nunca gastou, sai também da plataforma: some da lista, com o rascunho, os criativos e as metas."
            : "O que ela gastou e trouxe continua no Desempenho e no Balanço. Na lista, ela aparece como Excluída.",
        ]
      : [
          p.objeto === "conjunto" ? <>“{p.nome}” é excluído na Meta, com os anúncios dele.</> : <>“{p.nome}” é excluído na Meta.</>,
          "Não dá para desfazer nem reativar depois. O histórico continua no Desempenho.",
        ];
  return (
    <form action={enviar} className="flex flex-col gap-5">
      <Escondidos ctx={ctx} objeto={p.objeto} alvo={p.alvo} />
      <input type="hidden" name="slug" value={ctx.slug} />
      <Passos itens={itens} />
      <p className="text-sm text-ink-2">Se a ideia é só parar de gastar, pausar resolve e dá para voltar atrás.</p>
      <Campo rotulo="Digite EXCLUIR para confirmar" name="confirmacao" value={confirmacao} onChange={(e) => setConfirmacao(e.target.value)} autoComplete="off" required />
      <Rodape estado={estado} enviando={enviando} rotulo={`Excluir ${NOME_OBJETO[p.objeto]}`} variante="perigo" desabilitado={confirmacao.trim().toUpperCase() !== "EXCLUIR"} fechar={fechar} />
    </form>
  );
}

// ───────────────────────────── Trocar evento ─────────────────────────────

function FormEvento({ p, ctx, fechar }: { p: Extract<Pedido, { tipo: "evento" }>; ctx: ContextoGestao; fechar: () => void }) {
  const [estado, enviar, enviando] = useActionState(trocarEvento, null);
  const opcoes = Object.entries(EVENTOS).filter(([k]) => k !== p.atual);
  const [evento, setEvento] = useState(opcoes[0]?.[0] ?? "");
  if (estado?.mensagem) return <Feito estado={estado} fechar={fechar} />;
  const nomeAtual = p.atual ? ((EVENTOS as Record<string, string>)[p.atual] ?? p.atual) : "—";
  return (
    <form action={enviar} className="flex flex-col gap-5">
      <Escondidos ctx={ctx} objeto="conjunto" alvo={p.alvo} />
      <p className="text-sm text-ink-2">
        Hoje “{p.nome}” otimiza para <strong className="text-ink">{nomeAtual}</strong>. A Meta não deixa trocar o evento de um conjunto publicado, então a plataforma faz o que o
        Gerenciador faria: um conjunto novo, igual, com o evento certo.
      </p>
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="font-[550] text-ink">Otimizar para</span>
        <select name="evento" value={evento} onChange={(e) => setEvento(e.target.value)} className="min-h-11 w-full rounded-md border border-line-strong bg-surface px-3 text-sm text-ink outline-none focus:border-accent">
          {opcoes.map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <Passos
        itens={[
          <>Cria um conjunto igual (mesmo público, datas e atribuição) otimizando para “{(EVENTOS as Record<string, string>)[evento]}”.</>,
          `Leva ${p.anuncios === 1 ? "o anúncio" : `os ${p.anuncios} anúncios`} do conjunto, com os mesmos criativos.`,
          p.orcamentoTotal ? "O orçamento total vai com o que ainda falta gastar." : "A verba continua a mesma.",
          p.ligado ? "Liga o que estava ligado. A Meta analisa os anúncios de novo e recomeça o aprendizado: os primeiros dias costumam custar mais." : "Tudo fica pausado, como está agora.",
          "Exclui o conjunto antigo. O que ele gastou e trouxe continua no Desempenho.",
        ]}
      />
      <Rodape estado={estado} enviando={enviando} rotulo="Trocar o evento" desabilitado={!evento} fechar={fechar} />
    </form>
  );
}

// ───────────────────────────── Trocar público ─────────────────────────────

function FormPublico({ p, ctx, fechar }: { p: Extract<Pedido, { tipo: "publico" }>; ctx: ContextoGestao; fechar: () => void }) {
  const [estado, enviar, enviando] = useActionState(trocarPublico, null);
  const [publico, setPublico] = useState(p.atual);
  const [excluir, setExcluir] = useState<string[]>(p.excluidos);
  if (estado?.mensagem) return <Feito estado={estado} fechar={fechar} />;
  const linha = "flex min-h-11 cursor-pointer items-center gap-3 rounded-md border px-3 py-2";
  return (
    <form action={enviar} className="flex flex-col gap-5">
      <Escondidos ctx={ctx} objeto="conjunto" alvo={p.alvo} />
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-[550] text-ink">Público de “{p.nome}”</legend>
        {[{ id: "rapido", nome: "Público rápido (país e idade da campanha)", tipo: "", impedimento: null, excluivel: false }, ...p.opcoes].map((o) => (
          <label key={o.id} className={`${linha} ${publico === o.id ? "border-accent bg-accent-soft" : "border-line hover:bg-surface-2"} ${o.impedimento ? "opacity-60" : ""}`}>
            <input type="radio" name="publico" value={o.id} checked={publico === o.id} disabled={!!o.impedimento} onChange={() => setPublico(o.id)} className="size-4 accent-[var(--color-accent)]" />
            <span className="flex flex-col">
              <span className="text-sm text-ink">{o.nome}</span>
              {o.impedimento && <span className="text-xs text-ink-3">{o.impedimento}</span>}
            </span>
          </label>
        ))}
      </fieldset>
      {p.opcoes.some((o) => o.excluivel) && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-[550] text-ink">Excluir</legend>
          <div className="flex flex-wrap gap-2">
            {p.opcoes
              .filter((o) => o.excluivel)
              .map((o) => (
                <label key={o.id} className="flex min-h-10 cursor-pointer items-center gap-2 rounded-full border border-line px-3 text-sm has-[:checked]:border-err-line has-[:checked]:bg-err-soft">
                  <input
                    type="checkbox"
                    name="excluir"
                    value={o.id}
                    checked={excluir.includes(o.id)}
                    disabled={o.id === publico}
                    onChange={(e) => setExcluir((xs) => (e.target.checked ? [...xs, o.id] : xs.filter((x) => x !== o.id)))}
                    className="size-4"
                  />
                  {o.nome}
                </label>
              ))}
          </div>
        </fieldset>
      )}
      <Aviso tom="alerta">Trocar o público faz a Meta recomeçar o aprendizado do conjunto: os primeiros dias costumam custar mais.</Aviso>
      <Rodape estado={estado} enviando={enviando} rotulo="Trocar o público" fechar={fechar} />
    </form>
  );
}
