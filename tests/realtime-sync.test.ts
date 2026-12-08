import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createRealtimeSyncController,
  type RealtimeHandlers,
} from "@/services/realtime-sync";
import type { RealtimeStatus } from "@/stores/sync-store";

describe("workspace realtime reconnection", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("deduplicates duplicate events and reconnects with bounded backoff", async () => {
    vi.useFakeTimers();
    const connections: RealtimeHandlers[] = [];
    const disconnected: number[] = [];
    const changes: Array<[string, number]> = [];
    const statuses: RealtimeStatus[] = [];
    const reconnects = vi.fn();
    const stop = createRealtimeSyncController(
      (handlers) => {
        connections.push(handlers);
        const index = connections.length - 1;
        return () => disconnected.push(index);
      },
      (workspaceId, version) => changes.push([workspaceId, version]),
      (status) => statuses.push(status),
      reconnects,
    );

    const initialConnection = connections[0];
    if (!initialConnection) {
      throw new Error("Initial realtime connection was not created.");
    }
    initialConnection.onStatus("SUBSCRIBED");
    initialConnection.onWorkspaceChange("workspace-a", 3);
    initialConnection.onWorkspaceChange("workspace-a", 3);
    expect(changes).toEqual([["workspace-a", 3]]);

    initialConnection.onStatus("CHANNEL_ERROR");
    await vi.advanceTimersByTimeAsync(500);
    expect(connections).toHaveLength(2);
    expect(disconnected).toEqual([0]);
    const reconnected = connections[1];
    if (!reconnected) {
      throw new Error("Realtime connection did not recover.");
    }
    reconnected.onStatus("SUBSCRIBED");
    reconnected.onWorkspaceChange("workspace-a", 3);
    reconnected.onWorkspaceChange("workspace-a", 4);

    expect(reconnects).toHaveBeenCalledTimes(1);
    expect(changes).toEqual([["workspace-a", 3], ["workspace-a", 4]]);
    expect(statuses).toContain("reconnecting");
    expect(statuses.at(-1)).toBe("connected");
    stop();
    expect(disconnected).toEqual([0, 1]);
  });
});
