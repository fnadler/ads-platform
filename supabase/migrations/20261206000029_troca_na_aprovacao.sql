-- Editar anúncio no ar: a pessoa escolhe quando o anúncio antigo é pausado.
--   agora ......... assim que o novo é criado (padrão de antes);
--   na_aprovacao .. só quando o novo é aprovado e começa a veicular (a publicação acompanha a cada 10 minutos);
--   expirada ...... passou 72 h sem aprovação: o antigo continua no ar e o acompanhamento para.
alter table public.criativos_assistente
  add column if not exists troca text not null default 'agora' check (troca in ('agora', 'na_aprovacao', 'expirada')),
  add column if not exists troca_concluida_em timestamptz;
