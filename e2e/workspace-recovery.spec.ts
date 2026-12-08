import { expect, test } from "@playwright/test";

function readWorkspaceNote(page: import("@playwright/test").Page, workspaceId: string) {
  return page.evaluate((id) => new Promise<string | null>((resolve, reject) => {
    const opening = indexedDB.open("statesync");
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const database = opening.result;
      const request = database.transaction("workspaces", "readonly")
        .objectStore("workspaces").get(id);
      request.onerror = () => {
        database.close();
        reject(request.error);
      };
      request.onsuccess = () => {
        database.close();
        resolve(request.result?.state?.unsavedContent?.document ?? null);
      };
    };
  }), workspaceId);
}

test("captures, persists offline edits, and restores a workspace snapshot", async ({ page }) => {
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));

  const startedAt = performance.now();
  const response = await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Your workspaces" })).toBeVisible();
  const startupMs = performance.now() - startedAt;
  expect(response?.status()).toBe(200);

  await page.getByRole("button", { name: "Create a workspace" }).click();
  await page.getByLabel("Name").fill("Playwright recovery workspace");
  await page.getByLabel("Description").fill("Isolated browser end-to-end fixture");
  await page.getByRole("button", { name: "Create locally" }).click();
  await expect(page.getByLabel("Workspace title")).toHaveValue("Playwright recovery workspace");

  await page.getByRole("tab", { name: "Inspector" }).click();
  await page.getByRole("tabpanel")
    .getByRole("button", { name: /Revenue trend/ })
    .click();
  await page.getByLabel("Filter query").fill("launch");
  await page.getByRole("tab", { name: "Canvas" }).click();
  await page.getByLabel("Workspace notes and document").fill("Checkpoint notes to recover.");
  await page.getByRole("button", { name: "Complete step and continue" }).click();
  await page.getByLabel("Snapshot label").fill("Playwright recovery checkpoint");

  const snapshotStartedAt = performance.now();
  await page.getByRole("button", { name: "Create recovery snapshot" }).click();
  await expect(page.getByText("Snapshot stored locally. Passwords and tokens are stripped.")).toBeVisible();
  const snapshotMs = performance.now() - snapshotStartedAt;

  await page.context().setOffline(true);
  const offlineEditStartedAt = performance.now();
  const offlineNote = "Offline edits survive refresh.";
  await page.getByLabel("Workspace notes and document").fill(offlineNote);
  await expect(page.getByText("Offline", { exact: true })).toBeVisible();
  await expect(page.getByText("Unsaved changes")).toBeVisible();
  const workspaceId = new URL(page.url()).pathname.split("/").at(-1);
  if (!workspaceId) {
    throw new Error("The new workspace route did not contain an ID.");
  }
  await expect.poll(() => readWorkspaceNote(page, workspaceId), { timeout: 10_000 })
    .toBe(offlineNote);
  const localPersistMs = performance.now() - offlineEditStartedAt;
  await page.context().setOffline(false);

  await page.reload();
  const persistedAfterReload = await readWorkspaceNote(page, workspaceId);
  expect(persistedAfterReload).toBe(offlineNote);
  await expect(page.getByLabel("Workspace notes and document"))
    .toHaveValue(offlineNote);
  await expect(page.getByRole("button", { name: "Restore latest snapshot" })).toBeVisible();
  await page.getByRole("complementary", { name: "Interrupted workspace recovery" })
    .getByRole("button", { name: "Review & restore" })
    .click();
  await expect(page.getByLabel("Workspace notes and document"))
    .toHaveValue(offlineNote);
  await expect(page.getByRole("complementary", { name: "Interrupted workspace recovery" }))
    .toHaveCount(0);

  const restoreStartedAt = performance.now();
  await page.getByRole("button", { name: "Restore latest snapshot" }).click();
  await expect(page.getByRole("heading", { name: "Restore recovery point?" })).toBeVisible();
  await page.getByRole("button", { name: "Restore snapshot" }).click();
  await expect(page.getByText("Workspace restored from its local snapshot."))
    .toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("heading", { name: "Workflow reconstructed" })).toBeVisible();
  await expect(page.getByLabel("Workspace notes and document"))
    .toHaveValue("Checkpoint notes to recover.");
  const restoreMs = performance.now() - restoreStartedAt;

  console.info(
    `[PERF:e2e] startup=${startupMs.toFixed(1)}ms snapshot=${snapshotMs.toFixed(1)}ms ` +
    `offline-local-persist=${localPersistMs.toFixed(1)}ms restore=${restoreMs.toFixed(1)}ms`,
  );
  expect(browserErrors).toEqual([]);
});
