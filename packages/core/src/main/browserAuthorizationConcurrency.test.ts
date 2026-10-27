import { describe, expect, it, vi } from "vitest";
import { SiteAuthorizer } from "../../../browser-extension/src/authorization";
import type { SiteAuthorization } from "../../../browser-extension/src/protocol";

const origin = "https://example.edu";
const granted = (source: "zdbk" | "pta"): SiteAuthorization => ({ source, origin, grantedAt: "2026-10-23T00:00:00Z" });

function authorizer(initial: SiteAuthorization[] = []) {
  let saved = initial;
  const permissions = { request: vi.fn(async () => true), contains: vi.fn(async () => true), remove: vi.fn(async () => true) };
  const store = {
    getAll: vi.fn(async () => [...saved]),
    replace: vi.fn(async (items: SiteAuthorization[]) => { saved = items; })
  };
  return { instance: new SiteAuthorizer(permissions, store), permissions, store, current: () => saved };
}

describe("browser permission storage mutations", () => {
  it("retains two overlapping grants instead of losing the first update", async () => {
    const { instance, current } = authorizer();
    await Promise.all([instance.recordGranted("zdbk", origin), instance.recordGranted("pta", origin)]);
    expect(current().map((entry) => entry.source).sort()).toEqual(["pta", "zdbk"]);
  });

  it("cannot resurrect a revoked record through an overlapping grant", async () => {
    const { instance, store, current } = authorizer([granted("zdbk"), granted("pta")]);
    let release!: () => void;
    let started!: () => void;
    const writing = new Promise<void>((resolve) => { started = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const replace = store.replace.getMockImplementation()!;
    store.replace.mockImplementationOnce(async (items) => {
      started();
      await gate;
      await replace(items);
    });
    const grant = instance.recordGranted("pta", origin);
    await writing;
    const revoke = instance.revoke("zdbk", origin);
    // Drain immediate storage promises while the earlier write is suspended.
    await new Promise<void>((resolve) => setImmediate(resolve));
    release();
    await Promise.all([grant, revoke]);
    expect(current().map((entry) => entry.source)).toEqual(["pta"]);
  });

  it("propagates a failed write without poisoning later mutations", async () => {
    const { instance, store, current } = authorizer();
    store.replace.mockRejectedValueOnce(new Error("storage unavailable"));
    const first = instance.recordGranted("zdbk", origin);
    const next = instance.recordGranted("pta", origin);
    await expect(first).rejects.toThrow("storage unavailable");
    await next;
    expect(current().map((entry) => entry.source)).toEqual(["pta"]);
  });
});
