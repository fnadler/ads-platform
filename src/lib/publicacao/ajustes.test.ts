import { describe, expect, it } from "vitest";
import { fimDoTeste, nomeConjuntoTeste, payloadConjuntoTeste, podeTirarDoTotal, verbaPorDia, verbaSugeridaTeste, payloadTrocaEvento } from "./ajustes";

const agora = new Date("2026-11-08T15:00:00Z");

describe("ajustes da campanha", () => {
  it("sugere verba para exibir cada anúncio 3 mil vezes", () => {
    // GN: R$ 14,29 por mil, 2 anúncios → R$ 85,74 → R$ 90.
    expect(verbaSugeridaTeste(2, 14.29, "total")).toBe(90);
    expect(verbaSugeridaTeste(2, 14.29, "diario")).toBe(15);
    expect(verbaSugeridaTeste(1, null, "total")).toBe(60);
  });

  it("dá nome curto ao conjunto de teste", () => {
    expect(nomeConjuntoTeste("GN | Cadastro Loja | A1 ganchos", ["A1 | A repetida", "A1 | C Digitando"])).toBe(
      "GN | Cadastro Loja | A1 ganchos | Teste | A repetida + C Digitando",
    );
  });

  it("copia o público e usa o orçamento do mesmo tipo do original", () => {
    const original = {
      targeting: { geo_locations: { countries: ["BR"] } },
      optimization_goal: "OFFSITE_CONVERSIONS",
      lifetime_budget: "75000",
      end_time: "2026-11-17T02:59:00+0000",
    };
    const p = payloadConjuntoTeste("Teste", "c1", original, 90, "BRL", agora);
    expect(p).toMatchObject({ lifetime_budget: 9000, status: "PAUSED", targeting: original.targeting, campaign_id: "c1" });
    expect(p.end_time).toBe(new Date("2026-11-17T02:59:00Z").toISOString());
    const diario = payloadConjuntoTeste("Teste", "c1", { daily_budget: "5000", lifetime_budget: "0" }, 15, "BRL", agora);
    expect(diario).toMatchObject({ daily_budget: 1500 });
    // A Meta devolve "0" no tipo que o conjunto não usa.
    expect(payloadConjuntoTeste("T", "c1", { lifetime_budget: "75000", daily_budget: "0", end_time: "2026-11-17T02:59:00+0000" }, 90, "BRL", agora)).toMatchObject({
      lifetime_budget: 9000,
    });
    expect(fimDoTeste({ daily_budget: "5000" }, agora).toISOString()).toBe("2026-11-15T15:00:00.000Z");
  });

  it("compara o teste com o teto diário", () => {
    expect(verbaPorDia(90, "total", new Date("2026-11-17T03:00:00Z"), agora)).toBeCloseTo(90 / 8.5);
    expect(verbaPorDia(15, "diario", agora, agora)).toBe(15);
  });

  it("só tira do orçamento total o que não deixa a campanha abaixo do gasto", () => {
    expect(podeTirarDoTotal(750, 330, 90).ok).toBe(true);
    expect(podeTirarDoTotal(750, 640, 90).ok).toBe(false);
    expect(podeTirarDoTotal(80, 0, 90).ok).toBe(false);
  });
});

describe("payloadTrocaEvento", () => {
  const agora = new Date("2026-12-07T12:00:00Z");
  const original = {
    name: "GN | Vendedores | Dez | BR 18-65",
    status: "ACTIVE",
    optimization_goal: "OFFSITE_CONVERSIONS",
    billing_event: "IMPRESSIONS",
    bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    destination_type: "WEBSITE",
    promoted_object: { pixel_id: "99", custom_event_type: "START_TRIAL" },
    attribution_spec: [{ event_type: "CLICK_THROUGH", window_days: 7 }],
    targeting: { geo_locations: { countries: ["BR"] } },
    start_time: "2026-12-07T03:00:00+0000",
    end_time: "2026-12-21T02:59:00+0000",
    lifetime_budget: "38000",
  };
  it("leva o que falta gastar, o mesmo público e o evento novo, pausado", () => {
    const r = payloadTrocaEvento(original, "1", "COMPLETE_REGISTRATION", 80, "BRL", agora);
    expect(r).toMatchObject({
      payload: {
        lifetime_budget: 30000,
        promoted_object: { pixel_id: "99", custom_event_type: "COMPLETE_REGISTRATION" },
        targeting: original.targeting,
        status: "PAUSED",
        start_time: agora.toISOString(),
        end_time: original.end_time,
      },
    });
  });
  it("antes de começar, mantém o início programado; com orçamento de campanha, sem verba nem lance", () => {
    const r = payloadTrocaEvento({ ...original, lifetime_budget: "0", start_time: "2026-12-08T03:00:00+0000" }, "1", "COMPLETE_REGISTRATION", 0, "BRL", agora);
    expect("payload" in r && r.payload.start_time).toBe("2026-12-08T03:00:00+0000");
    expect("payload" in r && "bid_strategy" in r.payload).toBe(false);
    expect("payload" in r && "lifetime_budget" in r.payload).toBe(false);
  });
  it("recusa o mesmo evento, conjunto sem evento do site e orçamento esgotado", () => {
    expect(payloadTrocaEvento(original, "1", "START_TRIAL", 0, "BRL", agora)).toMatchObject({ erro: expect.stringMatching(/já otimiza/) });
    expect(payloadTrocaEvento({ ...original, optimization_goal: "LINK_CLICKS" }, "1", "LEAD", 0, "BRL", agora)).toMatchObject({ erro: expect.stringMatching(/não otimiza/) });
    expect(payloadTrocaEvento(original, "1", "LEAD", 380, "BRL", agora)).toMatchObject({ erro: expect.stringMatching(/já foi gasto/) });
  });
});
