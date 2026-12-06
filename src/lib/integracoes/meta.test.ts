import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { motivosDaRevisao, normalizarContaMeta } = await import("./meta");

describe("normalizarContaMeta", () => {
  it("aceita act_, só o número e o link do Gerenciador", () => {
    expect(normalizarContaMeta("act_1234567890")).toBe("act_1234567890");
    expect(normalizarContaMeta(" 1234567890 ")).toBe("act_1234567890");
    expect(normalizarContaMeta("https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=1234567890&business_id=9")).toBe("act_1234567890");
    expect(normalizarContaMeta("GN Coleciona")).toBeNull();
  });
});

describe("motivosDaRevisao", () => {
  it("junta a política (geral e por posicionamento) e os problemas de entrega, sem repetir", () => {
    expect(
      motivosDaRevisao(
        { global: { "Práticas comerciais inaceitáveis": "O anúncio promete resultados irreais." }, placement_specific: { instagram: { "Texto em imagem": "Texto em imagem" } } },
        [{ error_summary: "Página de destino indisponível", error_message: "A URL não abre." }, { error_summary: "Página de destino indisponível", error_message: "A URL não abre." }],
      ),
    ).toEqual(["Práticas comerciais inaceitáveis: O anúncio promete resultados irreais.", "Texto em imagem (Instagram)", "Página de destino indisponível: A URL não abre."]);
    expect(motivosDaRevisao(undefined, undefined)).toEqual([]);
  });
});
