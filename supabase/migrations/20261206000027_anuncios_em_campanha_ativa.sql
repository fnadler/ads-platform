-- Anúncios novos e edições em campanha já no ar (Gerenciar › campanha montada aqui):
--   • o gestor pode enviar criativos também para campanha ativa (antes, só em rascunho ou com erro);
--   • editar um anúncio publicado cria um criativo novo com a mesma mídia, que aponta para o que ele substitui:
--     quando o anúncio novo vai ao ar, o antigo é pausado (o criativo na Meta não muda depois de criado).

alter table public.criativos_assistente
  add column if not exists substitui_criativo_id uuid references public.criativos_assistente (id) on delete set null;

drop policy if exists "gestor cria criativo" on public.criativos_assistente;
create policy "gestor cria criativo" on public.criativos_assistente for insert to authenticated
  with check (public.tem_papel(organizacao_id, 'gestor') and status = 'pendente' and meta_creative_id is null
              and arquivo_path like organizacao_id::text || '/' || campanha_id::text || '/%'
              and exists (select 1 from public.campanhas_assistente c where c.id = campanha_id and c.organizacao_id = criativos_assistente.organizacao_id and c.status in ('rascunho', 'erro', 'ativa')));
