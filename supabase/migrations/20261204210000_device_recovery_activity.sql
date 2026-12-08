begin;

alter table public.workspace_snapshots
  add column if not exists snapshot_type text not null default 'manual';

alter table public.workspace_snapshots
  drop constraint if exists workspace_snapshots_snapshot_type_check,
  add constraint workspace_snapshots_snapshot_type_check
    check (snapshot_type in ('automatic', 'manual'));

create or replace function public.record_workspace_snapshot()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.recovery_events (
    user_id, workspace_id, snapshot_id, recovery_type, metadata
  )
  values (
    new.user_id,
    new.workspace_id,
    new.id,
    'snapshot_created',
    jsonb_build_object(
      'label', new.label,
      'version', new.version,
      'snapshotType', new.snapshot_type,
      'deviceId', new.device_id
    )
  );
  return new;
end;
$$;

create or replace function public.record_device_activity()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_device public.devices%rowtype;
  v_event_type text;
begin
  if tg_op = 'DELETE' then
    v_device := old;
    v_event_type := 'device_disconnected';
  elsif tg_op = 'INSERT' then
    v_device := new;
    v_event_type := 'device_connected';
  else
    v_device := new;
    v_event_type := 'device_renamed';
  end if;

  insert into public.recovery_events (
    user_id, workspace_id, snapshot_id, recovery_type, metadata
  )
  values (
    v_device.user_id,
    null,
    null,
    v_event_type,
    jsonb_build_object(
      'deviceId', v_device.id,
      'deviceName', v_device.device_name,
      'deviceType', v_device.device_type
    )
  );
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists device_activity_insert on public.devices;
create trigger device_activity_insert
  after insert on public.devices
  for each row execute function public.record_device_activity();

drop trigger if exists device_activity_rename on public.devices;
create trigger device_activity_rename
  after update of device_name on public.devices
  for each row
  when (old.device_name is distinct from new.device_name)
  execute function public.record_device_activity();

drop trigger if exists device_activity_delete on public.devices;
create trigger device_activity_delete
  after delete on public.devices
  for each row execute function public.record_device_activity();

create unique index if not exists recovery_events_conflict_id_uidx
  on public.recovery_events (user_id, (metadata ->> 'conflictId'))
  where recovery_type = 'conflict_detected' and metadata ? 'conflictId';

create or replace function public.cleanup_workspace_snapshots(p_retention_days integer)
returns integer
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_removed integer;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;
  if p_retention_days is null or p_retention_days < 1 or p_retention_days > 3650 then
    raise exception 'Snapshot retention must be between 1 and 3650 days.'
      using errcode = '22023';
  end if;

  delete from public.workspace_snapshots s
  where s.user_id = auth.uid()
    and s.created_at < now() - make_interval(days => p_retention_days)
    and s.id <> (
      select latest.id
      from public.workspace_snapshots latest
      where latest.user_id = s.user_id
        and latest.workspace_id = s.workspace_id
      order by latest.created_at desc, latest.version desc, latest.id desc
      limit 1
    );
  get diagnostics v_removed = row_count;
  return v_removed;
end;
$$;

revoke all on function public.cleanup_workspace_snapshots(integer) from public, anon;
grant execute on function public.cleanup_workspace_snapshots(integer) to authenticated;

commit;
