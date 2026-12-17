-- Hub: quem e quem, quais casas existem e quem pode ver o que.
-- Nada de video, foto ou evento mora aqui: isso fica no agente de cada casa.
-- Idempotente: pode rodar de novo sem estragar nada.

create table if not exists usuarios (
  id          uuid primary key default gen_random_uuid(),
  google_sub  text unique not null,       -- o "sub" do Google: estavel, o e-mail pode mudar
  email       text not null,
  nome        text,
  foto        text,
  criado_em   timestamptz not null default now(),
  visto_em    timestamptz not null default now()
);

-- O token da sessao so existe no cookie do navegador; aqui fica o hash dele.
-- Quem ler o banco nao consegue se passar por ninguem.
create table if not exists sessoes (
  hash        text primary key,
  usuario_id  uuid not null references usuarios(id) on delete cascade,
  criada_em   timestamptz not null default now(),
  expira_em   timestamptz not null,
  aparelho    text
);
create index if not exists sessoes_usuario on sessoes(usuario_id);

create table if not exists casas (
  id          uuid primary key default gen_random_uuid(),
  nome        text not null check (length(nome) between 1 and 60),
  agente_url  text,                        -- endereco do NVR da casa (depois: criado pelo hub)
  criada_por  uuid references usuarios(id) on delete set null,
  criada_em   timestamptz not null default now()
);

create table if not exists membros (
  casa_id     uuid not null references casas(id) on delete cascade,
  usuario_id  uuid not null references usuarios(id) on delete cascade,
  papel       text not null check (papel in ('dono', 'morador', 'convidado')),
  desde       timestamptz not null default now(),
  primary key (casa_id, usuario_id)
);
create index if not exists membros_usuario on membros(usuario_id);

-- Convite preso a um e-mail: o link encaminhado para outra pessoa nao serve.
create table if not exists convites (
  codigo      text primary key,
  casa_id     uuid not null references casas(id) on delete cascade,
  email       text not null,
  papel       text not null check (papel in ('dono', 'morador', 'convidado')),
  criado_por  uuid references usuarios(id) on delete set null,
  criado_em   timestamptz not null default now(),
  expira_em   timestamptz not null,
  aceito_por  uuid references usuarios(id) on delete set null,
  aceito_em   timestamptz
);
create index if not exists convites_casa on convites(casa_id);

-- Convite sem e-mail = link de grupo: varias pessoas entram pelo mesmo link ate
-- ele vencer ou ser cancelado; `usos` conta quantas.
alter table convites alter column email drop not null;
alter table convites add column if not exists usos integer not null default 0;
