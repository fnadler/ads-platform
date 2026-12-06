import { describe, expect, it } from "vitest";
import {
  checarFim,
  checarVerba,
  erroAoExcluir,
  orcamentosDaCampanha,
  paraCampoLocal,
  planoTransferencia,
  resumirPublico,
  semGasto,
  statusAnuncioDepois,
  textoPublico,
  type EstruturaCampanha,
  type EstruturaConjunto,
  type Orcamento,
} from "./gestao";

const agora = new Date("2026-12-10T12:00:00Z");
const dias = (n: number) => new Date(agora.getTime() + n * 86_400_000);

const campanha = (extra: Partial<EstruturaCampanha> = {}): EstruturaCampanha => ({
  campaign_id: "1",
  account_id: "act_1",
  nome: "GN | Vendedores | Dez",
  status: "ACTIVE",
  effective_status: "ACTIVE",
  orcamento_diario: null,
  orcamento_total: null,
  inicio: null,
  fim: null,
  lido_em: agora.toISOString(),
  ...extra,
});
const conjunto = (id: string, extra: Partial<EstruturaConjunto> = {}): EstruturaConjunto => ({
  adset_id: id,
  campaign_id: "1",
  nome: `Conjunto ${id}`,
  status: "ACTIVE",
  effective_status: "ACTIVE",
  orcamento_diario: null,
  orcamento_total: null,
  inicio: null,
  fim: null,
  otimizacao: "OFFSITE_CONVERSIONS",
  evento: "COMPLETE_REGISTRATION",
  publico: {},
  ...extra,
});

describe("orcamentosDaCampanha", () => {
  it("orçamento de campanha: um só lugar, com o fim do conjunto que termina por último", () => {
    const o = orcamentosDaCampanha(campanha({ orcamento_total: 380 }), [conjunto("a", { fim: "2026-12-20T23:59:00Z" }), conjunto("b", { fim: "2026-12-18T23:59:00Z" })], 120, new Map());
    expect(o).toEqual([expect.objectContaining({ objeto: "campanha", tipo: "total", valor: 380, gasto: 120, fim: "2026-12-20T23:59:00Z" })]);
  });
  it("orçamento nos conjuntos: um por conjunto vivo, sem os excluídos", () => {
    const o = orcamentosDaCampanha(
      campanha(),
      [conjunto("a", { orcamento_diario: 30 }), conjunto("b", { orcamento_diario: 20, effective_status: "DELETED" }), conjunto("c")],
      0,
      new Map([["a", 45]]),
    );
    expect(o).toHaveLength(1);
    expect(o[0]).toMatchObject({ objeto: "conjunto", id: "a", tipo: "diario", valor: 30, gasto: 45, nome: "GN | Vendedores | Dez › Conjunto a" });
  });
});

describe("checarVerba", () => {
  const base = { gasto: 100, fim: dias(10), teto: 100, moeda: "BRL", agora };
  it("total precisa cobrir o gasto com folga", () => {
    expect(checarVerba({ ...base, tipo: "total", novo: 105 })).toMatch(/já foi gasto/);
    expect(checarVerba({ ...base, tipo: "total", novo: 400 })).toBeNull();
  });
  it("total respeita o teto pelo que falta gastar por dia", () => {
    expect(checarVerba({ ...base, tipo: "total", novo: 100 + 101 * 10 })).toMatch(/teto/);
  });
  it("diário respeita o teto", () => {
    expect(checarVerba({ ...base, tipo: "diario", novo: 120 })).toMatch(/teto/);
    expect(checarVerba({ ...base, tipo: "diario", novo: 80 })).toBeNull();
    expect(checarVerba({ ...base, tipo: "diario", novo: 0 })).toMatch(/Informe/);
  });
});

describe("checarFim", () => {
  const base = { agora, inicio: dias(-3), fimCampanha: null, total: null, gasto: 0, teto: 100, moeda: "BRL", fuso: "America/Sao_Paulo" };
  it("precisa ser no futuro e depois do início", () => {
    expect(checarFim({ ...base, novoFim: new Date(agora.getTime() + 10 * 60_000) })).toMatch(/1 hora/);
    expect(checarFim({ ...base, inicio: dias(5), novoFim: dias(4) })).toMatch(/depois do início/);
    expect(checarFim({ ...base, novoFim: dias(4) })).toBeNull();
  });
  it("não passa do fim da campanha", () => {
    expect(checarFim({ ...base, fimCampanha: dias(3), novoFim: dias(4) })).toMatch(/campanha está programada/);
  });
  it("encurtar um orçamento total não pode estourar o teto por dia", () => {
    expect(checarFim({ ...base, total: 380, gasto: 80, novoFim: dias(2) })).toMatch(/teto/);
    expect(checarFim({ ...base, total: 380, gasto: 80, novoFim: dias(5) })).toBeNull();
  });
});

