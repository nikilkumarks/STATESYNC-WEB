begin;

alter table public.workspaces
  alter column schema_version set default 2;

alter table public.workspace_snapshots
  alter column schema_version set default 2;

drop trigger if exists workspaces_bump_version on public.workspaces;

update public.workspaces
set schema_version = 2
where schema_version < 2;

update public.workspace_snapshots
set schema_version = 2
where schema_version < 2;

create or replace function public.bump_workspace_version()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.current_version := old.current_version + 1;
  new.state_json := coalesce(new.state_json, '{}'::jsonb);
  new.current_state := new.state_json;
  new.schema_version := 2;
  return new;
end;
$$;

create trigger workspaces_bump_version
  before update on public.workspaces
  for each row execute function public.bump_workspace_version();

commit;
