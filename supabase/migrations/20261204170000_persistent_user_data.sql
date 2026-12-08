begin;

alter table public.profiles
  add column full_name text not null default '',
  add column email text;

update public.profiles p
set full_name = coalesce(
      nullif(p.display_name, ''),
      nullif(u.raw_user_meta_data ->> 'full_name', ''),
      nullif(u.raw_user_meta_data ->> 'display_name', ''),
      split_part(coalesce(u.email, ''), '@', 1),
      'User'
    ),
    email = u.email
from auth.users u
where u.id = p.id;

create unique index profiles_email_lower_uidx
  on public.profiles (lower(email))
  where email is not null;


alter table public.workspaces
  drop constraint if exists workspaces_origin_device_fk;

alter table public.workspaces
  rename column owner_id to user_id;

alter table public.workspaces
  rename column name to title;

alter table public.workspaces
  add column current_version integer not null default 1,
  add column state_json jsonb not null default '{}'::jsonb,
  alter column id set default gen_random_uuid();


update public.workspaces
set state_json = coalesce(
  current_state -> 'state',
  current_state -> 'envelope' -> 'state',
  current_state
)
where state_json = '{}'::jsonb and current_state <> '{}'::jsonb;

alter table public.workspaces
  add constraint workspaces_current_version_positive check (current_version > 0),
  add constraint workspaces_id_user_id_key unique (id, user_id);

alter table public.devices
  rename column name to device_name;
alter table public.devices
  rename column platform to device_type;
alter table public.devices
  rename column last_seen_at to last_active_at;
alter table public.devices
  add column last_sync_at timestamptz,
  add constraint devices_id_user_id_key unique (id, user_id),
  add constraint devices_device_type_check
    check (device_type in ('web', 'desktop', 'mobile', 'unknown'));


alter table public.snapshots rename to workspace_snapshots;

alter table public.workspace_snapshots
  drop constraint if exists snapshots_created_by_device_id_fkey;

alter table public.workspace_snapshots
  rename column owner_id to user_id;

alter table public.workspace_snapshots
  rename column payload to state_json;

alter table public.workspace_snapshots
  rename column created_by_device_id to device_id;

alter table public.workspace_snapshots
  add column version integer not null default 1,
  alter column id set default gen_random_uuid();


with ranked_snapshots as (
  select id,
         row_number() over (partition by workspace_id order by created_at, id) as version
  from public.workspace_snapshots
)
update public.workspace_snapshots s
set version = ranked_snapshots.version,
    state_json = coalesce(
      s.state_json -> 'state',
      s.state_json -> 'envelope' -> 'state',
      s.state_json
    )
from ranked_snapshots
where ranked_snapshots.id = s.id;

update public.workspaces w
set current_version = greatest(w.current_version, snapshot_versions.max_version)
from (
  select workspace_id, max(version) as max_version
  from public.workspace_snapshots
  group by workspace_id
) snapshot_versions
where snapshot_versions.workspace_id = w.id;

alter table public.workspace_snapshots
  add constraint workspace_snapshots_version_positive check (version > 0),
  add constraint workspace_snapshots_id_workspace_user_key unique (id, workspace_id, user_id);

alter table public.sync_operations
  add column operation_id uuid,
  add column completed_at timestamptz;

update public.sync_operations
set operation_id = id,
    completed_at = applied_at;

alter table public.sync_operations
  alter column operation_id set default gen_random_uuid(),
  alter column operation_id set not null,
  add constraint sync_operations_operation_id_key unique (operation_id),
  add constraint sync_operations_workspace_user_fk
    foreign key (workspace_id, user_id)
    references public.workspaces (id, user_id) on delete cascade not valid,
  add constraint sync_operations_device_user_fk
    foreign key (device_id, user_id)
    references public.devices (id, user_id) on delete set null (device_id) not valid;

alter table public.recovery_events
  rename column event_type to recovery_type;
alter table public.recovery_events
  alter column id set default gen_random_uuid(),
  add constraint recovery_events_snapshot_requires_workspace
    check (snapshot_id is null or workspace_id is not null) not valid,
  add constraint recovery_events_workspace_user_fk
    foreign key (workspace_id, user_id)
    references public.workspaces (id, user_id) on delete cascade not valid,
  add constraint recovery_events_snapshot_owner_fk
    foreign key (snapshot_id, workspace_id, user_id)
    references public.workspace_snapshots (id, workspace_id, user_id)
    on delete set null (snapshot_id) not valid;

alter table public.workspaces
  add constraint workspaces_origin_device_user_fk
    foreign key (origin_device_id, user_id)
    references public.devices (id, user_id) on delete set null (origin_device_id) not valid;

alter table public.workspace_snapshots
  add constraint workspace_snapshots_workspace_user_fk
    foreign key (workspace_id, user_id)
    references public.workspaces (id, user_id) on delete cascade not valid,
  add constraint workspace_snapshots_device_user_fk
    foreign key (device_id, user_id)
    references public.devices (id, user_id) on delete set null (device_id) not valid;

