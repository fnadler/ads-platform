import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { maiorPerda } = await import("./etapas");

describe("maior perda entre etapas", () => {
  it("aponta a passagem com mais gente saindo, contando a partir dos cadastros", () => {
    const d = { cadastros: 55, etapas: [{ etapa: "quer_vender", rotulo: "Quis vender", pessoas: 43 }, { etapa: "loja_dados", rotulo: "Preencheu a loja", pessoas: 2 }, { etapa: "loja_aberta", rotulo: "Abriu a loja", pessoas: 1 }] };
    expect(maiorPerda(d)).toEqual({ de: "Quis vender", para: "Preencheu a loja", perdidos: 41 });
  });

  it("não aponta nada com perdas pequenas", () => {
    expect(maiorPerda({ cadastros: 6, etapas: [{ etapa: "a", rotulo: "A", pessoas: 4 }] })).toBeNull();
  });
});
