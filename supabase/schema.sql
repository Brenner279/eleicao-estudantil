-- URNA ELETRÔNICA ESTUDANTIL
-- Execute este arquivo no SQL Editor do projeto Supabase.
-- Antes de publicar, crie a conta do gestor em Authentication > Users e,
-- ao final deste arquivo, associe o UUID dessa conta à tabela admin_users.

create extension if not exists pgcrypto;

create table if not exists public.elections (
  id uuid primary key default gen_random_uuid(),
  title text not null default 'Eleição Estudantil',
  voting_open boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists elections_only_one_open_idx
  on public.elections (voting_open)
  where voting_open = true;

create table if not exists public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create or replace function public.is_election_admin()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.admin_users a
    where a.user_id = auth.uid()
  );
$$;

create table if not exists public.candidates (
  id uuid primary key default gen_random_uuid(),
  election_id uuid not null references public.elections(id) on delete cascade,
  number varchar(6) not null,
  name text not null,
  slate text,
  photo_path text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint candidates_number_digits check (number ~ '^[0-9]{1,6}$'),
  constraint candidates_unique_number unique (election_id, number)
);

create table if not exists public.voter_sessions (
  id uuid primary key default gen_random_uuid(),
  election_id uuid not null references public.elections(id) on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

-- Apenas uma sessão não utilizada por eleição. Uma nova liberação do gestor
-- invalida eventual sessão anterior que tenha sido abandonada.
create unique index if not exists voter_sessions_one_active_idx
  on public.voter_sessions (election_id)
  where used_at is null;

create table if not exists public.votes (
  id uuid primary key default gen_random_uuid(),
  election_id uuid not null references public.elections(id) on delete restrict,
  candidate_id uuid references public.candidates(id) on delete restrict,
  session_id uuid not null unique references public.voter_sessions(id) on delete restrict,
  vote_type text not null check (vote_type in ('candidate', 'blank', 'null')),
  created_at timestamptz not null default now(),
  constraint votes_choice_consistency check (
    (vote_type = 'candidate' and candidate_id is not null)
    or (vote_type in ('blank', 'null') and candidate_id is null)
  )
);

create index if not exists votes_election_idx on public.votes(election_id);
create index if not exists votes_candidate_idx on public.votes(candidate_id);

-- Gravação transacional: valida a sessão, registra o voto e consome a sessão
-- na mesma transação. A função só pode ser chamada pela Edge Function (service_role).
create or replace function public.cast_vote_secure(
  p_token_hash text,
  p_vote_type text,
  p_candidate_number text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session public.voter_sessions%rowtype;
  v_candidate_id uuid;
  v_is_open boolean;
begin
  select * into v_session
  from public.voter_sessions
  where token_hash = p_token_hash
    and used_at is null
    and expires_at > now()
  for update;

  if not found then
    raise exception 'Sessão inválida, expirada ou já utilizada.';
  end if;

  select voting_open into v_is_open
  from public.elections
  where id = v_session.election_id;

  if coalesce(v_is_open, false) = false then
    raise exception 'A votação está encerrada.';
  end if;

  if p_vote_type = 'candidate' then
    select id into v_candidate_id
    from public.candidates
    where election_id = v_session.election_id
      and number = p_candidate_number
      and active = true;

    if v_candidate_id is null then
      raise exception 'Candidato não encontrado ou inativo.';
    end if;
  elsif p_vote_type in ('blank', 'null') then
    v_candidate_id := null;
  else
    raise exception 'Tipo de voto inválido.';
  end if;

  insert into public.votes (election_id, candidate_id, session_id, vote_type)
  values (v_session.election_id, v_candidate_id, v_session.id, p_vote_type);

  update public.voter_sessions
  set used_at = now()
  where id = v_session.id;

  return true;
end;
$$;

revoke all on function public.cast_vote_secure(text, text, text) from public;
revoke all on function public.cast_vote_secure(text, text, text) from anon;
revoke all on function public.cast_vote_secure(text, text, text) from authenticated;
grant execute on function public.cast_vote_secure(text, text, text) to service_role;

alter table public.elections enable row level security;
alter table public.admin_users enable row level security;
alter table public.candidates enable row level security;
alter table public.voter_sessions enable row level security;
alter table public.votes enable row level security;

drop policy if exists "Election is readable" on public.elections;
create policy "Election is readable"
  on public.elections for select
  to anon, authenticated
  using (true);

drop policy if exists "Admins manage elections" on public.elections;
create policy "Admins manage elections"
  on public.elections for all
  to authenticated
  using (public.is_election_admin())
  with check (public.is_election_admin());

drop policy if exists "Admins can verify their own access" on public.admin_users;
create policy "Admins can verify their own access"
  on public.admin_users for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists "Admins manage candidates" on public.candidates;
create policy "Admins manage candidates"
  on public.candidates for all
  to authenticated
  using (public.is_election_admin())
  with check (public.is_election_admin());

drop policy if exists "Admins read votes" on public.votes;
create policy "Admins read votes"
  on public.votes for select
  to authenticated
  using (public.is_election_admin());

-- Não há policies públicas para voter_sessions ou INSERT/UPDATE/DELETE em votes.
-- As Edge Functions utilizam a service_role e fazem as validações no servidor.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('candidate-photos', 'candidate-photos', true, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set
  public = true,
  file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg','image/png','image/webp'];

drop policy if exists "Candidate photos are public" on storage.objects;
create policy "Candidate photos are public"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'candidate-photos');

drop policy if exists "Admins upload candidate photos" on storage.objects;
create policy "Admins upload candidate photos"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'candidate-photos' and public.is_election_admin());

drop policy if exists "Admins update candidate photos" on storage.objects;
create policy "Admins update candidate photos"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'candidate-photos' and public.is_election_admin())
  with check (bucket_id = 'candidate-photos' and public.is_election_admin());

drop policy if exists "Admins delete candidate photos" on storage.objects;
create policy "Admins delete candidate photos"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'candidate-photos' and public.is_election_admin());

-- 1) Crie primeiro o usuário gestor em Authentication > Users.
-- 2) Copie o UUID do usuário e execute, substituindo o valor abaixo:
-- insert into public.admin_users (user_id)
-- values ('UUID-DO-USUARIO-GESTOR');
--
-- Não habilite cadastro público de usuários (Allow new users to sign up).


-- Controle de tentativas incorretas da senha de liberação.
-- Guarda apenas o hash do IP, nunca o endereço em texto puro.
create table if not exists public.release_pin_attempts (
  id uuid primary key default gen_random_uuid(),
  ip_hash text not null,
  attempted_at timestamptz not null default now()
);
create index if not exists release_pin_attempts_ip_time_idx
  on public.release_pin_attempts(ip_hash, attempted_at);
alter table public.release_pin_attempts enable row level security;
-- Sem policies públicas: somente as Edge Functions com service_role acessam esta tabela.
