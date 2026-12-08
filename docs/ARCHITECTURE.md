# StateSync Web Architecture & Technical Diagrams

**Project:** StateSync Web — *Websites That Resume Themselves*  
**Problem ID:** `SNH-WD-01`

This document provides the complete technical architecture and Mermaid diagrams for StateSync Web, reflecting the implemented Next.js App Router frontend, Dexie/IndexedDB local persistence layer, Service Worker offline shell cache, and Supabase PostgreSQL + Realtime backend.

---

## 1. System Architecture Diagram

```mermaid
flowchart TB
  subgraph Client["Browser Client (Laptop A / Tablet B)"]
    UI["Next.js 16 App Router UI<br/>(WorkspaceEditor, Dashboard, Recovery, Devices, Settings)"]
    Store["Zustand Runtime Stores<br/>(workspace-store, session-store, sync-store, ui-store)"]
    Capture["State Capture & Validation<br/>(workspace-state.ts, sanitize-state.ts, Zod schemas)"]
    LocalPersist["Local Persistence Service<br/>(workspace-persistence.ts, local-workspace-persistence.ts)"]
    IDB[("IndexedDB via Dexie v4<br/>9 Object Stores")]
    SyncEngine["Sync Engine & 3-Way Merge<br/>(sync-engine.ts, workspace-merge.ts, local-queue.ts)"]
    Realtime["Realtime Controller<br/>(realtime-sync.ts)"]
    SW["Service Worker (public/sw.js)<br/>Shell, Asset & Private Route Shell Caches"]
  end

  subgraph Edge["Vercel Edge & Next.js Server Runtime"]
    Proxy["Next.js 16 Proxy (src/proxy.ts)<br/>Session Cookie Refresh & Route Protection"]
    ServerActions["Server Actions (src/app/actions/cloud-data.ts)<br/>auth.getUser() + Zod Validation"]
    AuthCallback["Auth Callback (/auth/callback)<br/>PKCE Code Exchange & Safe Return Path"]
  end

  subgraph Supabase["Supabase Cloud Backend"]
    SupaAuth["Supabase Auth<br/>(Email/Password, Session JWT)"]
    PG[("Supabase PostgreSQL + RLS<br/>7 Tables & Atomic RPC Functions")]
    SupaRT["Supabase Realtime<br/>(postgres_changes on public.workspaces)"]
  end

  UI --> Store
  Store --> Capture
  Capture --> LocalPersist
  LocalPersist --> IDB
  LocalPersist -->|"statesync:sync-queued"| SyncEngine
  SyncEngine --> IDB
  SyncEngine -->|"Authenticated RPC / Queries"| ServerActions
  UI -->|"SSR / RSC Requests"| Proxy
  Proxy --> SupaAuth
  AuthCallback --> SupaAuth
  ServerActions --> SupaAuth
  ServerActions --> PG
  PG -->|"WAL Replication"| SupaRT
  SupaRT -->|"Filtered by user_id"| Realtime
  Realtime --> SyncEngine
  SW -.->|"Caches HTML Shells & /_next/static"| UI
  SW -.->|"Background Sync Wake-Up"| SyncEngine
```

---

## 2. State Capture Lifecycle Diagram

State capture distinguishes **meaningful operational state** (notes, selected widgets, widget states, filters, search queries, workflow progress, scroll positions, temporary calculations, pending actions) from sensitive credentials (`password`, `token`, `secret`, etc.), which are stripped/rejected by `sanitize-state.ts`.

```mermaid
stateDiagram-v2
  [*] --> Hydrated: Load from Supabase or IndexedDB (schema v2)
  Hydrated --> Capturing: User edits notes, widgets, filters, tab, scroll, or workflow
  Capturing --> Debouncing: Zustand store updates (isDirty = true, stateVersion + 1)
  Debouncing --> Sanitizing: 650 ms debounce elapsed OR pagehide / visibilitychange
  Sanitizing --> Validating: Strip sensitive keys (sanitize-state.ts)
  Validating --> LocalTransaction: Zod schema & 250 KB size validation passes

  state LocalTransaction {
    [*] --> MonotonicCheck: Compare incoming stateVersion vs workspaceStates record
    MonotonicCheck --> RejectStale: Incoming version < stored version
    MonotonicCheck --> AtomicWrite: Version valid -> write workspaces + workspaceStates + recoveryMetadata
    AtomicWrite --> QueueSyncOp: If Supabase configured & account user -> enqueue pendingOperations
  }

  LocalTransaction --> SyncPending: Local persistence confirmed
  SyncPending --> CloudSyncing: Auto-sync online or manual Sync now
  SyncPending --> OfflineQueued: Browser offline or cloud unreachable
  OfflineQueued --> CloudSyncing: Connectivity restored
  CloudSyncing --> Synced: apply_workspace_sync_operation returns applied (isDirty = false)
  CloudSyncing --> ConflictPreserved: Version/revision mismatch -> record_workspace_conflict
  Synced --> Capturing: Further user interaction
```

