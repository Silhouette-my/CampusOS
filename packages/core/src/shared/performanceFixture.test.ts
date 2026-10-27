import { access } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error The standalone measurement script has no TypeScript declarations.
import { measure, measureFloor } from "../../../../scripts/measure-performance.mjs";

describe.each([measure, measureFloor])("performance fixture isolation", run => {
  it("uses three fresh offline profiles and closes each launched app", async () => {
    const profiles: string[] = [];
    const close = vi.fn(async () => {});
    const launcher = { launch: vi.fn(async (options: { args: string[]; env: Record<string, string> }) => {
      const profile = options.env.CAMPUSOS_FIXTURE_USER_DATA!;
      await access(profile);
      profiles.push(profile);
      expect(options.env.CAMPUSOS_E2E_FIXTURE).toBe("1");
      expect(options.env.CAMPUSOS_FIXTURE_OFFLINE).toBe("1");
      expect(options.args).toContain(`--user-data-dir=${profile}`);
      return {
        close,
        firstWindow: async () => ({ waitForLoadState: async () => {}, waitForSelector: async () => {}, waitForTimeout: async () => {} }),
        evaluate: async () => [{ type: "Browser", workingSetSize: 2048 }]
      };
    }) };
    const samples = await run(launcher);
    expect(samples).toHaveLength(3);
    expect(samples.every((sample: { memoryMB: { total: number } }) => sample.memoryMB.total === 2)).toBe(true);
    expect(new Set(profiles).size).toBe(3);
    expect(close).toHaveBeenCalledTimes(3);
    for (const profile of profiles) await expect(access(profile)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("closes the app and removes its profile when a measurement fails", async () => {
    let profile = "";
    const close = vi.fn(async () => {});
    const launcher = { launch: async (options: { env: Record<string, string> }) => {
      profile = options.env.CAMPUSOS_FIXTURE_USER_DATA!;
      return { close, firstWindow: async () => { throw new Error("synthetic window failure"); } };
    } };
    await expect(run(launcher)).rejects.toThrow("synthetic window failure");
    expect(close).toHaveBeenCalledOnce();
    await expect(access(profile)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
