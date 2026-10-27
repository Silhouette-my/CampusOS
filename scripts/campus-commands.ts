import { readFile, writeFile, stat } from "node:fs/promises";
import { campusRequest, campusQuery, CampusSdkError, type CampusOperation, type CampusSdkOptions } from "./campus-sdk.ts";
import type { CliResult } from "./campus.ts";

const json = (data: unknown, warnings: string[] = []): CliResult => ({ exitCode: 0, stdout: `${JSON.stringify({ schemaVersion: 1, data, warnings })}\n`, stderr: "" });
const failure = (code: string): CliResult => ({ exitCode: 2, stdout: `${JSON.stringify({ schemaVersion: 1, error: { code } })}\n`, stderr: `${code}\n` });
export const campusHelp = `CampusOS local tools (schemaVersion 1)
doctor --json | fixture [--file <path>]
tasks list [--due-within 7d] | assignments list | schedule today | today
sources list | inbox list [--unprocessed] | changes list
capture --stdin --preview [--title <title>] | capture --file <path> --preview
capture --stdin --confirm [--title <title>] (explicit local persistence)
work set <item-id> <not_started|in_progress|done|archived>
subscriptions list | add --file <rule.json> | preview <consumer> | ack <consumer> <cursor> | revoke <consumer>
watch --after <cursor> (JSONL, persisted local events only)
export calendar --ids <comma-separated ids> --output <path>
host status | host stop | mcp serve
host start --database <existing.sqlite> --account <id> --host-dir <directory> (foreground, read-only cache)
ax status --app dingtalk|wechat|qq|lark (no live probe)
ax capture-visible --app dingtalk|wechat|qq|lark (unsupported; explains manual capture)
Global: --host-dir <directory> --client-id <scoped-client> --timeout <ms> --json
Queries may use --fixture <path> instead of a desktop host.
Queries accept --page-size <1..100> [--cursor <cursor>] for bounded pages; otherwise CLI collects all pages.
Enable the desktop host in the app's local-connection panel. Credentials are granted/revoked there.
CAMPUSOS_LOCAL_HOST=1 is a legacy startup default only before a saved host choice exists.
The independent host never logs in, refreshes sources, reads encrypted Inbox, or writes the selected database.
No real source refresh, chat traversal, external messages or submissions.
`;

export const parseCampusOptions = (argv: string[]): { args: string[]; options: CampusSdkOptions; fixture: string | null } => {
  const args: string[] = []; let fixture: string | null = null;
  const options: CampusSdkOptions = { directory: process.env.CAMPUSOS_HOST_DIR ?? "", clientId: process.env.CAMPUSOS_CLIENT_ID ?? "local-cli", timeoutMs: 5000 };
  for (let i = 0; i < argv.length; i++) {
    const value = argv[i]!;
    if (value === "--json") continue;
    if (["--host-dir", "--client-id", "--timeout", "--fixture"].includes(value)) {
      const next = argv[++i]; if (!next || next.startsWith("--")) throw new Error("INVALID_ARGUMENT");
      if (value === "--host-dir") options.directory = next;
      else if (value === "--client-id") options.clientId = next;
      else if (value === "--fixture") fixture = next;
      else { const time = Number(next); if (!Number.isInteger(time) || time < 1 || time > 60000) throw new Error("INVALID_ARGUMENT"); options.timeoutMs = time; }
    } else args.push(value);
  }
  if (fixture && (options.directory || argv.includes("--client-id"))) throw new Error("INVALID_ARGUMENT");
  return { args, options, fixture };
};
const readText = async (path: string): Promise<string> => {
  if ((await stat(path)).size > 65536) throw new Error("REQUEST_TOO_LARGE");
  const bytes = await readFile(path); if (bytes.length > 65536) throw new Error("REQUEST_TOO_LARGE");
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
};
const stdinText = async (): Promise<string> => {
  const chunks: Buffer[] = []; let bytes = 0;
  for await (const chunk of process.stdin) { const value = Buffer.from(chunk); bytes += value.length; if (bytes > 65536) throw new Error("REQUEST_TOO_LARGE"); chunks.push(value); }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
};

