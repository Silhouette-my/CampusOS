import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { applyHubSync, createHubState } from "../../../shared/src/hubEngine";
import { startCampusReadonlyHost } from "../../../../scripts/campus-readonly-host.ts";
import { campusRequest, campusQuery } from "../../../../scripts/campus-sdk.ts";
import { handleCampusMcp } from "../../../../scripts/campus-mcp.ts";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

describe("independent readonly cache host", () => {
  it("uses only an explicit cached account; pages consistent data and stops without database writes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "campus-ro-"));
    const database = join(directory, "cache.sqlite");
    const db = new DatabaseSync(database);
    db.exec("CREATE TABLE hub_journals(account_key TEXT PRIMARY KEY, account_id TEXT, journal_json TEXT)");
    const state = applyHubSync(createHubState("synthetic"), {
      accountId: "synthetic", connector: "synthetic", scope: "one", attemptedAt: "2026-10-15T00:00:00Z", observedAt: "2026-10-15T00:00:00Z", successful: true, coverage: "partial", sourceStatus: "ok",
      assignments: Array.from({ length: 120 }, (_, index) => ({ sourceId: `item-${index}`, title: `合成事项 ${index}`, courseName: "合成课程", dueAt: null, description: "合成正文".repeat(200) }))
    }).state;
    db.prepare("INSERT INTO hub_journals VALUES (?, ?, ?)").run(createHash("sha256").update(state.accountId).digest("hex"), state.accountId, JSON.stringify(state));
    db.close();
    const before = await readFile(database);
    const runtime = join(directory, "runtime");
    const options = { directory: runtime };
    const host = await startCampusReadonlyHost({ database, accountId: state.accountId, directory: runtime });
    try {
      expect(await campusRequest("host.status", {}, options)).toMatchObject({ mode: "readonly-cache", requiresDesktopHost: false, readOnly: true });
      const tasks = await campusQuery("tasks.list", options) as { items: unknown[]; warnings: string[] };
      expect(tasks.items).toHaveLength(120);
      await expect(campusRequest("tasks.list", {}, options)).rejects.toMatchObject({ code: "RESPONSE_TOO_LARGE" });
      expect(tasks.warnings.join()).toContain("只读缓存宿主");
      const mcp = await handleCampusMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "campus_tasks", arguments: { pageSize: 1 } } }, runtime);
      expect(JSON.stringify(mcp)).toContain("nextCursor");
      await expect(campusRequest("work.set", { itemId: "x", state: "done" }, options)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
      await expect(campusRequest("inbox.list", {}, options)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
      await expect(startCampusReadonlyHost({ database, accountId: state.accountId, directory: runtime })).rejects.toThrow("HOST_ALREADY_RUNNING");
      await expect(startCampusReadonlyHost({ database, accountId: "other", directory: join(directory, "other") })).rejects.toThrow("ACCOUNT_NOT_CACHED");
      expect(await campusRequest("host.stop", {}, options)).toEqual({ stopping: true });
      await host.closed;
      expect(await readFile(database)).toEqual(before);
      await expect(campusRequest("host.status", {}, options)).rejects.toMatchObject({ code: "HOST_UNAVAILABLE" });
    } finally { await host.close(); await rm(directory, { recursive: true, force: true }); }
  });
});
