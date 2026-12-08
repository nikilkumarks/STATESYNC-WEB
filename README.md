# StateSync Web

**Websites That Resume Themselves** · Problem ID: **`SNH-WD-01`**

StateSync Web is an offline-first operational state capture, deterministic workflow reconstruction, and conflict-safe cross-device synchronization platform built with Next.js App Router, IndexedDB (Dexie), Service Workers, and Supabase (Auth, PostgreSQL with RLS, and Realtime).

---

## Table of Contents

- [Project Overview](#project-overview)
- [Problem Statement](#problem-statement)
- [Key Features](#key-features)
- [Architecture](#architecture)
- [Technology Stack](#technology-stack)
- [Database Schema](#database-schema)
- [Local Installation](#local-installation)
- [Environment Setup](#environment-setup)
- [Deployment Instructions](#deployment-instructions)
- [Screenshots](#screenshots)
- [Demo Instructions](#demo-instructions)
- [Testing & Benchmarks](#testing--benchmarks)
- [Known Limitations](#known-limitations)
- [Documentation Index](#documentation-index)
- [License](#license)

---

## Project Overview

Modern web applications lose valuable working context whenever a browser tab refreshes, crashes, loses internet connectivity, or when a user moves from a laptop to a tablet. StateSync Web captures the full operational state of an active workspace—not just saved form fields, but unsaved notes, selected dashboard widgets, widget configurations, search queries, filters, scroll positions, temporary calculations, workflow step progress, and pending actions—persists it atomically in browser storage, and synchronizes it safely across devices via Supabase.

When Supabase environment variables are absent, StateSync runs in a clearly labelled **browser-local demo mode** using IndexedDB without fabricating cloud users or pretending local data is cloud-backed.

---

## Problem Statement

Users performing multi-step analytical or operational work in browsers face three recurring failures:

1. **Context Loss on Refresh / Crash:** Unsaved edits, active tabs, filter combinations, and workflow stages disappear when a session is interrupted.
2. **Offline Fragility:** Dropping connectivity stalls saves or silently discards edits made while offline.
3. **Cross-Device Friction & Overwrites:** Switching from one device to another fails to reconstruct in-progress context, and naive timestamp-based "last-write-wins" syncing silently overwrites concurrent edits.

---

## Key Features

- **Comprehensive Operational State Capture (`schemaVersion: 2`):** Captures routes, active tabs/panels, selected widgets, component states, filters, search queries, scroll positions, unsaved notes, temporary calculations, 6-step analytics workflow progress, and pending actions.
- **Offline-First Local Persistence (Dexie / IndexedDB v4):** Debounced (650 ms) atomic writes with monotonic version guards (`workspaceStates` sidecar), `pagehide`/`visibilitychange` flush, and browser storage quota reporting.
- **PWA & Offline Route Shell Caching (`public/sw.js`):** Network-first caching for public and visited private route shells (`/dashboard`, `/workspace/*`, `/recovery`, `/devices`, `/settings`), bounded static asset caching, `/offline.html` fallback, and Background Sync wake-up where supported. Private shell caches are cleared automatically on sign-out.
- **Safe Workflow & Snapshot Reconstruction:** Manual and automatic recovery snapshots with retention cleanup, side-by-side snapshot comparison, exact state-element previews before restoring, version-checked restoration (`restore_workspace_snapshot`), and credential sanitization (`sanitize-state.ts`).
- **Irreversible Action Guardrails:** Pending actions of type `publish`, `delete`, `payment`, and `external_submission` are held in `requires_confirmation` on recovery and are never auto-replayed.
- **Idempotent Cross-Device Sync & Deterministic 3-Way Merge:** Every queued mutation uses a UUID `operation_id` and `(base_version, base_revision_id)` lineage checked by `apply_workspace_sync_operation` in PostgreSQL. Non-overlapping edits auto-merge; scalar, ordered-array, and tombstone (`deleted_at`) conflicts are preserved in `workspace_conflicts` for explicit resolution (**Merge both**, **Keep local**, **Use cloud**, or **Resolve manually**).
- **Supabase Realtime & Device Registry:** Authenticated `postgres_changes` subscriptions keep signed-in devices updated in real time; `/devices` tracks per-device last-active and last-sync timestamps, snapshots, and activity history.

---

## Architecture

StateSync Web separates local durability from cloud synchronization so the browser remains the immediate source of truth offline while PostgreSQL acts as the revision-checked cross-device authority online:

- **Client Runtime:** Next.js 16 App Router (`src/app/`), Zustand stores (`src/stores/`), state capture & 3-way merge (`src/services/`), Dexie/IndexedDB v4 (`src/lib/persistence/`), and Service Worker (`public/sw.js`).
- **Server & Auth Boundary:** Next.js 16 Proxy (`src/proxy.ts`), authenticated Server Actions (`src/app/actions/cloud-data.ts`) verifying `supabase.auth.getUser()` and Zod schemas, and PKCE `/auth/callback` with open-redirect hardening.
- **Cloud Persistence & Sync:** Supabase Auth, 7 RLS-protected PostgreSQL tables, atomic PL/pgSQL RPCs, and Supabase Realtime (`supabase_realtime` publication on `public.workspaces`).

Full Mermaid diagrams (System Architecture, State Capture Lifecycle, Cross-Device Sync Sequence, Conflict Resolution Flowchart, Offline-to-Online Recovery Flowchart, and Database ERD) are in **[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)**.

---

## Technology Stack

| Layer | Technology |
| --- | --- |
| Framework | Next.js 16.5 (App Router, Turbopack, Cache Components, Partial Prefetching) |
| Language & UI | React 19, TypeScript (`strict`), Tailwind CSS v4, shadcn/ui (Radix UI), Lucide Icons, Sonner |
| Client State | Zustand v5 |
| Local Storage | Dexie.js v4 (IndexedDB schema v4 across 9 object stores) |
| Offline / PWA | Custom Service Worker (`public/sw.js`), Web App Manifest (`src/app/manifest.ts`), `/offline.html` |
| Backend & Auth | Supabase Auth (`@supabase/ssr`, `@supabase/supabase-js`), PostgreSQL, Supabase Realtime |
| Validation | Zod v4 |
| Testing | Vitest, React Testing Library, `fake-indexeddb`, Playwright (Chromium) |

---

## Database Schema

### Cloud Tables (Supabase PostgreSQL, RLS Enabled)

All 7 migrations live in `supabase/migrations/` (`20251204120000` through `20261204210000`):

| Table | Purpose |
| --- | --- |
| `public.profiles` | User display name & email synced from `auth.users` |
| `public.workspaces` | Active workspace metadata, `state_json`, `current_version`, `current_revision_id`, `parent_revision_id`, `deleted_at` tombstone |
| `public.workspace_snapshots` | Manual & automatic point-in-time recovery snapshots (`version`, `snapshot_type`) |
| `public.devices` | Registered account devices (`device_name`, `device_type`, `last_active_at`, `last_sync_at`) |
| `public.sync_operations` | Idempotent sync log keyed by `operation_id` with `base_version` / `base_revision_id` and `result_version` / `result_revision_id` |
| `public.workspace_conflicts` | Preserved `base`/`local`/`remote` snapshots, `changed_fields`, and locked resolution decision |
| `public.recovery_events` | Audit trail for snapshots, restores, conflicts, and device lifecycle triggers |

### Browser-Local Stores (Dexie / IndexedDB v4)

`StateSyncDatabase` (`src/lib/persistence/db.ts`) stores `workspaces`, `workspaceStates`, `snapshots`, `devices`, `pendingOperations`, `localDeviceMetadata`, `recoveryEvents`, `recoveryMetadata`, and `workspaceConflicts`.

See the full Entity-Relationship Diagram in **[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md#6-database-relationship-diagram)**.

---

## Local Installation

### Prerequisites
- Node.js 20+ and npm
- Optional: Supabase account or Supabase CLI (`npx supabase start`) for cloud authentication and multi-device sync

### Steps

```bash
git clone <YOUR_GITHUB_REPO_URL>
cd statesync-web
npm install
```

Copy `.env.example` to `.env.local`:

```bash
# Windows (PowerShell / CMD)
copy .env.example .env.local

# macOS / Linux
cp .env.example .env.local
```

Start the development server:

```bash
npm run dev
```

Open `http://localhost:3000`. Leave Supabase variables empty in `.env.local` to explore in clearly labelled local demo mode, or configure Supabase below for full cross-device sync.

---

## Environment Setup

See [.env.example](./.env.example):

```dotenv
# Public client configuration (safe to expose in the browser)
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
NEXT_PUBLIC_APP_URL=http://localhost:3000

# Server-only (never prefix with NEXT_PUBLIC_ and never import in Client Components)
SUPABASE_SERVICE_ROLE_KEY=
```

### Applying Migrations to Supabase

```bash
npx supabase login
npx supabase link --project-ref YOUR_PROJECT_REF
npx supabase db push
```

In the Supabase Dashboard:
1. **Authentication → Providers:** Enable Email/Password sign-up (configure SMTP if email confirmations are enabled).
2. **Authentication → URL Configuration:** Set **Site URL** and add `<your-app-origin>/auth/callback` to **Redirect URLs**.
3. **Database → Replication:** Confirm Realtime is enabled and `public.workspaces` is in `supabase_realtime`.

---

## Deployment Instructions

Complete Vercel + Supabase production instructions, security header configuration, HTTPS requirements, and pre-submission checks are documented in **[docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md)**.

Summary for Vercel:
1. Push repository to GitHub (verify `.env.local` is not tracked).
2. Import project in Vercel (Framework: Next.js, Build Command: `npm run build`).
3. Set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `NEXT_PUBLIC_APP_URL` (`https://<your-domain>.vercel.app`) in Vercel Environment Variables.
4. Add `https://<your-domain>.vercel.app/auth/callback` to Supabase Auth Redirect URLs and update Site URL.
5. Deploy and verify HTTPS, Service Worker registration, Auth callback flow, and cross-device sync.

---

## Screenshots

*Screenshots are not yet checked into the repository. Once deployed to Vercel + Supabase, capture and store screenshots under `docs/screenshots/` and link them here:*
- `docs/screenshots/dashboard.png` — Workspaces overview & device summary
- `docs/screenshots/workspace-editor.png` — Analytics widgets, notes, filters & 6-step workflow
- `docs/screenshots/offline-recovery.png` — Offline status & `Unfinished work found` local recovery prompt
- `docs/screenshots/conflict-resolution.png` — Three-way merge conflict comparison card

---

## Demo Instructions

Follow the full 16-step **Laptop A + Tablet B** demonstration script in **[docs/LIVE-DEMO-SCRIPT.md](./docs/LIVE-DEMO-SCRIPT.md)** to demonstrate:
1. Authenticated workspace creation, widget selection, notes, filters, and workflow progression.
2. Offline editing, browser refresh recovery from **local IndexedDB + Service Worker shell cache**, and explicit distinction from **remotely synchronized cloud state**.
3. Cross-device state recovery on Tablet B, automatic reconnection sync from Laptop A, and live conflict resolution (`Merge both`, `Keep local`, `Use cloud`, or `Resolve manually`).

---

## Testing & Benchmarks

| Command | Purpose |
| --- | --- |
| `npm run lint` | ESLint (`eslint-config-next`) |
| `npm run typecheck` | TypeScript strict type checking (`tsc --noEmit`) |
| `npm test` | Vitest unit & service tests (`fake-indexeddb`, React Testing Library) |
| `npm run test:integration` | Optional live Supabase Auth, RLS, and RPC concurrency tests |
| `npm run test:performance` | Representative local-state benchmark |
| `npm run test:e2e` | Production build + Chromium Playwright recovery E2E test |
| `npm run build` | Next.js production build |

See [AUDIT-REPORT.md](./AUDIT-REPORT.md) and [docs/FINAL-REPORT.md](./docs/FINAL-REPORT.md) for verified test outcomes and exact scope notes.

---

## Known Limitations

- **Live Supabase Integration & Multi-Device E2E:** Requires a provisioned Supabase project with two test accounts (`npm run test:integration`); without credentials, the integration suite skips cleanly.
- **Playwright Service Worker Restriction:** `playwright.config.ts` disables service workers (`serviceWorkers: "block"`), so offline full-page route-shell reloads must be verified manually over HTTPS (or `localhost`) in a standard browser session.
- **Browser API Variance:** Service Worker Background Sync (`ServiceWorkerRegistration.sync`) is not supported across all browsers/OSes (Safari/iOS); foreground `online`, `focus`, and `visibilitychange` listeners act as the fallback.
- **PWA Raster Icons:** Only `public/icon.svg` is currently bundled; add `192x192` and `512x512` PNG icons if store-grade install artwork is needed.
- **Text Field Merging:** Three-way merge operates at the field/object/set level rather than character-level CRDT merging inside `unsavedContent.document`; concurrent edits to the exact same note create an explicit conflict card rather than silently merging lines.

---

## Documentation Index

- **[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)** — System architecture & 6 Mermaid diagrams
- **[docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md)** — Vercel + Supabase production deployment runbook
- **[docs/PRESENTATION.md](./docs/PRESENTATION.md)** — 14-slide hackathon pitch deck structure
- **[docs/LIVE-DEMO-SCRIPT.md](./docs/LIVE-DEMO-SCRIPT.md)** — 16-step live multi-device & offline demo script
- **[docs/FINAL-REPORT.md](./docs/FINAL-REPORT.md)** — Honest submission report & verification ledger
- **[AUDIT-REPORT.md](./AUDIT-REPORT.md)** — Security review & representative performance measurements

---

## License

No `LICENSE` file has been added yet. Add a license (such as MIT or Apache-2.0) once chosen by the team before public release.
