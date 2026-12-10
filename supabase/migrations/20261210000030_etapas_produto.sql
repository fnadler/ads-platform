-- Etapas dentro do produto: os passos que a pessoa dá depois do cadastro e antes (ou depois) do teste e da
-- venda — no GN Coleciona, preencher a loja, escolher as coleções, abrir o pagamento e abrir a loja. O site
-- manda o evento "etapa" com o id do lead, a chave da etapa e (opcional) o nome e a ordem para exibir.
-- Mostra, por campanha, onde as pessoas param entre o cadastro e a venda. Nenhum dado pessoal: só o id do lead.

-- Nome e ordem de cada etapa (o último evento que trouxer o nome ou a ordem vale).
create table public.etapas_produto (
  organizacao_id uuid not null references public.organizacoes (id) on delete cascade,
  etapa          text not null check (etapa ~ '^[a-z0-9_]{1,60}$'),
  rotulo         text not null,
  ordem          integer not null default 100,
  atualizado_em  timestamptz not null default now(),
  primary key (organizacao_id, etapa)
);

-- Quem chegou a cada etapa (vale a primeira vez).
create table public.lead_etapas (
  id             uuid primary key default gen_random_uuid(),
  organizacao_id uuid not null references public.organizacoes (id) on delete cascade,
  conexao_id     uuid references public.conexoes (id) on delete set null,
  id_externo     text not null,
  etapa          text not null check (etapa ~ '^[a-z0-9_]{1,60}$'),
  ocorrido_em    timestamptz not null,
  recebido_em    timestamptz not null default now(),
  unique (organizacao_id, id_externo, etapa)
);
create index lead_etapas_etapa_idx on public.lead_etapas (organizacao_id, etapa);

alter table public.etapas_produto enable row level security;
alter table public.lead_etapas enable row level security;
create policy "membro lê" on public.etapas_produto for select to authenticated using (public.eh_membro(organizacao_id));
create policy "membro lê" on public.lead_etapas for select to authenticated using (public.eh_membro(organizacao_id));

-- Por etapa, quantos dos cadastros da campanha no período (com anúncio de origem, como no funil da campanha)
-- chegaram a ela. "cadastros" é a base, repetida em cada linha.
create function public.etapas_produto_resumo(p_org uuid, p_campanha text, p_de date, p_ate date)
returns table (etapa text, rotulo text, ordem integer, pessoas bigint, cadastros bigint)
language sql stable security invoker set search_path = ''
as $$
  with fuso as (select fuso from public.organizacoes where id = p_org),
  base as (
    select l.id_externo
      from public.leads l, fuso
     where l.organizacao_id = p_org
       and l.campaign_id = p_campanha
       and l.ad_id is not null
       and l.codigo_teste is null
       and (l.criado_em at time zone fuso.fuso)::date between p_de and p_ate
  )
  select ep.etapa, ep.rotulo, ep.ordem,
         (select count(*) from public.lead_etapas le
           where le.organizacao_id = p_org and le.etapa = ep.etapa and le.id_externo in (select id_externo from base))::bigint as pessoas,
         (select count(*) from base)::bigint as cadastros
    from public.etapas_produto ep
   where ep.organizacao_id = p_org
   order by ep.ordem, ep.etapa;
$$;
grant execute on function public.etapas_produto_resumo(uuid, text, date, date) to authenticated;
revoke execute on function public.etapas_produto_resumo(uuid, text, date, date) from public, anon;
