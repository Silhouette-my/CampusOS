import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { parseHubState, projectHub } from "../packages/shared/src/hubEngine.ts";
import { exportHubCalendar } from "../packages/shared/src/hubCalendar.ts";
import { startHubLocalHost, type HubHostOperation } from "../packages/core/src/main/hubLocalHost.ts";
import { parseCampusOptions } from "./campus-commands.ts";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

const capabilities: HubHostOperation[] = ["tasks.list", "today", "sources.list", "changes.list", "calendar.export", "host.status", "host.stop"];
/** A reader of the existing journal, never a second database writer or an auth/session host. */
export async function startCampusReadonlyHost(options: { database: string; accountId: string; directory: string; now?: () => string }) {
  if (!options.accountId.trim() || !options.database || !options.directory) throw new Error("INVALID_ARGUMENT");
  const database = new DatabaseSync(resolve(options.database), { readOnly: true, allowExtension: false });
  const now = options.now ?? (() => new Date().toISOString());
  const accountKey = createHash("sha256").update(options.accountId).digest("hex");
  const load = () => {
    const row = database.prepare("SELECT journal_json FROM hub_journals WHERE account_key = ? AND account_id = ?").get(accountKey, options.accountId);
    if (!row) throw new Error("ACCOUNT_NOT_CACHED");
    const state = parseHubState(JSON.parse(String(row.journal_json)));
    if (state.accountId !== options.accountId) throw new Error("ACCOUNT_MISMATCH");
    return state;
  };
  let host: Awaited<ReturnType<typeof startHubLocalHost>>;
  let closing: Promise<void> | undefined;
  let finish!: () => void;
  const closed = new Promise<void>(resolve => { finish = resolve; });
  const close = () => closing ??= (async () => {
    try { await host?.close(); } finally { database.close(); finish(); }
  })();
  try {
    // Validate the selected existing account/schema before creating runtime credentials.
    load();
    host = await startHubLocalHost({ directory: resolve(options.directory), enabled: true, capabilities, requiresDesktopHost: false, business: {
      getAccountId: () => options.accountId,
      execute: async (_account, operation, args) => {
        if (operation !== "calendar.export" && Object.keys(args).length) throw new Error("INVALID_REQUEST");
        if (operation === "host.status") return { available: true, mode: "readonly-cache", requiresDesktopHost: false, readOnly: true, sourcesRefreshAutomatically: false, capabilities };
        if (operation === "host.stop") {
          // Let the authenticated response reach its client before closing accepted sockets.
          setTimeout(() => { void close().catch(error => { process.stderr.write(`${error instanceof Error ? error.message : "HOST_CLOSE_FAILED"}\n`); }); }, 50);
          return { stopping: true };
        }
        const state = load();
        const projection = projectHub(state, "unknown", now());
        projection.warnings.push("只读缓存宿主不刷新来源；请核对观察时间，不能据此确认当前提交状态。");
        switch (operation) {
          case "tasks.list": return projection;
          case "today": return { ...projection, items: projection.items.filter(item => !item.assignment.dueAt || Date.parse(item.assignment.dueAt) <= Date.parse(now()) + 86400000) };
          case "sources.list": return { sources: projection.sources, coverage: projection.coverage, warnings: projection.warnings };
          case "changes.list": return projection.pendingChanges;
          case "calendar.export": {
            if (Object.keys(args).some(key => key !== "itemIds") || !Array.isArray(args.itemIds) || args.itemIds.length < 1 || args.itemIds.length > 100 || args.itemIds.some(id => typeof id !== "string" || !projection.items.some(item => item.id === id))) throw new Error("INVALID_REQUEST");
            return exportHubCalendar({ items: projection.items.filter(item => (args.itemIds as string[]).includes(item.id)).map(item => ({ id: item.id, title: item.label, startAt: item.assignment.dueAt })), revision: state.revision, generatedAt: now() });
          }
          default: throw new Error("PERMISSION_DENIED");
        }
      }
    } });
    return { close, closed };
  } catch (error) { database.close(); throw error; }
}

export async function runCampusReadonlyHost(argv: string[]): Promise<void> {
  const { args, options, fixture } = parseCampusOptions(argv);
  if (fixture || args.length !== 6 || args[0] !== "host" || args[1] !== "start" || args[2] !== "--database" || args[4] !== "--account" || !options.directory || options.clientId !== "local-cli") throw new Error("INVALID_ARGUMENT");
  const host = await startCampusReadonlyHost({ database: args[3]!, accountId: args[5]!, directory: options.directory });
  const stop = () => { void host.close().catch(error => { process.stderr.write(`${error instanceof Error ? error.message : "HOST_CLOSE_FAILED"}\n`); process.exitCode = 2; }); };
  process.once("SIGINT", stop); process.once("SIGTERM", stop);
  process.stdout.write(`${JSON.stringify({ schemaVersion: 1, data: { available: true, mode: "readonly-cache", foreground: true, requiresDesktopHost: false } })}\n`);
  try { await host.closed; } finally { process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop); }
}
