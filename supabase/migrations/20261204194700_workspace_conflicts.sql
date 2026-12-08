begin;

alter table public.workspaces
  add column if not exists current_revision_id uuid not null default gen_random_uuid(),
  add column if not exists parent_revision_id uuid,
  add column if not exists deleted_at timestamptz;

alter table public.sync_operations
  add column if not exists base_revision_id uuid,
  add column if not exists result_revision_id uuid,
  add column if not exists resolution_of uuid,
  add column if not exists resolution_choice text;

create table if not exists public.workspace_conflicts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  base_version integer,
  base_revision_id uuid,
  local_version integer not null,
  local_revision_id uuid,
  remote_version integer not null,
  remote_revision_id uuid,
  base_snapshot jsonb,
  local_snapshot jsonb not null,
  remote_snapshot jsonb not null,
  changed_fields jsonb not null default '[]'::jsonb,
  local_device_id uuid,
  remote_device_id uuid,
  operation_ids uuid[] not null default '{}',
  status text not null default 'unresolved'
    check (status in ('unresolved', 'resolved', 'superseded')),
  resolution_choice text
    check (resolution_choice is null or resolution_choice in ('keep_local', 'accept_remote', 'merge', 'manual')),
  resolution_operation_id uuid,
  resolution_revision_id uuid,
  detected_at timestamptz not null default timezone('utc', now()),
  resolved_at timestamptz,
  constraint workspace_conflicts_workspace_user_fk
    foreign key (workspace_id, user_id)
    references public.workspaces (id, user_id) on delete cascade,
  constraint workspace_conflicts_version_nonnegative
    check (
      (base_version is null or base_version >= 0)
      and local_version >= 0
      and remote_version >= 0
    ),
  constraint workspace_conflicts_snapshots_size
    check (
      octet_length(coalesce(base_snapshot, 'null'::jsonb)::text) <= 250000
      and octet_length(local_snapshot::text) <= 250000
      and octet_length(remote_snapshot::text) <= 250000
      and octet_length(changed_fields::text) <= 50000
    )
);

create index if not exists workspace_conflicts_user_status_detected_idx
  on public.workspace_conflicts (user_id, status, detected_at desc);
create index if not exists workspace_conflicts_workspace_remote_idx
  on public.workspace_conflicts (workspace_id, remote_version desc);
create index if not exists sync_operations_workspace_revision_idx
  on public.sync_operations (workspace_id, result_revision_id);

alter table public.workspace_conflicts enable row level security;
drop policy if exists workspace_conflicts_owner_all on public.workspace_conflicts;
create policy workspace_conflicts_owner_all
  on public.workspace_conflicts for all
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

revoke all on public.workspace_conflicts from anon;
grant select, insert, update on public.workspace_conflicts to authenticated;

create or replace function public.record_workspace_conflict(
  p_conflict_id uuid,
  p_workspace_id uuid,
  p_base_version integer,
  p_base_revision_id uuid,
  p_local_version integer,
  p_local_revision_id uuid,
  p_remote_version integer,
  p_remote_revision_id uuid,
  p_base_snapshot jsonb,
  p_local_snapshot jsonb,
  p_remote_snapshot jsonb,
  p_changed_fields jsonb,
  p_local_device_id uuid,
  p_remote_device_id uuid,
  p_operation_ids uuid[]
)
returns uuid
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_workspace public.workspaces%rowtype;
begin
  if v_user_id is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;
  if p_local_snapshot is null or p_remote_snapshot is null
     or jsonb_typeof(p_changed_fields) is distinct from 'array'
     or coalesce(array_length(p_operation_ids, 1), 0) > 100 then
    raise exception 'Conflict metadata is invalid.' using errcode = '22023';
  end if;

  select * into v_workspace
  from public.workspaces w
  where w.id = p_workspace_id and w.user_id = v_user_id;
  if not found then
    raise exception 'Workspace is not available in this account.' using errcode = 'P0002';
  end if;

  insert into public.workspace_conflicts (
    id, workspace_id, user_id, base_version, base_revision_id,
    local_version, local_revision_id, remote_version, remote_revision_id,
    base_snapshot, local_snapshot, remote_snapshot, changed_fields,
    local_device_id, remote_device_id, operation_ids
  )
  values (
    p_conflict_id, p_workspace_id, v_user_id, p_base_version, p_base_revision_id,
    p_local_version, p_local_revision_id, p_remote_version, p_remote_revision_id,
    p_base_snapshot, p_local_snapshot, p_remote_snapshot, p_changed_fields,
    p_local_device_id, p_remote_device_id, coalesce(p_operation_ids, '{}')
  )
  on conflict (id) do update
  set operation_ids = (
        select coalesce(array_agg(distinct operation_id), '{}')
        from unnest(workspace_conflicts.operation_ids || excluded.operation_ids) as u(operation_id)
      ),
      status = case
        when workspace_conflicts.status = 'superseded' then 'unresolved'
        else workspace_conflicts.status
      end,
      resolution_choice = case
        when workspace_conflicts.status = 'superseded' then null
        else workspace_conflicts.resolution_choice
      end,
      resolution_operation_id = case
        when workspace_conflicts.status = 'superseded' then null
        else workspace_conflicts.resolution_operation_id
      end,
      resolved_at = case
        when workspace_conflicts.status = 'superseded' then null
        else workspace_conflicts.resolved_at
      end;

  return p_conflict_id;