---

## 3. Cross-Device Synchronization Sequence Diagram

Every cloud mutation is assigned a stable UUID (`operationId`) stored in IndexedDB before network transmission. The PostgreSQL RPC `apply_workspace_sync_operation` enforces idempotency and optimistic concurrency using both `current_version` and `current_revision_id`.

```mermaid
sequenceDiagram
  autonumber
  actor UserA as User on Laptop A
  participant AppA as Laptop A (Sync Engine + IDB)
  participant Action as Next.js Server Action
  participant DB as Supabase PostgreSQL (RPC + RLS)
  participant RT as Supabase Realtime
  participant AppB as Tablet B (Sync Engine + IDB)

  UserA->>AppA: Edit workspace notes / widgets / workflow
  AppA->>AppA: Debounce (650 ms) & persist to IndexedDB
  AppA->>AppA: Enqueue SyncOperation (UUID operation_id, base_version, base_revision_id)

  AppA->>Action: applyCloudSyncOperationAction(operation)
  Action->>Action: Verify user via supabase.auth.getUser() & Zod schema
  Action->>DB: RPC apply_workspace_sync_operation(...)
  DB->>DB: Lock sync_operations & workspaces row FOR UPDATE
  alt Version & revision match cloud state
    DB->>DB: Update workspaces (version + 1, new current_revision_id)
    DB->>DB: Mark sync_operations status = "applied"
    DB-->>Action: outcome = "applied", updated workspace row
    Action-->>AppA: Return applied workspace
    AppA->>AppA: Mark operation applied & update local baseState/isDirty=false
    DB-->>RT: Broadcast INSERT/UPDATE on public.workspaces
    RT-->>AppB: postgres_changes event (workspaceId, current_version)
    AppB->>Action: listCloudWorkspacesAction()
    Action-->>AppB: Latest workspace state & revision
    AppB->>AppB: receiveCloudWorkspace() updates IDB & Zustand UI
  else Cloud version or revision changed concurrently
    DB->>DB: Mark sync_operations status = "conflict"
    DB-->>Action: outcome = "conflict", latest cloud workspace
    Action-->>AppA: Return conflict + remote workspace
    AppA->>AppA: Trigger deterministic 3-way merge & record conflict
  end
```

---

## 4. Conflict Resolution Flowchart

StateSync uses deterministic three-way merge (`src/services/workspace-merge.ts`) comparing `base` (last synchronized ancestor), `local` (offline branch), and `remote` (cloud branch). Timestamps are displayed for user context only and never determine which branch wins.

