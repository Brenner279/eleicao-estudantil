-- URNA ELETRÔNICA ESTUDANTIL
-- Rotina segura para exclusão de uma votação arquivada.
-- Execute no SQL Editor do Supabase depois de publicar a atualização do painel.

create or replace function public.delete_election_archive(p_election_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_voting_open boolean;
begin
  -- Somente uma conta cadastrada como gestora pode excluir votações.
  if auth.uid() is null or not exists (
    select 1
    from public.admin_users
    where user_id = auth.uid()
  ) then
    raise exception 'Acesso negado: somente o gestor pode excluir votações.';
  end if;

  -- Bloqueia a linha e impede a exclusão de uma votação em andamento.
  select voting_open
    into v_voting_open
  from public.elections
  where id = p_election_id
  for update;

  if not found then
    raise exception 'Votação não encontrada.';
  end if;

  if v_voting_open then
    raise exception 'Encerre a votação antes de excluí-la.';
  end if;

  -- Remove primeiro os registros que possuem chaves estrangeiras restritivas.
  delete from public.votes
  where election_id = p_election_id;

  delete from public.voter_sessions
  where election_id = p_election_id;

  delete from public.candidates
  where election_id = p_election_id;

  delete from public.elections
  where id = p_election_id;

  return true;
end;
$$;

revoke all on function public.delete_election_archive(uuid) from public;
revoke all on function public.delete_election_archive(uuid) from anon;
revoke all on function public.delete_election_archive(uuid) from authenticated;
grant execute on function public.delete_election_archive(uuid) to authenticated;