end;
$$;

revoke all on function public.record_workspace_conflict(
  uuid, uuid, integer, uuid, integer, uuid, integer, uuid, jsonb, jsonb,
  jsonb, jsonb, uuid, uuid, uuid[]
) from public, anon;
grant execute on function public.record_workspace_conflict(
  uuid, uuid, integer, uuid, integer, uuid, integer, uuid, jsonb, jsonb,
  jsonb, jsonb, uuid, uuid, uuid[]
) to authenticated;

drop function if exists public.apply_workspace_sync_operation(
  uuid, uuid, uuid, integer, text, text, integer, jsonb
);

create function public.apply_workspace_sync_operation(
  p_operation_id uuid,
  p_workspace_id uuid,
  p_device_id uuid,
  p_base_version integer,
  p_base_revision_id uuid,
  p_operation_type text,
  p_title text,
  p_description text,
  p_schema_version integer,
  p_state_json jsonb,
  p_deleted_at timestamptz,
  p_resolution jsonb
)
returns table (
  outcome text,
  operation_id uuid,
  workspace_id uuid,
  current_version integer,
  operation_version integer,
  current_revision_id uuid,
  parent_revision_id uuid,
  deleted_at timestamptz,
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
  v_conflict public.workspace_conflicts%rowtype;
  v_resolution_id uuid;
  v_resolution_choice text;
begin
  if v_user_id is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;
  if p_schema_version is distinct from 2
     or p_base_version is null or p_base_version < 1
     or p_operation_type is null
     or p_operation_type not in ('upsert_workspace', 'delete_workspace') then
    raise exception 'Unsupported workspace revision or operation.' using errcode = '22023';
  end if;
  if p_title is null or length(btrim(p_title)) not between 1 and 120
     or p_title <> btrim(p_title)
     or p_description is null or length(p_description) > 2000
     or p_state_json is null
     or octet_length(p_state_json::text) > 250000
     or p_state_json ->> 'workspaceId' is distinct from p_workspace_id::text
     or p_state_json ->> 'schemaVersion' is distinct from p_schema_version::text
     or (p_operation_type = 'delete_workspace' and p_deleted_at is null)
     or (p_resolution is not null and (
       jsonb_typeof(p_resolution) is distinct from 'object'
       or p_resolution ->> 'conflict_id' is null
       or coalesce(p_resolution ->> 'choice', '') not in ('keep_local', 'accept_remote', 'merge', 'manual')
     )) then
    raise exception 'Workspace data is invalid or too large.' using errcode = '22023';
  end if;

  if p_device_id is not null and not exists (
    select 1 from public.devices d where d.id = p_device_id and d.user_id = v_user_id
  ) then
    raise exception 'Device is not registered to this account.' using errcode = '42501';
  end if;

  v_payload := jsonb_build_object(
    'base_version', p_base_version,
    'base_revision_id', p_base_revision_id,
    'device_id', p_device_id,
    'operation_type', p_operation_type,
    'title', p_title,
    'description', p_description,
    'schema_version', p_schema_version,
    'state_json', p_state_json,
    'deleted_at', p_deleted_at,
    'resolution', p_resolution
  );

  insert into public.sync_operations (
    id, user_id, workspace_id, device_id, operation_id, operation_type,
    status, payload, base_version, base_revision_id, resolution_of, resolution_choice
  )
  values (
    gen_random_uuid(), v_user_id, p_workspace_id, p_device_id, p_operation_id,
    p_operation_type, 'pending_remote', v_payload, p_base_version,
    p_base_revision_id,
    case when p_resolution is null then null else (p_resolution ->> 'conflict_id')::uuid end,
    p_resolution ->> 'choice'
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

  if p_resolution is not null then
    v_resolution_id := (p_resolution ->> 'conflict_id')::uuid;
    v_resolution_choice := p_resolution ->> 'choice';
    select * into v_conflict
    from public.workspace_conflicts wc
    where wc.id = v_resolution_id and wc.user_id = v_user_id
    for update;
    if not found then
      raise exception 'Conflict is not available to this account.' using errcode = 'P0002';
    end if;
    if v_conflict.status = 'resolved'
       and v_conflict.resolution_operation_id <> p_operation_id then
      update public.sync_operations
      set status = 'conflict',
          error_message = 'This conflict was already resolved by another operation.'
      where id = v_operation.id;
      select * into v_workspace
      from public.workspaces w
      where w.id = p_workspace_id and w.user_id = v_user_id;
      return query select
        'conflict'::text, v_operation.operation_id, v_workspace.id, v_workspace.current_version,
        v_operation.result_version, v_workspace.current_revision_id, v_workspace.parent_revision_id,
        v_workspace.deleted_at, v_workspace.title, v_workspace.description,
        v_workspace.schema_version, v_workspace.state_json, v_workspace.created_at,
        v_workspace.updated_at, v_workspace.user_id, v_workspace.origin_device_id;
      return;
    end if;
    if v_conflict.status = 'resolved'
       and v_conflict.resolution_operation_id = p_operation_id
       and v_operation.status = 'applied' then
      select * into v_workspace
      from public.workspaces w
      where w.id = p_workspace_id and w.user_id = v_user_id;
      return query select
        'applied'::text, v_operation.operation_id, v_workspace.id, v_workspace.current_version,
        v_operation.result_version, v_workspace.current_revision_id, v_workspace.parent_revision_id,
        v_workspace.deleted_at, v_workspace.title, v_workspace.description,
        v_workspace.schema_version, v_workspace.state_json, v_workspace.created_at,
        v_workspace.updated_at, v_workspace.user_id, v_workspace.origin_device_id;
      return;
    end if;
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
      v_operation.result_version, v_workspace.current_revision_id, v_workspace.parent_revision_id,
      v_workspace.deleted_at, v_workspace.title, v_workspace.description,
      v_workspace.schema_version, v_workspace.state_json, v_workspace.created_at,
      v_workspace.updated_at, v_workspace.user_id, v_workspace.origin_device_id;
    return;
  end if;

  if v_operation.status = 'conflict'
     or v_workspace.current_version is distinct from p_base_version
     or v_workspace.current_revision_id is distinct from p_base_revision_id then
    update public.sync_operations
    set status = 'conflict',
        error_message = 'Cloud workspace revision changed before this operation was applied.'
    where id = v_operation.id;
    if p_resolution is not null then
      update public.workspace_conflicts
      set status = 'superseded',
          resolution_choice = v_resolution_choice,
          resolution_operation_id = p_operation_id,
          resolved_at = timezone('utc', now())
      where id = v_resolution_id and user_id = v_user_id and status = 'unresolved';
    end if;

    return query select
      'conflict'::text, v_operation.operation_id, v_workspace.id, v_workspace.current_version,
      v_operation.result_version, v_workspace.current_revision_id, v_workspace.parent_revision_id,
      v_workspace.deleted_at, v_workspace.title, v_workspace.description,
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
      origin_device_id = p_device_id,
      deleted_at = p_deleted_at,
      parent_revision_id = current_revision_id,
      current_revision_id = p_operation_id
  where id = p_workspace_id and user_id = v_user_id
  returning * into v_workspace;

  update public.sync_operations
  set status = 'applied',
      error_message = null,
      completed_at = timezone('utc', now()),
      applied_at = timezone('utc', now()),
      result_version = v_workspace.current_version,
      result_revision_id = v_workspace.current_revision_id
  where id = v_operation.id
  returning * into v_operation;

  if p_resolution is not null then
    update public.workspace_conflicts
    set status = 'resolved',
        resolution_choice = v_resolution_choice,
        resolution_operation_id = p_operation_id,
        resolution_revision_id = v_workspace.current_revision_id,
        resolved_at = timezone('utc', now())
    where id = v_resolution_id and user_id = v_user_id and status = 'unresolved';
    if not found and v_conflict.resolution_operation_id is distinct from p_operation_id then
      raise exception 'Conflict was resolved concurrently.' using errcode = '40001';
    end if;
  end if;

  return query select
    'applied'::text, v_operation.operation_id, v_workspace.id, v_workspace.current_version,
    v_operation.result_version, v_workspace.current_revision_id, v_workspace.parent_revision_id,
    v_workspace.deleted_at, v_workspace.title, v_workspace.description,
    v_workspace.schema_version, v_workspace.state_json, v_workspace.created_at,
    v_workspace.updated_at, v_workspace.user_id, v_workspace.origin_device_id;
end;
$$;

revoke all on function public.apply_workspace_sync_operation(
  uuid, uuid, uuid, integer, uuid, text, text, text, integer, jsonb, timestamptz, jsonb
) from public, anon;
grant execute on function public.apply_workspace_sync_operation(
  uuid, uuid, uuid, integer, uuid, text, text, text, integer, jsonb, timestamptz, jsonb
) to authenticated;

commit;
