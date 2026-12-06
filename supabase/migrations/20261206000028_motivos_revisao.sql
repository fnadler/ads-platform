-- Por que a Meta reprovou (ou limitou) cada anúncio: ad_review_feedback e issues_info, lidos na sincronização,
-- para a tela Gerenciar mostrar o motivo sem abrir o Gerenciador de Anúncios.

alter table public.meta_anuncios
  add column if not exists motivos_revisao text[] not null default '{}';
