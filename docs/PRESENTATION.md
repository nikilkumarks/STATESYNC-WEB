# StateSync Web — Hackathon Presentation Structure

**Project:** StateSync Web — *Websites That Resume Themselves*  
**Problem ID:** `SNH-WD-01`  
**Target Format:** 14-slide technical pitch deck (~7–10 minutes + live demo)

---

## Slide 1: Project Introduction
- **Title:** StateSync Web — Websites That Resume Themselves (`SNH-WD-01`)
- **Tagline:** Offline-first operational state capture, deterministic recovery, and conflict-safe cross-device synchronization.
- **Core Promise:** Refreshing a tab, losing Wi-Fi, or switching from a laptop to a tablet should feel like a seamless continuation—never a restart.
- **Visual:** Clean hero screenshot of the StateSync Workspace Editor showing workflow steps, analytics widgets, notes, and sync status badge.

## Slide 2: Problem Statement
- Modern web apps treat **UI working context as disposable**:
  - Half-written notes, active filters, selected dashboard widgets, scroll position, and multi-step workflow progress vanish on a crash, refresh, or network drop.
  - Switching devices (Laptop → Tablet) forces users to manually re-find routes, re-apply filters, and reconstruct mental context.
  - Naive autosave fails when connectivity drops or when two devices edit concurrently—silently overwriting one device's work ("last-write-wins" data loss).

## Slide 3: Existing Limitations
- **Ephemeral Browser Memory:** React/Redux/Zustand state disappears on tab close or reload unless explicitly persisted.
- **Network-Dependent Saves:** Traditional cloud apps block or drop edits when `navigator.onLine` is false or upstream APIs time out.
- **Blind Overwrites Across Devices:** Timestamp-based "last-write-wins" fails under clock skew and silently discards concurrent offline edits.
- **Unsafe Action Replay:** Naive state replay can accidentally re-trigger destructive or external operations (publishing, payments, deletions) after recovery.

## Slide 4: Proposed Solution — StateSync Web
- **Full Operational State Capture (`schemaVersion: 2`):** Captures routes, active tabs/panels, selected widgets, component states, filters, search queries, scroll positions, unsaved notes, temporary calculations, workflow steps, and pending actions.
- **Local-First Durability:** Debounced atomic writes (650 ms) into IndexedDB (Dexie v4) with monotonic version guards and `pagehide`/`visibilitychange` flush.
- **Safe Workflow Reconstruction:** Preview exact elements before restoring; sensitive keys (`password`, `token`, etc.) stripped; irreversible actions (`publish`, `delete`, `payment`, `external_submission`) held in `requires_confirmation` and never auto-replayed.
- **Cross-Device Sync & 3-Way Merge:** Version + revision UUID optimistic concurrency in PostgreSQL, Realtime updates, and explicit conflict resolution.

## Slide 5: System Architecture
- **Three-Tier Resilient Architecture:**
  1. **Client Layer:** Next.js 16 App Router + Zustand + Dexie (IndexedDB v4) + Service Worker (`public/sw.js`).
  2. **Edge / Server Boundary:** Next.js Proxy (`src/proxy.ts`) + authenticated Server Actions (`auth.getUser()` + Zod validation).
  3. **Cloud Backend:** Supabase Auth + PostgreSQL (7 RLS-protected tables + atomic RPCs) + Supabase Realtime (`postgres_changes`).
