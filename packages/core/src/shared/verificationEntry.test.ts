import { describe, expect, it, vi } from "vitest";
// @ts-expect-error Standalone JavaScript script has no TypeScript declarations.
import { runVerification } from "../../../../scripts/verify/verify-app.mjs";

describe("legacy runtime verification entry", () => {
  it.each([0, 2, null])("preserves the maintained suite exit status %s", status => {
    const run = vi.fn(() => ({ status }));
    expect(runVerification(run)).toBe(status ?? 1);
    expect(run).toHaveBeenCalledWith("pnpm", ["--filter", "@campusos/core", "test:e2e"], expect.objectContaining({ stdio: "inherit" }));
  });

  it("exposes failure to start instead of reporting a successful check", () => {
    expect(() => runVerification(() => ({ error: new Error("synthetic missing pnpm") }))).toThrow("synthetic missing pnpm");
  });
});
