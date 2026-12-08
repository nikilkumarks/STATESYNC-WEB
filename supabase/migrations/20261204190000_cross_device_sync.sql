begin;

alter table public.sync_operations
  add column if not exists result_version integer,
  add column if not exists base_version integer;

alter table public.sync_operations
  drop constraint if exists sync_operations_base_version_nonnegative;
alter table public.sync_operations
  add constraint sync_operations_base_version_nonnegative
  check (base_version is null or base_version >= 0) not valid;
alter table public.sync_operations
  validate constraint sync_operations_base_version_nonnegative;

create index if not exists sync_operations_workspace_created_idx
  on public.sync_operations (workspace_id, created_at desc);

create or replace function public.apply_workspace_sync_operation(
  p_operation_id uuid,
  p_workspace_id uuid,
  p_device_id uuid,
  p_base_version integer,
  p_title text,
  p_description text,
  p_schema_version integer,
  p_state_json jsonb
)
returns table (
  outcome text,
  operation_id uuid,
  workspace_id uuid,
  current_version integer,
  operation_version integer,
  title text,
  description text,
  schema_version integer,
  state_json jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  user_id uuid,
  origin_device_id uuid
)
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_payload jsonb;
  v_operation public.sync_operations%rowtype;
  v_workspace public.workspaces%rowtype;
begin
  if v_user_id is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;
  if p_schema_version is distinct from 2
     or (p_base_version is not null and p_base_version < 0) then
    raise exception 'Unsupported workspace version.' using errcode = '22023';
  end if;
  if p_title is null or length(btrim(p_title)) not between 1 and 120
     or p_title <> btrim(p_title)
     or p_description is null or length(p_description) > 2000
     or p_state_json is null
     or octet_length(p_state_json::text) > 250000
     or p_state_json ->> 'workspaceId' is distinct from p_workspace_id::text
     or p_state_json ->> 'schemaVersion' is distinct from p_schema_version::text then
    raise exception 'Workspace data is invalid or too large.' using errcode = '22023';
  end if;

  if p_device_id is not null and not exists (
    select 1 from public.devices d where d.id = p_device_id and d.user_id = v_user_id
  ) then
    raise exception 'Device is not registered to this account.' using errcode = '42501';
  end if;

  v_payload := jsonb_build_object(
    'base_version', p_base_version,
    'device_id', p_device_id,
    'title', p_title,
    'description', p_description,
    'schema_version', p_schema_version,
    'state_json', p_state_json
  );

  insert into public.sync_operations (
    id, user_id, workspace_id, device_id, operation_id, operation_type, status, payload, base_version
  )
  values (
    gen_random_uuid(), v_user_id, p_workspace_id, p_device_id, p_operation_id,
    'upsert_workspace', 'pending_remote', v_payload, p_base_version
  )
  on conflict (operation_id) do nothing;

  select * into v_operation
  from public.sync_operations so
  where so.operation_id = p_operation_id
  for update;

  if not found or v_operation.user_id <> v_user_id
     or v_operation.workspace_id <> p_workspace_id then
    raise exception 'Operation is not available to this account.' using errcode = '42501';
  end if;
  if v_operation.payload <> v_payload then
    raise exception 'Operation ID was already used with different data.' using errcode = '23505';
  end if;

  select * into v_workspace
  from public.workspaces w
  where w.id = p_workspace_id and w.user_id = v_user_id
  for update;

  if not found then
    raise exception 'Workspace is not available to this account.' using errcode = 'P0002';
  end if;

  if v_operation.status = 'applied' then
    return query select
      'applied'::text, v_operation.operation_id, v_workspace.id, v_workspace.current_version,
      v_operation.result_version, v_workspace.title, v_workspace.description,
      v_workspace.schema_version, v_workspace.state_json, v_workspace.created_at,
      v_workspace.updated_at, v_workspace.user_id, v_workspace.origin_device_id;
    return;
  end if;

  if v_operation.status = 'conflict'
     or v_workspace.current_version is distinct from p_base_version then
    update public.sync_operations
    set status = 'conflict',
        error_message = 'Cloud workspace version changed before this operation was applied.'
    where id = v_operation.id;

    return query select
      'conflict'::text, v_operation.operation_id, v_workspace.id, v_workspace.current_version,
      v_operation.result_version, v_workspace.title, v_workspace.description,
      v_workspace.schema_version, v_workspace.state_json, v_workspace.created_at,
      v_workspace.updated_at, v_workspace.user_id, v_workspace.origin_device_id;
    return;
  end if;

  update public.workspaces
  set title = p_title,
      description = p_description,
      state_json = p_state_json,
      current_state = p_state_json,
      schema_version = p_schema_version,
      origin_device_id = p_device_id
  where id = p_workspace_id and user_id = v_user_id
  returning * into v_workspace;

  update public.sync_operations
  set status = 'applied',
      error_message = null,
      completed_at = timezone('utc', now()),
      applied_at = timezone('utc', now()),
      result_version = v_workspace.current_version
  where id = v_operation.id
  returning * into v_operation;

  return query select
    'applied'::text, v_operation.operation_id, v_workspace.id, v_workspace.current_version,
    v_operation.result_version, v_workspace.title, v_workspace.description,
    v_workspace.schema_version, v_workspace.state_json, v_workspace.created_at,
    v_workspace.updated_at, v_workspace.user_id, v_workspace.origin_device_id;
end;
$$;

revoke all on function public.apply_workspace_sync_operation(
  uuid, uuid, uuid, integer, text, text, integer, jsonb
) from public, anon;
grant execute on function public.apply_workspace_sync_operation(
  uuid, uuid, uuid, integer, text, text, integer, jsonb
) to authenticated;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'workspaces'
  ) then
    alter publication supabase_realtime add table public.workspaces;
  end if;
end;
$$;

commit;
