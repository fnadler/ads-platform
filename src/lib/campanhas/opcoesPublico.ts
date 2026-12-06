import type { SupabaseClient } from "@supabase/supabase-js";
import { prontoParaUsar, type Publico } from "@/lib/publicos/modelo";

// Públicos salvos da organização como opções de “Trocar o público” de um conjunto montado aqui.

export interface OpcaoPublico {
  id: string;
  nome: string;
  tipo: string;
  impedimento: string | null;
  excluivel: boolean;
}

export async function opcoesDePublico(supabase: SupabaseClient, orgId: string): Promise<OpcaoPublico[]> {
  const { data } = await supabase.from("publicos").select("id, nome, tipo, definicao, meta_audience_id, meta_tamanho, situacao").eq("organizacao_id", orgId).order("nome");
  return ((data ?? []) as Publico[]).map((p) => ({
    id: p.id,
    nome: p.nome,
    tipo: p.tipo,
    impedimento: prontoParaUsar(p),
    excluivel: p.tipo !== "detalhado" && !!p.meta_audience_id && p.situacao !== "erro",
  }));
}

/** Os públicos excluídos hoje (a leitura da Meta traz os nomes) como ids das opções. */
export const idsPorNome = (opcoes: OpcaoPublico[], nomes: string[] | undefined) => opcoes.filter((o) => o.excluivel && (nomes ?? []).includes(o.nome)).map((o) => o.id);