describe("planoTransferencia", () => {
  const orc = (extra: Partial<Orcamento>): Orcamento => ({ objeto: "campanha", id: "1", campaignId: "1", nome: "A", tipo: "total", valor: 380, gasto: 100, fim: dias(10).toISOString(), ...extra });
  it("passa verba entre campanhas do mesmo tipo", () => {
    expect(planoTransferencia(orc({}), orc({ id: "2", campaignId: "2", valor: 320, gasto: 90 }), 80, 100, "BRL", agora)).toEqual({ origem: 300, destino: 400 });
  });
  it("recusa tipos diferentes, a mesma campanha e origem sem cobrir o gasto", () => {
    expect(planoTransferencia(orc({}), orc({ id: "2", campaignId: "2", tipo: "diario", valor: 30 }), 10, 100, "BRL", agora)).toMatchObject({ erro: expect.stringMatching(/mesmo tipo/) });
    expect(planoTransferencia(orc({}), orc({ objeto: "conjunto", id: "9" }), 10, 100, "BRL", agora)).toMatchObject({ erro: expect.stringMatching(/diferente/) });
    expect(planoTransferencia(orc({ gasto: 300 }), orc({ id: "2", campaignId: "2", valor: 320 }), 80, 100, "BRL", agora)).toMatchObject({ erro: expect.stringMatching(/^Na origem/) });
  });
  it("o destino respeita o teto", () => {
    const d = (v: number) => orc({ id: "2", campaignId: "2", tipo: "diario", valor: v, gasto: 0 });
    expect(planoTransferencia(orc({ tipo: "diario", valor: 60 }), d(90), 20, 100, "BRL", agora)).toMatchObject({ erro: expect.stringMatching(/^No destino/) });
    expect(planoTransferencia(orc({ tipo: "diario", valor: 60 }), d(40), 20, 100, "BRL", agora)).toEqual({ origem: 40, destino: 60 });
  });
});

describe("statusAnuncioDepois", () => {
  it("pausar o conjunto segura o que estava vivo; reativar solta", () => {
    expect(statusAnuncioDepois("conjunto", "pausar", "ACTIVE")).toBe("ADSET_PAUSED");
    expect(statusAnuncioDepois("conjunto", "pausar", "PAUSED")).toBe("PAUSED");
    expect(statusAnuncioDepois("conjunto", "reativar", "ADSET_PAUSED")).toBe("ACTIVE");
    expect(statusAnuncioDepois("conjunto", "reativar", "PAUSED")).toBe("PAUSED");
  });
  it("anúncio excluído fica como está", () => {
    expect(statusAnuncioDepois("anuncio", "pausar", "DELETED")).toBe("DELETED");
    expect(statusAnuncioDepois("anuncio", "reativar", "PAUSED")).toBe("ACTIVE");
  });
});

describe("datas e público", () => {
  it("ISO para o campo local no fuso da organização", () => {
    expect(paraCampoLocal("2026-12-21T02:59:00Z", "America/Sao_Paulo")).toBe("2026-12-20T23:59");
    expect(paraCampoLocal(null, "America/Sao_Paulo")).toBe("");
  });
  it("resume o direcionamento da Meta numa linha", () => {
    const p = resumirPublico({
      geo_locations: { countries: ["BR"] },
      age_min: 18,
      age_max: 65,
      excluded_custom_audiences: [{ id: "1", name: "Clientes do funil" }, { id: "2", name: "Pagantes" }],
      flexible_spec: [{ interests: [{ id: "9", name: "Copa do Mundo FIFA" }] }],
      targeting_automation: { advantage_audience: 1 },
    });
    expect(textoPublico(p)).toBe("Brasil · 18–65+ anos · Advantage+ · Interesses: Copa do Mundo FIFA · Exclui: Clientes do funil, Pagantes");
    expect(textoPublico(resumirPublico(null))).toBe("");
  });
});

describe("excluir", () => {
  it("não exclui o último conjunto da campanha nem o último anúncio do conjunto", () => {
    expect(erroAoExcluir("conjunto", 1)).toMatch(/exclua a campanha/);
    expect(erroAoExcluir("anuncio", 1)).toMatch(/exclua o conjunto/);
    expect(erroAoExcluir("anuncio", 2)).toBeNull();
  });
  it("gasto abaixo de um centavo conta como nunca gastou", () => {
    expect(semGasto(0)).toBe(true);
    expect(semGasto(0.004)).toBe(true);
    expect(semGasto(1.2)).toBe(false);
  });
});
