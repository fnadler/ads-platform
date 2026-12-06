-- Estrutura das campanhas como a Meta tem agora: campanha e conjuntos, com situação, verba, datas, evento de
-- otimização e um resumo do público. Lida a cada sincronização da conta (junto da dimensão de anúncios),
-- inclusive o que foi excluído ou arquivado no Gerenciador. É o que a tela Gerenciar mostra e o que as ações
-- de gestão conferem antes de escrever na Meta: o rascunho do assistente fica como registro de como a
-- campanha foi montada, não como o estado atual.
-- Valores de verba na unidade da moeda (não em centavos).

create table public.meta_campanhas (
  organizacao_id    uuid not null references public.organizacoes (id) on delete cascade,
  account_id        text not null,
  campaign_id       text not null,
  nome              text,
  status            text,          -- status configurado (ACTIVE, PAUSED, ARCHIVED, DELETED)
  effective_status  text,
  objetivo          text,
  orcamento_diario  numeric(14, 2),
  orcamento_total   numeric(14, 2),
  inicio            timestamptz,
  fim               timestamptz,
  lido_em           timestamptz not null default now(),
  primary key (organizacao_id, account_id, campaign_id)
);
create index meta_campanhas_campanha_idx on public.meta_campanhas (organizacao_id, campaign_id);

create table public.meta_conjuntos (
  organizacao_id    uuid not null references public.organizacoes (id) on delete cascade,
  account_id        text not null,
  adset_id          text not null,
  campaign_id       text not null,
  nome              text,
  status            text,
  effective_status  text,
  orcamento_diario  numeric(14, 2),
  orcamento_total   numeric(14, 2),
  inicio            timestamptz,
  fim               timestamptz,
  otimizacao        text,          -- optimization_goal
  evento            text,          -- promoted_object.custom_event_type (o que a Meta busca)
  publico           jsonb not null default '{}',
  lido_em           timestamptz not null default now(),
  primary key (organizacao_id, account_id, adset_id)
);
create index meta_conjuntos_campanha_idx on public.meta_conjuntos (organizacao_id, campaign_id);

alter table public.meta_campanhas enable row level security;
alter table public.meta_conjuntos enable row level security;

create policy "membro lê" on public.meta_campanhas for select to authenticated using (public.eh_membro(organizacao_id));
create policy "membro lê" on public.meta_conjuntos for select to authenticated using (public.eh_membro(organizacao_id));