- **Visual:** Embed the **System Architecture Diagram** from [docs/ARCHITECTURE.md](./ARCHITECTURE.md#1-system-architecture-diagram).

## Slide 6: State Reconstruction Mechanism
- **What Gets Captured:** `WorkspaceState` (`src/types/workspace.ts`) tracks 14 operational dimensions in JSON (`<= 250 KB`), versioned with `stateVersion` and `lastOperationId` UUIDs.
- **Security Sanitization:** `sanitize-state.ts` strips/rejects passwords, tokens, and secrets before persistence or snapshot creation.
- **Versioned Snapshot Restore:** `restore_workspace_snapshot(p_snapshot_id, p_expected_current_version)` advances `stateVersion` forward rather than moving backward, and rejects stale previews (`40001`).
- **Visual:** Embed **State Capture Lifecycle Diagram** + screenshot of the **Workflow Reconstructed** preview modal.

## Slide 7: Local Persistence & Offline Shell
- **IndexedDB Schema v4 (9 Stores):** Separates `workspaces`, `workspaceStates` sidecar, `snapshots`, `pendingOperations`, `recoveryMetadata`, `workspaceConflicts`, `devices`, `localDeviceMetadata`, and `recoveryEvents`.
- **Monotonic Write Protection:** Older `stateVersion` payloads cannot overwrite newer local records; interrupted sessions trigger `LocalRecoveryPrompt` on reload.
- **PWA Offline Shell (`public/sw.js`):** Network-first private route shell cache (`statesync-private-shell-v2`) warmed on navigation, hashed static asset cache (`statesync-assets-v1`), `/offline.html` fallback, and automatic private-cache clearing on sign-out.

## Slide 8: Cross-Device Synchronization
- **Idempotent Operation Queue:** Every local edit generates a stable UUID `operationId` plus `(baseVersion, baseRevisionId)` and `(parentRevisionId, currentRevisionId)` lineage.
- **PostgreSQL Atomic RPC (`apply_workspace_sync_operation`):** Locks both `sync_operations` and `workspaces` `FOR UPDATE`; replays with the same `operation_id` + payload are idempotent, while stale base revisions transition cleanly to `conflict`.
- **Realtime + Reconnect Recovery:** Subscribes to RLS-filtered `postgres_changes` on `public.workspaces`; ignores duplicate/older versions; retries failed uploads with exponential backoff capped at 5 minutes.
- **Visual:** Embed **Cross-Device Synchronization Sequence Diagram**.

## Slide 9: Conflict Resolution
- **Deterministic Three-Way Merge (`workspace-merge.ts`):** Compares `base` (ancestor) vs `local` vs `remote`—timestamps never decide the winner.
  - Non-overlapping object paths, tags/widget sets (`selectedComponents`, `filters.tags`), and `pendingActions` (keyed by `idempotencyKey`) merge automatically.
  - Same-field scalar edits, ordered arrays, and `deleted_vs_modified` tombstones are preserved in `workspace_conflicts`.
- **4 User Resolution Modes:** **Merge both** (when auto-mergeable), **Keep local**, **Use cloud**, or **Resolve manually** (editable JSON draft)—all atomically locked on the server so concurrent resolutions never overwrite blindly.
- **Visual:** Embed **Conflict Resolution Flowchart**.

## Slide 10: Live Offline & Cross-Device Demonstration
- **Quick Walkthrough Preview (16-step live script):**
  - Laptop A: Sign in → create dashboard → add widgets, notes, filters, workflow → go **Offline** → keep editing → refresh/reopen.
  - Tablet B: Sign in → recover synced cloud state → reconnect Laptop A → observe auto-sync / conflict resolution → converge on final reconstructed workspace.
- **Key Distinction Highlighted:** **Locally Recovered State** (instant IndexedDB + SW shell) vs **Remotely Synchronized State** (PostgreSQL + Realtime + 3-way merge).

## Slide 11: Technology Stack
- **Frontend:** Next.js 16.5 (App Router, Turbopack, Cache Components), React 19, TypeScript (`strict`), Tailwind CSS v4, shadcn/ui (Radix primitives), Lucide icons.
- **State & Local Persistence:** Zustand v5, Dexie.js v4 (IndexedDB), custom Service Worker + Web App Manifest.
- **Backend & Security:** Supabase Auth (`@supabase/ssr`), PostgreSQL with Row-Level Security (RLS) & PL/pgSQL RPCs, Supabase Realtime, Zod validation.
- **Testing & Quality:** Vitest, React Testing Library, `fake-indexeddb`, Playwright (Chromium production E2E).

## Slide 12: Testing and Results
- *Present only verified checks executed on the final codebase (do not extrapolate skipped or unrun checks):*
  - Static verification (`tsc --noEmit`, ESLint), unit/service test suites (auth callback security, persistence monotonic guards, 3-way merge, sync idempotency, Realtime reconnect), and production E2E recovery flow.
  - Note **representative local-state benchmark** metrics from `AUDIT-REPORT.md` (with explicit caveat that sync benchmark used simulated 75 ms RTT and live Supabase integration tests require a configured project).
  - Highlight security fix verified by regression tests: auth callback open-redirect hardening (`getSafeReturnPath`).

## Slide 13: Innovation and Differentiation
1. **Whole-Context Operational Capture** rather than just text autosave (widgets, filters, scroll, workflow step, calculations, pending actions).
2. **Safety-First Recovery:** Irreversible actions (`publish`, `delete`, `payment`, `external_submission`) are never silently replayed on recovery.
3. **True Revision-Lineage 3-Way Merge** with atomic `workspace_conflicts` locking instead of naive timestamp last-write-wins.
4. **Honest Connectivity & Mode Separation:** Distinguishes browser `navigator.onLine` from authenticated cloud probes, and clearly separates account-backed cloud mode from local demo mode.

## Slide 14: Future Scope
- **CRDT Text Merging (e.g., Yjs)** for character-level collaborative note editing within a single field.
- **Binary PNG PWA Icons (192x192 / 512x512)** and richer mobile install prompts.
- **End-to-End Payload Encryption** using user-derived keys before cloud sync for zero-knowledge workspaces.
- **Live Multi-User Presence & Cursor Indicators** layered atop existing Realtime channels.
- **Automated CI Live-Supabase & Service-Worker Matrix** across Safari, Firefox, and Chromium mobile profiles.
