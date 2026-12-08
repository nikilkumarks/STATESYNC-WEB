-- StateSync Web foundation schema
-- Apply with the Supabase CLI after linking a project:
--   supabase db push
-- RLS is mandatory for every user-owned table.

create extension if not exists "pgcrypto";

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  avatar_url text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.workspaces (
  id uuid primary key,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  name text not null,
  description text not null default '',
  schema_version integer not null default 1,
  current_state jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  origin_device_id uuid
);

create table if not exists public.devices (
  id uuid primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null,
  platform text not null,
  user_agent text not null default '',
  last_seen_at timestamptz not null default timezone('utc', now()),
  created_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.snapshots (
  id uuid primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  label text not null,
  schema_version integer not null default 1,
  payload jsonb not null,
  created_at timestamptz not null default timezone('utc', now()),
  created_by_device_id uuid references public.devices (id) on delete set null
);

create table if not exists public.sync_operations (
  id uuid primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  workspace_id uuid references public.workspaces (id) on delete cascade,
  device_id uuid references public.devices (id) on delete set null,
  operation_type text not null,
  status text not null,
  payload jsonb not null default '{}'::jsonb,
  error_message text,
  created_at timestamptz not null default timezone('utc', now()),
  applied_at timestamptz
);

create table if not exists public.recovery_events (
  id uuid primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  workspace_id uuid references public.workspaces (id) on delete cascade,
  snapshot_id uuid references public.snapshots (id) on delete set null,
  event_type text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now())
);

alter table public.workspaces
  add constraint workspaces_origin_device_fk
  foreign key (origin_device_id) references public.devices (id) on delete set null;

create index if not exists workspaces_owner_id_idx on public.workspaces (owner_id);
create index if not exists workspaces_updated_at_idx on public.workspaces (updated_at desc);
create index if not exists snapshots_workspace_id_created_at_idx on public.snapshots (workspace_id, created_at desc);
create index if not exists snapshots_owner_id_idx on public.snapshots (owner_id);
create index if not exists devices_user_id_idx on public.devices (user_id);
create index if not exists sync_operations_user_status_idx on public.sync_operations (user_id, status);
create index if not exists sync_operations_workspace_id_idx on public.sync_operations (workspace_id);
create index if not exists recovery_events_user_created_at_idx on public.recovery_events (user_id, created_at desc);
create index if not exists recovery_events_workspace_id_idx on public.recovery_events (workspace_id);

alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.snapshots enable row level security;
alter table public.devices enable row level security;
alter table public.sync_operations enable row level security;
alter table public.recovery_events enable row level security;

create policy "profiles_select_own"
  on public.profiles for select
  using (id = auth.uid());

create policy "profiles_insert_own"
  on public.profiles for insert
  with check (id = auth.uid());

create policy "profiles_update_own"
  on public.profiles for update
  using (id = auth.uid())
  with check (id = auth.uid());

create policy "workspaces_owner_all"
  on public.workspaces for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

create policy "snapshots_owner_all"
  on public.snapshots for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

create policy "devices_owner_all"
  on public.devices for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create policy "sync_operations_owner_all"
  on public.sync_operations for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create policy "recovery_events_owner_all"
  on public.recovery_events for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name, avatar_url)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'display_name', split_part(new.email, '@', 1)),
    new.raw_user_meta_data ->> 'avatar_url'
  );
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = timezone('utc', now());
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists workspaces_set_updated_at on public.workspaces;
create trigger workspaces_set_updated_at
  before update on public.workspaces
  for each row execute function public.set_updated_at();
