begin;

create or replace function public.restore_workspace_snapshot(
  p_snapshot_id uuid,
  p_expected_current_version integer
)
returns public.workspaces
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_workspace public.workspaces%rowtype;
  v_snapshot public.workspace_snapshots%rowtype;
  v_revision_id uuid := gen_random_uuid();
  v_now timestamptz := timezone('utc', now());
  v_state_version integer;
  v_state_json jsonb;
begin
  if v_user_id is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;
  if p_expected_current_version is null or p_expected_current_version < 1 then
    raise exception 'Expected workspace version is invalid.' using errcode = '22023';
  end if;

  select * into v_snapshot
  from public.workspace_snapshots
  where id = p_snapshot_id and user_id = v_user_id
  for share;

  if not found then
    raise exception 'Snapshot not found.' using errcode = 'P0002';
  end if;

  select * into v_workspace
  from public.workspaces
  where id = v_snapshot.workspace_id and user_id = v_user_id
  for update;

  if not found then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if v_workspace.current_version is distinct from p_expected_current_version then
    raise exception 'Workspace changed after the recovery preview. Reload and review the latest version.'
      using errcode = '40001';
  end if;

  v_state_version := greatest(
    coalesce(nullif(v_workspace.state_json ->> 'stateVersion', '')::integer, 1),
    coalesce(nullif(v_snapshot.state_json ->> 'stateVersion', '')::integer, 1)
  ) + 1;
  v_state_json := v_snapshot.state_json || jsonb_build_object(
    'stateVersion', v_state_version,
    'capturedAt', v_now,
    'lastModifiedAt', v_now,
    'lastOperationId', v_revision_id,
    'isDirty', false
  );

  update public.workspaces
  set title = case
        when jsonb_typeof(v_snapshot.state_json #> '{formValues,workspace,name}') = 'string'
          and length(btrim(v_snapshot.state_json #>> '{formValues,workspace,name}')) between 1 and 120
          then btrim(v_snapshot.state_json #>> '{formValues,workspace,name}')
        else title
      end,
      description = case
        when jsonb_typeof(v_snapshot.state_json #> '{formValues,workspace,description}') = 'string'
          and length(v_snapshot.state_json #>> '{formValues,workspace,description}') <= 2000
          then v_snapshot.state_json #>> '{formValues,workspace,description}'
        else description
      end,
      state_json = v_state_json,
      current_state = v_state_json,
      schema_version = v_snapshot.schema_version,
      parent_revision_id = current_revision_id,
      current_revision_id = v_revision_id
  where id = v_snapshot.workspace_id and user_id = v_user_id
  returning * into v_workspace;

  insert into public.recovery_events (
    user_id, workspace_id, snapshot_id, recovery_type, metadata
  )
  values (
    v_user_id,
    v_workspace.id,
    v_snapshot.id,
    'snapshot_restored',
    jsonb_build_object(
      'label', v_snapshot.label,
      'version', v_snapshot.version,
      'restored_state_version', v_state_version
    )
  );

  return v_workspace;
end;
$$;

revoke all on function public.restore_workspace_snapshot(uuid, integer) from public, anon;
grant execute on function public.restore_workspace_snapshot(uuid, integer) to authenticated;

drop function if exists public.restore_workspace_snapshot(uuid);

commit;
