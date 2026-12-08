/**
 * Canonical Postgres table names. Persistence (IndexedDB) uses parallel
 * local stores and must not import this module as a runtime dependency of
 * the browser database.
 */
export const DATABASE_TABLES = {
  profiles: "profiles",
  workspaces: "workspaces",
  snapshots: "workspace_snapshots",
  devices: "devices",
  syncOperations: "sync_operations",
  recoveryEvents: "recovery_events",
} as const;

export type DatabaseTable = (typeof DATABASE_TABLES)[keyof typeof DATABASE_TABLES];
