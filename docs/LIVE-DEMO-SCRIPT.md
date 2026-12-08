# StateSync Web — Live Hackathon Demonstration Script

**Project:** StateSync Web — *Websites That Resume Themselves* (`SNH-WD-01`)  
**Devices Required:**
- **Laptop A:** Primary desktop browser (Chrome/Edge) signed into the deployed HTTPS Vercel URL (or local production server with Supabase configured).
- **Tablet B:** Secondary device (tablet or second isolated browser profile) signed into the **same Supabase user account**.

> **Core Narrative Rule:** Throughout the demo, explicitly point out the difference between:
> - **Locally Recovered State** — restored immediately from this browser's **IndexedDB (`statesync`) + Service Worker private shell cache (`statesync-private-shell-v2`)**, even with zero internet.
> - **Remotely Synchronized State** — fetched from **Supabase PostgreSQL** (`public.workspaces`) via authenticated Server Actions / Realtime and reconciled across devices using version + revision-UUID three-way merge.

---

## Pre-Demo Verification (2 Minutes Before Pitch)
1. Confirm **Laptop A** and **Tablet B** are both on the deployed HTTPS URL (required for Service Worker offline reloads).
2. Confirm `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are active: the header badge must read **`Account data`** (not `Demo · local only`).
3. Ensure **Settings → Saving preferences → Auto-save workspace edits** is **On**, and **Settings → Cross-device synchronization → Automatic sync** is **On**.
4. Open DevTools on Laptop A (docked or ready on the **Network** tab) so you can toggle **Offline** cleanly on cue.

---

## 16-Step Live Demonstration Walkthrough

### Step 1 — Open StateSync on Laptop A
- **Action:** Navigate to `/` on Laptop A.
- **Narrator Cue:** *"This is StateSync Web. Notice it behaves like a standard web app—until you lose connectivity, refresh mid-workflow, or switch devices."*

### Step 2 — Sign In
- **Action:** Click **Sign in**, enter your Supabase account credentials, and submit.
- **Verify:** You land on `/dashboard`. Header shows **`Online`**, **`Cloud available`**, and **`Account data`**.
- **Narrator Cue:** *"We authenticate through Supabase Auth. Every workspace, snapshot, and device record is isolated by PostgreSQL Row-Level Security."*

### Step 3 — Create a Dashboard Workspace
- **Action:** Click **New workspace**. Enter Name: `Q4 Revenue Readiness`, Description: `Cross-device launch analytics workspace`, and click **Create workspace**.
- **Verify:** You are routed to `/workspace/<id>`. The workspace badge reads **`Account workspace`** and **`All changes saved`**.

### Step 4 — Add Widgets (Component Selection & Configuration)
- **Action:**
  1. In **Project analytics dashboard**, click **Conversion rate** and **Customer retention** cards to select them alongside the default widgets (now `5 widgets selected`).
  2. Change **User engagement date range** dropdown from `30 days` to `90 days`.
  3. Adjust **Temporary revenue forecast** to `145000`.
- **Narrator Cue:** *"Notice we aren't just saving a text box—widget selection, date ranges, and working calculations are all captured as operational state."*

### Step 5 — Edit Notes
- **Action:** In the **Working document** (`Canvas` tab), type:
  `Laptop A draft: Q4 conversion jumped after onboarding update. Pending finance sign-off.`
- **Verify:** After ~650–850 ms, the badge updates to **`All changes saved`** and **Sync status** returns to **`synced`**.

### Step 6 — Change Filters
- **Action:** Scroll to **Filters & context**:
  - Set **Filter query** to `revenue`
  - Set **Tags** to `finance`
  - Toggle **Include archived** to **On**.
- **Verify:** The widget grid immediately filters down to matching widgets (`Revenue trend`), and the filter state persists automatically.

### Step 7 — Advance the Workflow
- **Action:**
  1. In **Dashboard workflow**, click **Complete step and continue** twice (advancing from `Create a dashboard` → `Add and select widgets` → `Configure filters`, or click **Edit notes** and click **Create recovery snapshot** with label `Before offline flight`).
  2. Also add a pending action under **Pending actions** (e.g. `Publish dashboard · confirmation required`, label `Publish Q4 dashboard`) to show safe action holding.
- **Narrator Cue:** *"We've captured a recovery snapshot on our account, and queued an irreversible publish action—which StateSync marks `requires confirmation` so it can never be blindly replayed."*

### Step 8 — Disable Internet on Laptop A
- **Action:** In Laptop A DevTools → **Network** tab, switch throttling to **Offline** (or disable Wi-Fi).
- **Verify:** Header immediately updates to **`Offline`** and **`Cloud unavailable`**.
- **Narrator Cue:** *"Now we simulate a sudden connection drop—like walking into a subway or closing a laptop mid-edit."*

### Step 9 — Continue Editing Offline
- **Action:** While offline on Laptop A:
  1. Clear the **Filter query** (`revenue` → empty) and set **Tags** to `finance, sales` so multiple widgets reappear.
  2. Append to **Workspace notes and document**: `\n[Offline edit on Laptop A]: Added regional breakdown numbers.`
  3. Click **Complete step and continue** to advance the workflow stage further.
- **Verify:**
  - Header remains **`Offline`** / **`Cloud unavailable`**.
  - **Recovery & sync** card shows **`1 pending`** (or more queued operations) with status **`offline`** / **`pending`**.
  - **Narrator Cue:** *"Every keystroke and workflow transition is still being persisted atomically into IndexedDB with a stable operation UUID—even though the cloud is unreachable."*

### Step 10 — Refresh or Close the Browser on Laptop A
- **Action:** Press **Ctrl+R / F5** (or close and reopen the `/workspace/<id>` tab) **while still offline**.
- **Verify:**
  - Because `public/sw.js` cached the private route shell (`statesync-private-shell-v2`) and static bundles (`statesync-assets-v1`), the page loads with **no dinosaur / offline error**.
  - The client hydrates the cached verified account identity and reads from **IndexedDB (`statesync`)**:
    - Your offline note (`[Offline edit on Laptop A]: Added regional breakdown numbers.`), updated filters, selected widgets, and workflow step are all intact!
  - If the session was interrupted mid-edit, the **`Unfinished work found`** recovery card (`LocalRecoveryPrompt`) appears in the bottom-right—click **Review & restore** to inspect and confirm the **locally recovered state**.
- **Narrator Cue (CRITICAL DISTINCTION):** *"Look carefully at what just happened: this is **locally recovered state**. It came straight from Laptop A's IndexedDB and Service Worker shell cache. Tablet B cannot see `[Offline edit on Laptop A]` yet because Laptop A is still offline."*

### Step 11 — Open StateSync on Tablet B
- **Action:** Switch camera/screen share to **Tablet B** (online). Open the same StateSync production URL.

### Step 12 — Sign In Using the Same Account on Tablet B
- **Action:** Sign in with the same email and password on Tablet B.

### Step 13 — Recover the Latest Synchronized State on Tablet B
- **Action:** Open `Q4 Revenue Readiness` from `/dashboard` on Tablet B.
- **Verify:**
  - Tablet B loads the **remotely synchronized state** from Supabase PostgreSQL (`current_version` from Step 7—*before* Laptop A went offline).
  - Notes show `Laptop A draft: Q4 conversion jumped after onboarding update. Pending finance sign-off.` (without Laptop A's offline edit yet).
  - **Narrator Cue (CRITICAL DISTINCTION):** *"This is **remotely synchronized state**—the latest version committed to Supabase before Laptop A lost connectivity. Notice Tablet B also registered as a separate device under **Devices**."*

---

### Optional Concurrent Edit Setup (for Step 15 Conflict Resolution Demo)
> To demonstrate conflict resolution live in Step 15, perform a concurrent edit on **Tablet B** before reconnecting Laptop A:
- **Case A (Auto-mergeable non-overlapping edit):** On Tablet B, change **Temporary revenue forecast** to `152000` (while Laptop A edited `unsavedContent.document` and `filters` offline).
- **Case B (Explicit field conflict — recommended for dramatic visual demo):** On Tablet B, edit the **same notes field** (`unsavedContent.document`) to:
  `Tablet B update: Finance approved Q4 conversion assumptions.`
  Wait for Tablet B's badge to show **`All changes saved`** and **`synced`**.

---

### Step 14 — Show the Offline Changes from Laptop A After Reconnection
- **Action:** Return to **Laptop A** and re-enable internet (DevTools **Network → No throttling** / reconnect Wi-Fi).
- **Verify:**
  - Header updates from **`Offline`** → **`Online`** and **`Cloud available`**.
  - A toast confirms: *"Connection restored. Pending work is being synchronized."*
  - **If Tablet B did NOT make a concurrent edit:** Laptop A's queued offline operation uploads cleanly via `apply_workspace_sync_operation`, `current_version` increments in PostgreSQL, and Supabase Realtime pushes the update to **Tablet B** automatically within seconds!
  - **If Tablet B made a concurrent edit on a different field (Case A):** StateSync's deterministic 3-way merge combines Tablet B's `152000` forecast with Laptop A's offline notes & filters automatically and syncs both devices!

### Step 15 — Demonstrate Conflict Resolution (Concurrent Same-Field Edits, Case B)
- **Action:**
  1. When Laptop A reconnects after Tablet B edited the same notes field, Laptop A's `apply_workspace_sync_operation` detects the `base_version` / `base_revision_id` mismatch (`outcome = 'conflict'`).
  2. StateSync triggers a toast: *"A workspace conflict was detected. Both versions are preserved."* and records the conflict in `workspace_conflicts`.
  3. On Laptop A, open **Settings → Cross-device synchronization**.
  4. Point out the **Conflict Card**:
     - Shows the exact changed path (`state.unsavedContent.document`)
     - Displays **Base**, **Local (Laptop A)**, and **Cloud (Tablet B)** values side-by-side with device IDs.
     - Emphasize that **neither branch was silently overwritten**.
  5. Choose **Resolve manually** (to combine both Laptop A's regional breakdown and Tablet B's finance approval in the JSON editor) or **Keep local** / **Use cloud**, and confirm.
- **Verify:** The resolution uploads with a stable operation ID, locks `workspace_conflicts` (`status = 'resolved'`), and advances `workspaces.current_version`.

### Step 16 — Show the Final Reconstructed Workspace
- **Action:** Open `Q4 Revenue Readiness` on **both Laptop A and Tablet B** side by side.
- **Verify:**
  - Both devices display the identical final `stateVersion`, notes, widget selections, filters, workflow progress, and held `requires_confirmation` publish action.
  - Open **Recovery** (`/recovery`) and click **Compare** on two snapshots (`Before offline flight` vs latest) to show field-by-field diffing, and verify **Devices** (`/devices`) lists both Laptop A and Tablet B with their `Last active` and `Last successful sync` timestamps.
- **Closing Line:** *"Zero lost work offline, zero silent overwrites across devices, and full workflow reconstruction—websites that truly resume themselves."*
