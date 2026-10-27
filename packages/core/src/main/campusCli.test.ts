import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CampusHostError, runCampusCli } from "../../../../scripts/campus.ts";

const repoRoot = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));
const launcher = resolve(repoRoot, "scripts/campus.mjs");

const runCli = (...args: string[]) => spawnSync(process.execPath, [launcher, ...args], {
  cwd: repoRoot,
  encoding: "utf8"
});

describe("Campus CLI", () => {
  it("prints doctor metadata as machine-readable JSON and records the desktop-host requirement", () => {
    const result = runCli("doctor", "--json");
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout) as { data: Record<string, unknown> };
    expect(output.data).toMatchObject({
      platform: process.platform,
      node: { version: process.version },
      host: { requiresDesktopHost: true, available: false }
    });
    expect(output.data).toHaveProperty("packageManager");
  });

  it("runs the bundled synthetic fixture through the shared engine", () => {
    const result = runCli("fixture");
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout) as { data: { changes: unknown[]; projection: { items: unknown[] } } };
    expect(output.data.changes).toHaveLength(1);
    expect(output.data.projection.items).toHaveLength(1);
  });

  it("validates explicit fixture files and fails closed for missing host commands", async () => {
    const directory = await mkdtemp(join(tmpdir(), "campus-cli-"));
    try {
      const invalid = join(directory, "invalid.json");
      await writeFile(invalid, "{\"version\":99}", "utf8");
      const invalidResult = runCli("fixture", "--file", invalid);
      expect(invalidResult.status).toBe(2);
      expect(JSON.parse(invalidResult.stdout)).toMatchObject({ error: { code: "INVALID_FIXTURE" } });

      for (const command of [["tasks", "list"], ["today"]]) {
        const result = runCli(...command);
        expect(result.status).toBe(2);
        expect(JSON.parse(result.stdout)).toMatchObject({ error: { code: "HOST_UNAVAILABLE" } });
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("returns a structured permission error from an authorized host port", async () => {
    const result = await runCampusCli(["today"], {
      today: async () => { throw new CampusHostError("This host operation is not permitted."); },
      tasksList: async () => ({ schemaVersion: 1, data: [], warnings: [] })
    });
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ error: { code: "PERMISSION_DENIED" } });
  });
});
