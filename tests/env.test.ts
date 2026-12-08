import { afterEach, describe, expect, it, vi } from "vitest";
import { getPublicEnv, isLocalhostUrl, resolveAppUrl } from "@/lib/env";

describe("public environment URL resolution", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("identifies localhost and loopback URLs", () => {
    expect(isLocalhostUrl("http://localhost:3000")).toBe(true);
    expect(isLocalhostUrl("http://127.0.0.1:3000")).toBe(true);
    expect(isLocalhostUrl("https://statesync.vercel.app")).toBe(false);
    expect(isLocalhostUrl("not-a-url")).toBe(false);
  });

  it("uses window.location.origin instead of a localhost env value on a deployed origin", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    vi.stubGlobal("window", { location: { origin: "https://statesync.vercel.app" } });

    expect(resolveAppUrl()).toBe("https://statesync.vercel.app");
  });

  it("keeps configured production URLs when explicitly provided", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.statesync.dev");
    vi.stubGlobal("window", { location: { origin: "https://preview.statesync.dev" } });

    expect(getPublicEnv().appUrl).toBe("https://app.statesync.dev");
  });

  it("falls back to Vercel server URLs before localhost on the server", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "statesync-web.vercel.app");
    vi.stubGlobal("window", undefined);

    expect(resolveAppUrl()).toBe("https://statesync-web.vercel.app");
  });

  it("falls back to localhost only when no browser or deployment URL exists", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "");
    vi.stubEnv("VERCEL_URL", "");
    vi.stubGlobal("window", undefined);

    expect(resolveAppUrl()).toBe("http://localhost:3000");
  });
});