```mermaid
flowchart TD
  Start(["Sync RPC returns outcome = 'conflict'"]) --> HasBase{"Is base revision<br/>snapshot available?"}
  HasBase -- "No" --> ManualRequired["Create unresolved conflict record<br/>Require explicit user decision"]
  HasBase -- "Yes" --> CheckDelete{"Deleted on one side<br/>and modified on other?"}
  CheckDelete -- "Yes" --> DeletedConflict["Preserve both branches<br/>Flag 'deleted_vs_modified' conflict"]
  CheckDelete -- "No" --> ThreeWay["Run deterministic 3-way merge<br/>(Objects recursive, Tag/Widget sets merged,<br/>PendingActions merged by idempotencyKey)"]

  ThreeWay --> ScalarConflicts{"Any same-field scalar<br/>or ordered-array conflicts?"}
  ScalarConflicts -- "No (Auto-mergeable)" --> AutoMerge["Apply merged workspace locally<br/>Queue new operation against remote revision"]
  AutoMerge --> Reupload["Retry apply_workspace_sync_operation<br/>with remote base_version & base_revision_id"]

  ScalarConflicts -- "Yes" --> RecordCloud["Call record_workspace_conflict RPC<br/>Store base/local/remote snapshots in workspace_conflicts"]
  ManualRequired --> RecordCloud
  DeletedConflict --> RecordCloud

  RecordCloud --> UserChoice["User reviews Conflict Card in<br/>Settings -> Cross-device synchronization"]
  UserChoice --> Choice{"User selects resolution"}
  Choice -- "Keep local" --> ApplyChoice["Queue resolution operation<br/>(choice = 'keep_local')"]
  Choice -- "Use cloud" --> ApplyChoice2["Queue resolution operation<br/>(choice = 'accept_remote')"]
  Choice -- "Merge both" --> ApplyChoice3["Queue merged resolution<br/>(choice = 'merge')"]
  Choice -- "Resolve manually" --> ApplyChoice4["Edit JSON draft & queue<br/>(choice = 'manual')"]

  ApplyChoice & ApplyChoice2 & ApplyChoice3 & ApplyChoice4 --> LockRPC["RPC locks workspace_conflicts FOR UPDATE<br/>& checks cloud revision"]
  LockRPC --> Resolved{"Cloud revision<br/>still matches?"}
  Resolved -- "Yes" --> Done(["Conflict marked 'resolved';<br/>all devices converge via Realtime"])
  Resolved -- "No (Concurrent edit)" --> Superseded["Mark old conflict 'superseded'<br/>Create new conflict preserving both branches"]
```

---

## 5. Offline-to-Online Recovery Flowchart

```mermaid
flowchart TD
  Start(["User opens or reloads route"]) --> OnlineCheck{"Browser online &<br/>cloud reachable?"}
  OnlineCheck -- "Offline" --> SWServe["Service Worker serves cached<br/>Private Route Shell or /offline.html"]
  SWServe --> HydrateLocal["Client hydrates user from offline cache<br/>and reads workspaces from IndexedDB"]
  HydrateLocal --> InterruptedCheck{"Interrupted session found<br/>in recoveryMetadata?"}
  InterruptedCheck -- "Yes" --> ShowPrompt["Show LocalRecoveryPrompt<br/>(Review & restore or Dismiss)"]
  InterruptedCheck -- "No" --> EditOffline["User edits notes, widgets, filters, workflow"]
  ShowPrompt --> EditOffline

  EditOffline --> PersistIDB["Persist state to IndexedDB +<br/>enqueue SyncOperation (queued_local)"]
  PersistIDB --> RegisterBG["Register Background Sync tag<br/>(if supported) + attach online/visibility listeners"]
  RegisterBG --> WaitNet(["Wait for network restoration"])

  WaitNet --> OnlineEvent["online / visibilitychange / SW sync event fires"]
  OnlineEvent --> AuthProbe["Authenticated cloud probe<br/>(checkCloudAvailabilityAction)"]
  AuthProbe -- "Fails / Session expired" --> Backoff["Exponential backoff retry<br/>(capped at 5 minutes); local data preserved"]
  Backoff --> WaitNet

  AuthProbe -- "Available" --> AutoSyncOn{"Auto-sync enabled<br/>in preferences?"}
  AutoSyncOn -- "No" --> MarkAvailable["Header shows Cloud available;<br/>user triggers Sync now manually"]
  AutoSyncOn -- "Yes" --> PullAndPush["Pull cloud workspaces -> 3-way merge if needed -> Upload queued operations"]
  MarkAvailable --> PullAndPush

  PullAndPush --> Outcome{"All operations<br/>applied?"}
  Outcome -- "Yes" --> CleanSynced(["Sync status = synced; Device last_sync_at updated"])
  Outcome -- "Conflicts exist" --> NotifyConflict(["Status = conflict; User resolves in Settings"])
```

---

## 6. Database Relationship Diagram

### 6.1 Cloud Schema (Supabase PostgreSQL with Row-Level Security)

All seven public tables enforce `ENABLE ROW LEVEL SECURITY` scoped to `auth.uid()`.

