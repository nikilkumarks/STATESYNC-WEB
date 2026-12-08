export const STATE_SCHEMA_VERSION = 2 as const;

export type StateSchemaVersion = typeof STATE_SCHEMA_VERSION;

export interface VersionedStateEnvelope<TState> {
  schemaVersion: StateSchemaVersion;
  capturedAt: string;
  state: TState;
}
