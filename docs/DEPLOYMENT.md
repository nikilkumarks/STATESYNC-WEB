# StateSync Web — Production Deployment Guide (Vercel + Supabase)

**Problem ID:** `SNH-WD-01`

This runbook covers every step required to deploy StateSync Web to production on **Vercel** backed by **Supabase** (Auth, PostgreSQL with RLS, and Realtime).

---

## 1. Supabase Production Configuration

### 1.1 Create Production Project
1. Create a new project in the [Supabase Dashboard](https://supabase.com/dashboard).
2. Note the **Project Reference ID**, **Project URL** (`https://<project-ref>.supabase.co`), and **Anon / Publishable Key** from **Project Settings → API**.
3. Keep the `service_role` key strictly secret; StateSync Web's runtime executes all user reads and writes through verified user sessions and PostgreSQL Row-Level Security (RLS).

### 1.2 Apply All Database Migrations (in order)
Link your local repository and push all 7 SQL migrations under `supabase/migrations/`:

```bash
npx supabase login
npx supabase link --project-ref <YOUR_PROJECT_REF>
npx supabase db push
```

Migrations applied:
1. `20251204120000_init_statesync.sql` — Foundation tables, indexes, RLS policies, `handle_new_user`, `updated_at` triggers.
2. `20261204170000_persistent_user_data.sql` — `workspace_snapshots`, column grants, `bump_workspace_version`, `record_workspace_snapshot`, initial `restore_workspace_snapshot`.
3. `20261204180000_workspace_state_v2.sql` — Schema version 2 migration and version-bump trigger update.
4. `20261204190000_cross_device_sync.sql` — `apply_workspace_sync_operation` RPC, `base_version` / `result_version`, `supabase_realtime` publication for `public.workspaces`.
5. `20261204194700_workspace_conflicts.sql` — `workspace_conflicts` table with RLS, `current_revision_id` / `parent_revision_id` / `deleted_at`, `record_workspace_conflict` RPC, revision-checked sync RPC.
6. `20261204203000_safe_workflow_snapshot_restore.sql` — Version-guarded `restore_workspace_snapshot(uuid, integer)` RPC.
7. `20261204210000_device_recovery_activity.sql` — Snapshot type metadata, device lifecycle triggers (`device_connected`, `device_renamed`, `device_disconnected`), `cleanup_workspace_snapshots` RPC, conflict-event idempotency index.

### 1.3 Verify Row-Level Security (RLS)
Confirm in **Supabase Dashboard → Table Editor / Authentication → Policies** that RLS is enabled on all 7 tables:
- `public.profiles` (`id = auth.uid()`)
- `public.workspaces` (`user_id = auth.uid()`)
- `public.workspace_snapshots` (`user_id = auth.uid()`)
- `public.devices` (`user_id = auth.uid()`)
- `public.sync_operations` (`user_id = auth.uid()`)
- `public.recovery_events` (`user_id = auth.uid()`)
- `public.workspace_conflicts` (`user_id = auth.uid()`)

And confirm `anon` has no table privileges while `authenticated` cannot invoke RPCs without a valid `auth.uid()`.

### 1.4 Enable Realtime Replication
1. Navigate to **Database → Replication** (or **Publications**).
2. Confirm `public.workspaces` is included in the `supabase_realtime` publication (added by migration `20261204190000_cross_device_sync.sql`).
3. Ensure Realtime is enabled for the project.

### 1.5 Authentication & Redirect URLs
In **Authentication → Providers → Email**:
- Enable **Email** provider.
- For email confirmations and password recovery in production, configure **Custom SMTP** in **Project Settings → Authentication → SMTP Settings** (recommended to avoid Supabase's default rate limits).

In **Authentication → URL Configuration**:
- **Site URL:** `https://<your-vercel-domain>.vercel.app`
- **Redirect URLs (Allowlist):**
  - `https://<your-vercel-domain>.vercel.app/auth/callback`
  - `https://<your-vercel-domain>.vercel.app/auth/callback?*`
  - `https://<your-custom-domain>/auth/callback` (if using a custom domain)
  - Optional preview wildcard if testing Vercel previews: `https://*-<your-team>.vercel.app/auth/callback`
- **Do not** leave `http://localhost:3000` as the production Site URL.

---

## 2. Vercel Deployment Configuration

### 2.1 Import Repository
1. Push the repository to GitHub (ensure `.env.local` is never committed; `.gitignore` blocks `.env*` except `.env.example`).
2. In **Vercel Dashboard → Add New → Project**, import the GitHub repository.
3. Framework Preset: **Next.js** (automatically detected).
4. Build Command: `npm run build` | Install Command: `npm install`.

### 2.2 Environment Variables (Vercel Project Settings)
Configure for **Production** (and **Preview** if desired):

| Variable | Scope | Value |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Client & Server | `https://<project-ref>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Client & Server | Supabase anon / publishable key |
| `NEXT_PUBLIC_APP_URL` | Client & Server | `https://<your-vercel-domain>.vercel.app` (no trailing slash) |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only (optional) | Leave unset unless adding admin background jobs; never prefix with `NEXT_PUBLIC_` |

> **Built-in Localhost Guard:** `src/lib/env.ts` (`resolveAppUrl()`) prevents accidental `localhost` redirect URLs in client-side auth flows by preferring `window.location.origin` whenever running on a non-localhost origin, and falling back to `VERCEL_PROJECT_PRODUCTION_URL` / `VERCEL_URL` on the server.

### 2.3 HTTPS, Security Headers & PWA Service Worker Caching
Vercel provisions TLS/HTTPS automatically for all `.vercel.app` and custom domains (required by browsers for Service Workers and `crypto.randomUUID()`).

`next.config.ts` enforces:
- **Global Security Headers (`/(.*)`):**
  - `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=()`
- **Service Worker (`/sw.js`):**
  - `Content-Type: application/javascript; charset=utf-8`
  - `Cache-Control: no-cache, no-store, must-revalidate` (ensures clients immediately receive SW updates)
  - `Content-Security-Policy: default-src 'self'; script-src 'self'`
- **Web Manifest (`/manifest.webmanifest`):**
  - `Cache-Control: public, max-age=0, must-revalidate`

### 2.4 Production Error Handling
- `src/app/error.tsx` catches segment errors, logs them, avoids leaking sensitive internals in production, shows the Next.js `error.digest` reference ID when available, and offers **Try again** + **Open dashboard** recovery actions.
- `src/app/global-error.tsx` catches root-layout failures with a standalone dark-themed recovery page reassuring users that locally persisted IndexedDB data remains intact.
- `src/app/not-found.tsx` provides a clean 404 route fallback.
- `src/app/auth/callback/route.ts` validates `?next=` paths via `getSafeReturnPath()` to block open-redirect bypasses (including double-encoded backslashes and scheme-relative `//` URLs) and surfaces structured error codes (`auth_unavailable`, `invalid_auth_link`, `auth_link_expired`).

---

## 3. Pre-Submission Production Verification Checklist

- [ ] **No secrets in Git:** `git ls-files` contains `.env.example` only; no `.env`, `.env.local`, or API keys committed.
- [ ] **No localhost URLs in production:** `NEXT_PUBLIC_APP_URL` and Supabase Site URL point to HTTPS production domain.
- [ ] **No demo data presented as cloud data:** Header, Dashboard, Settings, and Workspace Editor explicitly label `"Account data"` vs `"Demo · local only"`, and the sample generator button is gated to `NODE_ENV === "development"` without Supabase.
- [ ] **RLS enabled & tested:** Run `npm run test:integration` against a disposable Supabase test project to verify two-user isolation and RPC concurrency.
- [ ] **Offline PWA assets verified over HTTPS:**
  1. Visit `/dashboard` while signed in and online so `sw.js` registers and warms the private route shell cache.
  2. Confirm `Application → Service Workers` shows `sw.js` active and `Cache Storage` contains `statesync-shell-v2`, `statesync-assets-v1`, and `statesync-private-shell-v2`.
  3. Toggle DevTools **Offline**, edit a workspace, refresh the page, and confirm the workspace reopens from IndexedDB + cached shell without network access.