create index if not exists workspaces_user_updated_at_idx
  on public.workspaces (user_id, updated_at desc);
create index if not exists workspace_snapshots_workspace_version_idx
  on public.workspace_snapshots (workspace_id, version desc, created_at desc);
create index if not exists workspace_snapshots_user_created_at_idx
  on public.workspace_snapshots (user_id, created_at desc);
create index if not exists devices_user_active_idx
  on public.devices (user_id, last_active_at desc);
create index if not exists sync_operations_user_status_created_idx
  on public.sync_operations (user_id, status, created_at desc);
create index if not exists recovery_events_user_created_idx
  on public.recovery_events (user_id, created_at desc);
create index if not exists recovery_events_workspace_created_idx
  on public.recovery_events (workspace_id, created_at desc);

drop policy if exists profiles_insert_own on public.profiles;
drop policy if exists profiles_select_own on public.profiles;
drop policy if exists profiles_update_own on public.profiles;
create policy profiles_select_own
  on public.profiles for select
  using (id = (select auth.uid()));
create policy profiles_update_own
  on public.profiles for update
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

drop policy if exists workspaces_owner_all on public.workspaces;
create policy workspaces_owner_all
  on public.workspaces for all
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists snapshots_owner_all on public.workspace_snapshots;
drop policy if exists workspace_snapshots_owner_all on public.workspace_snapshots;
create policy workspace_snapshots_owner_all
  on public.workspace_snapshots for all
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists devices_owner_all on public.devices;
create policy devices_owner_all
  on public.devices for all
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists sync_operations_owner_all on public.sync_operations;
create policy sync_operations_owner_all
  on public.sync_operations for all
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists recovery_events_owner_all on public.recovery_events;
create policy recovery_events_owner_all
  on public.recovery_events for all
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_snapshots enable row level security;
alter table public.devices enable row level security;
alter table public.sync_operations enable row level security;
alter table public.recovery_events enable row level security;

revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (full_name) on public.profiles to authenticated;

revoke all on public.workspaces, public.workspace_snapshots, public.devices,
  public.sync_operations, public.recovery_events from anon;
grant select, insert, update, delete on public.workspaces, public.workspace_snapshots,
  public.devices, public.sync_operations, public.recovery_events to authenticated;

create or replace function public.handle_auth_user_profile()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_full_name text;
begin
  v_full_name := coalesce(
    nullif(new.raw_user_meta_data ->> 'full_name', ''),
    nullif(new.raw_user_meta_data ->> 'display_name', ''),
    nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
    'User'
  );

  insert into public.profiles (id, full_name, email, display_name, avatar_url)
  values (
    new.id,
    v_full_name,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'display_name', v_full_name),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do update
    set full_name = v_full_name,
        email = new.email,
        display_name = excluded.display_name,
        avatar_url = excluded.avatar_url;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert or update of email, raw_user_meta_data on auth.users
  for each row execute function public.handle_auth_user_profile();

create or replace function public.bump_workspace_version()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.current_version := old.current_version + 1;
  new.state_json := coalesce(new.state_json, '{}'::jsonb);
  new.current_state := new.state_json;
  new.schema_version := 1;
  return new;
end;
$$;

drop trigger if exists workspaces_bump_version on public.workspaces;
create trigger workspaces_bump_version
  before update on public.workspaces
  for each row execute function public.bump_workspace_version();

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
    jsonb_build_object('label', new.label, 'version', new.version)
  );
  return new;
end;
$$;

drop trigger if exists workspace_snapshot_created_event on public.workspace_snapshots;
create trigger workspace_snapshot_created_event
  after insert on public.workspace_snapshots
  for each row execute function public.record_workspace_snapshot();

create or replace function public.restore_workspace_snapshot(p_snapshot_id uuid)
returns public.workspaces
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_workspace public.workspaces%rowtype;
  v_snapshot public.workspace_snapshots%rowtype;
begin
  if v_user_id is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  select * into v_snapshot
  from public.workspace_snapshots
  where id = p_snapshot_id and user_id = v_user_id;

  if not found then
    raise exception 'Snapshot not found.' using errcode = 'P0002';
  end if;

  update public.workspaces
  set state_json = v_snapshot.state_json,
      current_state = v_snapshot.state_json,
      schema_version = v_snapshot.schema_version
  where id = v_snapshot.workspace_id and user_id = v_user_id
  returning * into v_workspace;

  if not found then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;

  insert into public.recovery_events (
    user_id, workspace_id, snapshot_id, recovery_type, metadata
  )
  values (
    v_user_id,
    v_workspace.id,
    v_snapshot.id,
    'snapshot_restored',
    jsonb_build_object('label', v_snapshot.label, 'version', v_snapshot.version)
  );

  return v_workspace;
end;
$$;

revoke all on function public.restore_workspace_snapshot(uuid) from public, anon;
grant execute on function public.restore_workspace_snapshot(uuid) to authenticated;

commit;