export async function runExtendedCampusCli(argv: string[], fixtureRun: (path: string) => Promise<CliResult>, signal?: AbortSignal): Promise<CliResult | null> {
  if (["help", "--help", "-h"].includes(argv[0] ?? "")) return { exitCode: 0, stdout: campusHelp, stderr: "" };
  let parsed: ReturnType<typeof parseCampusOptions>;
  try { parsed = parseCampusOptions(argv); } catch { return failure("INVALID_ARGUMENT"); }
  const { args, options, fixture } = parsed; options.signal = signal;
  const [command, subcommand, ...tail] = args;
  const query: Record<string, CampusOperation> = { "tasks.list": "tasks.list", "assignments.list": "tasks.list", "sources.list": "sources.list", "inbox.list": "inbox.list", "changes.list": "changes.list", "schedule.today": "today", "today.": "today", "tasks.": "tasks.list" };
  const operation = command === "today" ? "today" : query[`${command}.${subcommand ?? ""}`];
  if (command === "today" && subcommand !== undefined) tail.unshift(subcommand);
  try {
    if (operation) {
      if (command === "today" || (command === "tasks" && !subcommand)) {
        // Preserve the injected M1 host interface for tests and embeddings when no transport was selected.
        if (!options.directory && !fixture) return null;
      }
      const pageArgs: Record<string, unknown> = {};
      const filters: string[] = [];
      for (let i = 0; i < tail.length; i++) {
        const value = tail[i]!;
        if (value === "--page-size" || value === "--cursor") {
          const key = value === "--page-size" ? "pageSize" : "cursor";
          if (key in pageArgs || !tail[i + 1]) return failure("INVALID_ARGUMENT");
          pageArgs[key] = key === "pageSize" ? Number(tail[++i]) : tail[++i];
        } else filters.push(value);
      }
      if (Object.keys(pageArgs).length && (fixture || filters.length)) return failure("INVALID_ARGUMENT");
      tail.splice(0, tail.length, ...filters);
      if (tail.length && !(tail.length === 1 && tail[0] === "--unprocessed") && !(tail.length === 2 && tail[0] === "--due-within" && /^\d+d$/.test(tail[1]!))) return failure("INVALID_ARGUMENT");
      if (tail[0] === "--unprocessed" && operation !== "inbox.list") return failure("INVALID_ARGUMENT");
      if (tail[0] === "--due-within" && operation !== "tasks.list") return failure("INVALID_ARGUMENT");
      let data: unknown;
      if (fixture) {
        if (!["tasks.list", "today", "sources.list", "changes.list"].includes(operation)) return failure("UNSUPPORTED_FIXTURE_QUERY");
        const result = await fixtureRun(fixture); if (result.exitCode) return result;
        const body = JSON.parse(result.stdout) as { data: { projection: { items: unknown[]; sources: unknown[]; pendingChanges: unknown[] } } };
        data = operation === "sources.list" ? body.data.projection.sources : operation === "changes.list" ? body.data.projection.pendingChanges : body.data.projection;
      } else data = Object.keys(pageArgs).length ? await campusRequest(operation, pageArgs, options) : await campusQuery(operation, options);
      if (tail[0] === "--unprocessed") { const state = data as { records: { processed: boolean }[] }; data = { ...state, records: state.records.filter(record => !record.processed) }; }
      if (tail[0] === "--due-within") { const projection = data as { items: { assignment: { dueAt: string | null } }[] }; const horizon = Date.now() + Number(tail[1]!.slice(0, -1)) * 86400000; data = { ...projection, items: projection.items.filter(item => item.assignment.dueAt && Date.parse(item.assignment.dueAt) <= horizon) }; }
      return json(data, fixture ? ["合成 fixture；不是实时来源。"] : []);
    }
    if (command === "host" && subcommand === "status" && tail.length === 0) {
      if (!options.directory) return json({ available: false, requiresDesktopHost: true });
      return json(await campusRequest("host.status", {}, options));
    }
    if (command === "host" && subcommand === "stop" && tail.length === 0 && !fixture) return json(await campusRequest("host.stop", {}, options));
    if (command === "ax" && tail.length === 2 && tail[0] === "--app" && ["dingtalk", "wechat", "qq", "lark"].includes(tail[1]!)) {
      if (subcommand === "status") return json({ app: tail[1], supported: false, permission: "not_assessed", capture: "UNSUPPORTED_UI", fallback: "manual", coverage: "unknown" }, ["没有经授权的应用／会话探针；不会触发系统权限请求或读取窗口。"]);
      if (subcommand === "capture-visible") {
        const message = "当前应用尚无已验证的 AX 读取适配。请在桌面 Inbox 中主动粘贴或选择文件，再预览并确认；不会自动读取聊天。CLI 可在单独获授 capture.preview 的客户端下显式运行：pnpm campus capture --stdin --preview。";
        return {
          exitCode: 2,
          stdout: `${JSON.stringify({ schemaVersion: 1, error: { code: "UNSUPPORTED_UI", message, fallback: "manual" } })}\n`,
          stderr: `${message}\n`
        };
      }
    }
    if (fixture) return failure("INVALID_ARGUMENT");
    if (command === "capture") {
      let title = "主动捕获";
      const flags = args.slice(1);
      const preview = flags.includes("--preview"); const confirm = flags.includes("--confirm");
      if (preview === confirm || (flags.includes("--stdin") === flags.includes("--file"))) return failure("INVALID_ARGUMENT");
      const accepted = new Set(["--stdin", "--preview", "--confirm", "--file", "--title"]);
      for (let i = 0; i < flags.length; i++) {
        const flag = flags[i]!;
        if (!accepted.has(flag)) return failure("INVALID_ARGUMENT");
        if (flag === "--title" || flag === "--file") {
          const value = flags[++i];
          if (!value || value.startsWith("--")) return failure("INVALID_ARGUMENT");
        }
      }
      if (flags.includes("--title")) title = flags[flags.indexOf("--title") + 1]!;
      const text = flags.includes("--file") ? await readText(flags[flags.indexOf("--file") + 1]!) : await stdinText();
      return json(await campusRequest(preview ? "capture.preview" : "capture.confirm", { source: "manual", title, text }, options));
    }
    if (command === "work" && subcommand === "set" && tail.length === 2) return json(await campusRequest("work.set", { itemId: tail[0], state: tail[1] }, options));
    if (command === "subscriptions") {
      if (subcommand === "list" && tail.length === 0) return json(await campusQuery("subscriptions.list", options));
      if (subcommand === "add" && tail[0] === "--file" && tail.length === 2) return json(await campusRequest("subscriptions.set", JSON.parse(await readText(tail[1]!)), options));
      if (subcommand === "preview" && tail.length === 1) return json(await campusRequest("subscriptions.preview", { consumerId: tail[0] }, options));
      if (subcommand === "revoke" && tail.length === 1) return json(await campusRequest("subscriptions.revoke", { consumerId: tail[0] }, options));
      if (subcommand === "ack" && tail.length === 2) return json(await campusRequest("subscriptions.ack", { consumerId: tail[0], cursor: Number(tail[1]) }, options));
    }
    if (command === "export" && subcommand === "calendar" && tail.length === 4 && tail[0] === "--ids" && tail[2] === "--output") {
      const result = await campusRequest("calendar.export", { itemIds: tail[1]!.split(",") }, options) as { ics: string; eventCount: number; warnings: string[] };
      await writeFile(tail[3]!, result.ics, { flag: "wx", mode: 0o600 }); return json({ output: tail[3], eventCount: result.eventCount }, result.warnings);
    }
    return null;
  } catch (error) {
    return failure(error instanceof CampusSdkError ? error.code : error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : "INVALID_ARGUMENT");
  }
}
