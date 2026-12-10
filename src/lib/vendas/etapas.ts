import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

// Etapas dentro do produto (evento opcional "etapa"): dos cadastros da campanha no período, quantos chegaram a
// cada passo. Sem etapas definidas pela organização, devolve null: as telas seguem como antes.

export interface EtapaProduto {
  etapa: string;
  rotulo: string;
  pessoas: number;
}

export interface EtapasProduto {
  /** Cadastros da campanha no período (com anúncio de origem): a base das porcentagens. */
  cadastros: number;
  etapas: EtapaProduto[];
}

export async function contarEtapas(supabase: SupabaseClient, orgId: string, opcoes: { campanha: string; de: string; ate: string }): Promise<EtapasProduto | null> {
  const { data, error } = await supabase.rpc("etapas_produto_resumo", { p_org: orgId, p_campanha: opcoes.campanha, p_de: opcoes.de, p_ate: opcoes.ate });
  if (error) {
    console.error("[etapas]", error.message);
    return null;
  }
  const linhas = (data ?? []) as Array<{ etapa: string; rotulo: string; pessoas: number | string; cadastros: number | string }>;
  if (!linhas.length) return null;
  return {
    cadastros: Number(linhas[0].cadastros),
    etapas: linhas.map((l) => ({ etapa: l.etapa, rotulo: l.rotulo, pessoas: Number(l.pessoas) })),
  };
}

/** A maior perda entre duas etapas seguidas (cadastro incluído), se for relevante (ao menos 5 pessoas saindo). */
export function maiorPerda(d: EtapasProduto): { de: string; para: string; perdidos: number } | null {
  const passos = [{ rotulo: "Cadastros", pessoas: d.cadastros }, ...d.etapas];
  let pior: { de: string; para: string; perdidos: number } | null = null;
  for (let i = 1; i < passos.length; i++) {
    const perdidos = passos[i - 1].pessoas - passos[i].pessoas;
    if (perdidos >= 5 && (!pior || perdidos > pior.perdidos)) pior = { de: passos[i - 1].rotulo, para: passos[i].rotulo, perdidos };
  }
  return pior;
}