```mermaid
erDiagram
  AUTH_USERS ||--|| PROFILES : "triggers handle_auth_user_profile"
  PROFILES ||--o{ WORKSPACES : "owns (user_id)"
  PROFILES ||--o{ DEVICES : "registers (user_id)"
  PROFILES ||--o{ WORKSPACE_SNAPSHOTS : "owns (user_id)"
  PROFILES ||--o{ SYNC_OPERATIONS : "initiates (user_id)"
  PROFILES ||--o{ RECOVERY_EVENTS : "logs (user_id)"
  AUTH_USERS ||--o{ WORKSPACE_CONFLICTS : "owns (user_id)"

  DEVICES ||--o{ WORKSPACES : "origin_device_id"
  DEVICES ||--o{ WORKSPACE_SNAPSHOTS : "device_id"
  DEVICES ||--o{ SYNC_OPERATIONS : "device_id"

  WORKSPACES ||--o{ WORKSPACE_SNAPSHOTS : "has snapshots"
  WORKSPACES ||--o{ SYNC_OPERATIONS : "mutated by"
  WORKSPACES ||--o{ RECOVERY_EVENTS : "audited in"
  WORKSPACES ||--o{ WORKSPACE_CONFLICTS : "has conflicts"
  WORKSPACE_SNAPSHOTS ||--o{ RECOVERY_EVENTS : "referenced by"

  PROFILES {
    uuid id PK
    text full_name
    text email
    text display_name
    text avatar_url
    timestamptz created_at
    timestamptz updated_at
  }

  WORKSPACES {
    uuid id PK
    uuid user_id FK
    text title
    text description
    integer current_version
    uuid current_revision_id
    uuid parent_revision_id
    integer schema_version
    jsonb state_json
    uuid origin_device_id FK
    timestamptz deleted_at
    timestamptz created_at
    timestamptz updated_at
  }

  WORKSPACE_SNAPSHOTS {
    uuid id PK
    uuid workspace_id FK
    uuid user_id FK
    integer version
    integer schema_version
    jsonb state_json
    uuid device_id FK
    text label
    text snapshot_type
    timestamptz created_at
  }

  DEVICES {
    uuid id PK
    uuid user_id FK
    text device_name
    text device_type
    text user_agent
    timestamptz last_active_at
    timestamptz last_sync_at
    timestamptz created_at
  }

  SYNC_OPERATIONS {
    uuid id PK
    uuid operation_id UK
    uuid user_id FK
    uuid workspace_id FK
    uuid device_id FK
    text operation_type
    text status
    integer base_version
    uuid base_revision_id
    integer result_version
    uuid result_revision_id
    uuid resolution_of
    text resolution_choice
    jsonb payload
    text error_message
    timestamptz created_at
    timestamptz completed_at
  }

  WORKSPACE_CONFLICTS {
    uuid id PK
    uuid workspace_id FK
    uuid user_id FK
    integer base_version
    uuid base_revision_id
    integer local_version
    uuid local_revision_id
    integer remote_version
    uuid remote_revision_id
    jsonb base_snapshot
    jsonb local_snapshot
    jsonb remote_snapshot
    jsonb changed_fields
    uuid local_device_id
    uuid remote_device_id
    uuid[] operation_ids
    text status
    text resolution_choice
    uuid resolution_operation_id
    uuid resolution_revision_id
    timestamptz detected_at
    timestamptz resolved_at
  }

  RECOVERY_EVENTS {
    uuid id PK
    uuid user_id FK
    uuid workspace_id FK
    uuid snapshot_id FK
    text recovery_type
    jsonb metadata
    timestamptz created_at
  }
```

### 6.2 Browser-Local Schema (Dexie / IndexedDB v4)

In the browser, `StateSyncDatabase` (`src/lib/persistence/db.ts`) maintains 9 IndexedDB object stores for offline-first durability:
- `workspaces` — Active workspace records, cloud version/revision pointers, and `baseState` ancestor for 3-way merge.
- `workspaceStates` — Versioned operational state sidecar for monotonic write protection.
- `snapshots` — Deduplicated local manual and automatic recovery snapshots.
- `devices` & `localDeviceMetadata` — Current and known device records.
- `pendingOperations` — Durable UUID-keyed mutation queue with retry backoff counters (`attemptCount`, `nextAttemptAt`).
- `recoveryMetadata` — Active/interrupted browser session tracking for `LocalRecoveryPrompt`.
- `recoveryEvents` — Local activity timeline.
- `workspaceConflicts` — Preserved unresolved/resolved three-way conflict records.
