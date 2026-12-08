# StateSync Web Technical Audit Report

## Summary

The local test suite, static checks, dependency audit, production build, and Chromium recovery end-to-end test pass. One medium-severity auth callback redirect issue found during the security review was fixed and covered by regression tests.

Live Supabase authentication, database access, RLS isolation, and Realtime synchronization could not be verified because this run had no Supabase test project or credentials. The integration suite was discovered and skipped as designed.

## Quality checks

| Check | Result | Notes |
| --- | --- | --- |
| `npm run lint` | Passed | ESLint completed without errors. |
| `npm run typecheck` | Passed | `tsc --noEmit` completed without errors. |
| `npm test` | Passed | 16 test files passed; 73 tests passed and 4 were skipped. |
| `npm run test:performance` | Passed | Representative local-state benchmark; conditions below. |
| `npm run test:e2e` | Passed | Includes a production build; 1 Chromium recovery test passed. |
| `npm audit` | Passed | 0 reported vulnerabilities. |
| `npm run test:integration` | Skipped | 1 file and 4 tests skipped because Supabase integration configuration was unavailable. |

The build emitted a non-fatal Next.js warning that the package lockfile is outside the detected repository root in this OneDrive workspace.

## Functional and failure coverage

- Unit tests cover authentication service flows, server-side session guards, workspace-state validation and migration, IndexedDB persistence, stale-write rejection, interrupted transactions, corrupted snapshots, quota failures, snapshot restoration, and safe pending-action handling.
- Synchronization tests cover stable operation IDs on retry, version mismatches, tombstones, conflict resolution retries, simultaneous resolution attempts, and avoiding stale cloud overwrites. Realtime tests cover duplicate events and bounded reconnection.
- The production-browser test creates a workspace, edits and snapshots it, makes an edit with browser connectivity disabled, verifies the IndexedDB value, restores connectivity, reloads, accepts interrupted-session recovery, and restores the earlier snapshot.
- The browser test did **not** reload while offline. Playwright blocks service workers in this configuration, so offline application-shell caching and offline route reopening are not verified here.
- Slow/failed live cloud requests, expired Supabase sessions, live multi-device synchronization, and actual browser quota exhaustion were not exercised end to end. Related local/unit failure cases do not establish live-backend behavior.

## Security review

| Severity | Finding | Status |
| --- | --- | --- |
| 🟡 MEDIUM | Backslash-encoded external redirect could bypass the auth callback's local-path check. | Fixed. The callback rejects decoded backslashes and scheme-relative paths and verifies the resolved destination is same-origin. Regression tests cover encoded and nested-encoded variants. |

The dependency audit reported zero known vulnerabilities. Supabase RLS isolation still needs execution against a configured disposable project; the skipped integration suite is the relevant live check.

## Performance measurements

### Representative state benchmark

Measured in Vitest/jsdom with `fake-indexeddb`; serialized state was 51,898 bytes and included 75 widget states, 60 selected components, and 80 pending actions. Median values are shown where the benchmark took repeated samples.

| Operation | Measurement |
| --- | ---: |
| State capture | 3.20 ms median |
| Serialize + deserialize | 3.54 ms median |
| IndexedDB persistence | 24.59 ms median |
| Snapshot creation | 5.49 ms |
| Snapshot restoration | 50.84 ms |
| Synchronization | 92.29 ms end-to-end, with a simulated 75 ms RTT |

The synchronization figure is simulated and is not a Supabase network measurement.

### Chromium production-flow measurements

Single run against the production server in headless Chromium; timings are scenario measurements, not statistical percentiles.

| Operation | Measurement |
| --- | ---: |
| Dashboard startup to visible heading | 916.9 ms |
| Snapshot creation | 353.9 ms |
| Offline edit to confirmed local persistence | 1,153.3 ms |
| Snapshot restoration | 629.7 ms |

## Changes made for this audit

- Hardened auth callback return-path validation and added focused regression tests.
- Added a browser recovery test and representative performance benchmark, and exposed their commands in the README.
- Updated Vitest to `4.1.12`; the resulting full dependency audit reports zero vulnerabilities.

## Remaining verification

Configure a disposable Supabase project and credentials, then run `npm run test:integration` to verify registration/login against Supabase, protected database reads and writes, and two-user RLS isolation. Realtime and cross-device behavior require two signed-in browser sessions. Test offline route-shell recovery separately in a browser with service workers enabled, and test slow-network, session-expiry, and browser quota behavior on supported target browsers.
