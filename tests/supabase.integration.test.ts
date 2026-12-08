// @vitest-environment node
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { afterAll, describe, expect, it } from "vitest";
import { createDefaultWorkspaceState } from "@/lib/persistence/defaults";

const supabaseUrl = process.env.SUPABASE_TEST_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.SUPABASE_TEST_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const userAEmail = process.env.SUPABASE_TEST_USER_A_EMAIL;
const userAPassword = process.env.SUPABASE_TEST_USER_A_PASSWORD;
const userBEmail = process.env.SUPABASE_TEST_USER_B_EMAIL;
const userBPassword = process.env.SUPABASE_TEST_USER_B_PASSWORD;
const signupEmail = process.env.SUPABASE_TEST_SIGNUP_EMAIL;
const signupPassword = process.env.SUPABASE_TEST_SIGNUP_PASSWORD;
const appUrl = process.env.SUPABASE_TEST_APP_URL;
const integrationEnabled = Boolean(supabaseUrl && anonKey && userAEmail && userAPassword && userBEmail && userBPassword);
const cleanupTasks: Array<() => Promise<void>> = [];

function createTestClient() {
  if (!supabaseUrl || !anonKey) {
    throw new Error("Supabase integration test environment is incomplete.");
  }
  return createClient(supabaseUrl, anonKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  });
}

async function signedInTestClient(email: string, password: string) {
  const client = createTestClient();
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.user) {
    throw new Error(`Could not sign in integration user ${email}: ${error?.message ?? "No user returned."}`);
  }
  return { client, user: data.user };
}

describe.skipIf(!integrationEnabled)("Supabase integration", () => {
  afterAll(async () => {
    await Promise.all(cleanupTasks.map((cleanup) => cleanup()));
  });

  it.skipIf(!signupEmail || !signupPassword)("registers a new email/password account", async () => {
    const client = createTestClient();
    const { data, error } = await client.auth.signUp({
      email: signupEmail as string,
      password: signupPassword as string,
      options: { data: { full_name: "StateSync Integration Test" } },
    });
    expect(error).toBeNull();
    expect(data.user?.email).toBe(signupEmail);
    expect(data.session).not.toBeNull();
    if (data.user) {
      cleanupTasks.push(async () => {
        await client.auth.signOut();
      });
    }
  });

  it("logs in, verifies a user, and logs out", async () => {
    const { client, user } = await signedInTestClient(userAEmail as string, userAPassword as string);
    const { data, error } = await client.auth.getUser();
    expect(error).toBeNull();
    expect(data.user?.id).toBe(user.id);
    const { error: signOutError } = await client.auth.signOut();
    expect(signOutError).toBeNull();
    const { data: afterLogout } = await client.auth.getUser();
    expect(afterLogout.user).toBeNull();
  });

  it.skipIf(!appUrl)("protects dashboard requests with the verified session cookie", async () => {
    const unauthenticated = await fetch(new URL("/dashboard", appUrl), { redirect: "manual" });
    expect(unauthenticated.status).toBeGreaterThanOrEqual(300);
    expect(unauthenticated.headers.get("location")).toContain("/login");

    const cookieJar = new Map<string, string>();
    const serverClient = createServerClient(supabaseUrl as string, anonKey as string, {
      cookies: {
        getAll: () => Array.from(cookieJar, ([name, value]) => ({ name, value })),
        setAll: (cookiesToSet) => {
          cookiesToSet.forEach(({ name, value }) => cookieJar.set(name, value));
        },
      },
    });
    const { error } = await serverClient.auth.signInWithPassword({
      email: userAEmail as string,
      password: userAPassword as string,
    });
    expect(error).toBeNull();
    const cookieHeader = Array.from(cookieJar, ([name, value]) => `${name}=${value}`).join("; ");
    const authenticated = await fetch(new URL("/dashboard", appUrl), {
      headers: { cookie: cookieHeader },
      redirect: "manual",
    });
    expect(authenticated.status).toBe(200);
  });

  it("isolates database reads and writes between two authenticated users", async () => {
    const { client: clientA, user: userA } = await signedInTestClient(
      userAEmail as string,
      userAPassword as string,
    );
    const { client: clientB } = await signedInTestClient(
      userBEmail as string,
      userBPassword as string,
    );
    const workspaceId = randomUUID();
    const deviceId = randomUUID();
    const snapshotId = randomUUID();
    const syncOperationId = randomUUID();
    const operationId = randomUUID();
    const rpcOperationId = randomUUID();
    const resolutionOperationId = randomUUID();
    const conflictId = randomUUID();
    const state = createDefaultWorkspaceState(workspaceId);
    state.unsavedContent.document = "RLS integration test";

    cleanupTasks.push(async () => {
      await clientA.from("workspaces").delete().eq("id", workspaceId);
      await clientA.from("devices").delete().eq("id", deviceId);
      await clientA.auth.signOut();
      await clientB.auth.signOut();
    });

    const profileRead = await clientA.from("profiles").select("id").eq("id", userA.id).single();
    expect(profileRead.error).toBeNull();
    expect(profileRead.data?.id).toBe(userA.id);

    const workspaceInsert = await clientA.from("workspaces").insert({
      id: workspaceId,
      user_id: userA.id,
      title: `RLS test ${workspaceId}`,
      description: "Disposable integration-test workspace",
      state_json: state,
      current_state: state,
      schema_version: 2,
    }).select("id,current_revision_id").single();
    expect(workspaceInsert.error).toBeNull();
    const initialRevisionId = workspaceInsert.data?.current_revision_id;
    expect(initialRevisionId).toBeTruthy();

    const deviceInsert = await clientA.from("devices").insert({
      id: deviceId,
      user_id: userA.id,
      device_name: "RLS test device",
      device_type: "web",
      user_agent: "integration-test",
    }).select("id").single();
    expect(deviceInsert.error).toBeNull();

    const syncState = {
      ...state,
      unsavedContent: { document: "Idempotent sync payload" },
    };
    const syncArgs = {
      p_operation_id: rpcOperationId,
      p_workspace_id: workspaceId,
      p_device_id: deviceId,
      p_base_version: 1,
      p_base_revision_id: initialRevisionId,
      p_operation_type: "upsert_workspace",
      p_title: `RLS test ${workspaceId}`,
      p_description: "Disposable integration-test workspace",
      p_schema_version: 2,
      p_state_json: syncState,
      p_deleted_at: null,
      p_resolution: null,
    };
    const firstApply = await clientA.rpc("apply_workspace_sync_operation", syncArgs);
    expect(firstApply.error).toBeNull();
    expect(firstApply.data?.[0]?.outcome).toBe("applied");
    const appliedVersion = firstApply.data?.[0]?.operation_version;
    expect(appliedVersion).toBe(2);

    const replay = await clientA.rpc("apply_workspace_sync_operation", syncArgs);
    expect(replay.error).toBeNull();
    expect(replay.data?.[0]?.operation_version).toBe(appliedVersion);
    expect(replay.data?.[0]?.current_version).toBe(appliedVersion);

    const staleApply = await clientA.rpc("apply_workspace_sync_operation", {
      ...syncArgs,
      p_operation_id: randomUUID(),
      p_state_json: { ...syncState, unsavedContent: { document: "Stale edit" } },
    });
    expect(staleApply.error).toBeNull();
    expect(staleApply.data?.[0]?.outcome).toBe("conflict");
    expect(staleApply.data?.[0]?.current_version).toBe(appliedVersion);

    const conflictRecord = await clientA.rpc("record_workspace_conflict", {
      p_conflict_id: conflictId,
      p_workspace_id: workspaceId,
      p_base_version: 1,
      p_base_revision_id: initialRevisionId,
      p_local_version: 2,
      p_local_revision_id: randomUUID(),
      p_remote_version: appliedVersion,
      p_remote_revision_id: rpcOperationId,
      p_base_snapshot: state,
      p_local_snapshot: { ...syncState, branch: "local" },
      p_remote_snapshot: { ...syncState, branch: "remote" },
      p_changed_fields: [{ path: "state.unsavedContent.document" }],
      p_local_device_id: deviceId,
      p_remote_device_id: deviceId,
      p_operation_ids: [randomUUID()],
    });
    expect(conflictRecord.error).toBeNull();
    expect(conflictRecord.data).toBe(conflictId);

    const resolutionArgs = {
      ...syncArgs,
      p_operation_id: resolutionOperationId,
      p_base_version: appliedVersion,
      p_base_revision_id: rpcOperationId,
      p_resolution: { conflict_id: conflictId, choice: "merge" },
      p_state_json: { ...syncState, unsavedContent: { document: "Merged state" } },
    };
    const resolved = await clientA.rpc("apply_workspace_sync_operation", resolutionArgs);
    expect(resolved.error).toBeNull();
    expect(resolved.data?.[0]?.outcome).toBe("applied");
    expect(resolved.data?.[0]?.operation_version).toBe(3);

    const resolutionReplay = await clientA.rpc("apply_workspace_sync_operation", resolutionArgs);
    expect(resolutionReplay.error).toBeNull();
    expect(resolutionReplay.data?.[0]?.operation_version).toBe(3);

    const competingResolution = await clientA.rpc("apply_workspace_sync_operation", {
      ...resolutionArgs,
      p_operation_id: randomUUID(),
      p_base_version: 3,
      p_base_revision_id: resolutionOperationId,
      p_resolution: { conflict_id: conflictId, choice: "accept_remote" },
    });
    expect(competingResolution.error).toBeNull();
    expect(competingResolution.data?.[0]?.outcome).toBe("conflict");
    const resolvedConflict = await clientA.from("workspace_conflicts")
      .select("status,resolution_choice,resolution_operation_id")
      .eq("id", conflictId)
      .single();
    expect(resolvedConflict.data).toEqual({
      status: "resolved",
      resolution_choice: "merge",
      resolution_operation_id: resolutionOperationId,
    });
    const recordedOperation = await clientA.from("sync_operations")
      .select("operation_id,base_version")
      .eq("operation_id", rpcOperationId)
      .single();
    expect(recordedOperation.data?.operation_id).toBe(rpcOperationId);
    expect(recordedOperation.data?.base_version).toBe(1);

    const snapshotInsert = await clientA.from("workspace_snapshots").insert({
      id: snapshotId,
      workspace_id: workspaceId,
      user_id: userA.id,
      version: 1,
      schema_version: 2,
      state_json: state,
      device_id: deviceId,
      label: "RLS test snapshot",
    }).select("id").single();
    expect(snapshotInsert.error).toBeNull();

    const syncInsert = await clientA.from("sync_operations").insert({
      id: syncOperationId,
      user_id: userA.id,
      workspace_id: workspaceId,
      operation_id: operationId,
      operation_type: "upsert_workspace",
      status: "pending_remote",
      payload: {},
    }).select("id").single();
    expect(syncInsert.error).toBeNull();

    const recoveryInsert = await clientA.from("recovery_events").insert({
      id: randomUUID(),
      user_id: userA.id,
      workspace_id: workspaceId,
      snapshot_id: snapshotId,
      recovery_type: "conflict_detected",
      metadata: {},
    }).select("id").single();
    expect(recoveryInsert.error).toBeNull();

    const ownWorkspace = await clientA.from("workspaces").select("id").eq("id", workspaceId).single();
    expect(ownWorkspace.data?.id).toBe(workspaceId);

    const hiddenRows = await Promise.all([
      clientB.from("profiles").select("id").eq("id", userA.id),
      clientB.from("workspaces").select("id").eq("id", workspaceId),
      clientB.from("workspace_snapshots").select("id").eq("id", snapshotId),
      clientB.from("devices").select("id").eq("id", deviceId),
      clientB.from("sync_operations").select("id").eq("id", syncOperationId),
      clientB.from("recovery_events").select("id").eq("id", recoveryInsert.data?.id ?? ""),
      clientB.from("workspace_conflicts").select("id").eq("id", conflictId),
    ]);
    hiddenRows.forEach(({ data, error }) => {
      expect(error).toBeNull();
      expect(data).toEqual([]);
    });

    const forbiddenUpdate = await clientB
      .from("workspaces")
      .update({ title: "cross-account write" })
      .eq("id", workspaceId)
      .select("id");
    expect(forbiddenUpdate.error).toBeNull();
    expect(forbiddenUpdate.data).toEqual([]);

    const forbiddenInsert = await clientB.from("workspaces").insert({
      id: randomUUID(),
      user_id: userA.id,
      title: "forbidden",
      description: "",
      state_json: state,
      current_state: state,
      schema_version: 2,
    });
    expect(forbiddenInsert.error).not.toBeNull();

    const duplicateOperation = await clientA.from("sync_operations").insert({
      id: randomUUID(),
      user_id: userA.id,
      workspace_id: workspaceId,
      operation_id: operationId,
      operation_type: "upsert_workspace",
      status: "pending_remote",
      payload: {},
    });
    expect(duplicateOperation.error).not.toBeNull();
  });
});
