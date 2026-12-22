import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { TodoHubOrigin } from "../../../shared/src/hubTodoHub";
import type { TodoHubBridge, TodoHubConnectionState, TodoHubPaths, TodoHubPreview } from "../shared/hubTodoHubBridge";
import { createInboxService, type LocalStateStorage, type PayloadCodec } from "./hubInboxService";
import { todoHubItem, todoHubSnapshotSchema } from "./hubTodoHubSchema";

const pathsSchema = z.strictObject({ executablePath: z.string().min(1).max(4096), databasePath: z.string().min(1).max(4096) });
const accountRequest = z.strictObject({ expectedAccountId: z.string().min(1).max(2048) });
const configureSchema = pathsSchema.extend({ expectedAccountId: z.string().min(1).max(2048) });
const importSchema = accountRequest.extend({ previewId: z.string().uuid(), keys: z.array(z.string().min(1).max(8192)).min(1).max(1000) })
  .refine(value => new Set(value.keys).size === value.keys.length, "Duplicate import keys");
const sourceStateSchema = z.strictObject({
  version: z.literal(1), accountId: z.string(), connectionVersion: z.string(), connection: pathsSchema.nullable(),
  receipts: z.array(z.strictObject({ databasePath: z.string(), key: z.string(), recordId: z.string(), updatedAt: z.string() })).max(20000)
});
type SourceState = z.infer<typeof sourceStateSchema>;
type RunSnapshot = (paths: TodoHubPaths, signal: AbortSignal) => Promise<string>;
const byteLimit = 20 * 1024 * 1024;

/** Fixed command and argv only. Source stderr may contain private text and is not surfaced. */
export const runTodoHubSnapshot: RunSnapshot = (paths, signal) => new Promise((resolve, reject) => {
  if (signal.aborted) { reject(new Error("SOURCE_CANCELLED: 来源配置已变化，请重新刷新。")); return; }
  const child = spawn(paths.executablePath, ["--db", paths.databasePath, "snapshot"], {
    shell: false, stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }
  });
  const chunks: Buffer[] = [];
  let bytes = 0;
  let settled = false;
  const finish = (error?: Error) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    if (error) reject(error);
    else {
      try { resolve(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
      catch { reject(new Error("INVALID_SNAPSHOT: todohub 返回的快照不是有效UTF-8。")); }
    }
  };
  const abort = () => { child.kill(); finish(new Error("SOURCE_CANCELLED: 来源配置已变化，请重新刷新。")); };
  const timer = setTimeout(() => { child.kill(); finish(new Error("SOURCE_TIMEOUT: 读取候选超时，请在终端检查 todohub snapshot。")); }, 15000);
  timer.unref();
  signal.addEventListener("abort", abort, { once: true });
  child.stdout.on("data", (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > byteLimit) { child.kill(); finish(new Error("OUTPUT_LIMIT: 候选快照超过20MiB，本次未导入任何条目。")); return; }
    chunks.push(chunk);
  });
  child.on("error", () => finish(new Error("SOURCE_UNAVAILABLE: 无法启动所选 todohub 命令。")));
  child.on("close", code => finish(code === 0 ? undefined : new Error("SOURCE_READ_FAILED: todohub 未能返回完整快照，请在终端检查所选命令和候选库。")));
});

export const canonicalTodoHubPaths = async (value: TodoHubPaths): Promise<TodoHubPaths> => {
  const parsed = pathsSchema.parse(value);
  if (!isAbsolute(parsed.executablePath) || !isAbsolute(parsed.databasePath)) throw new Error("INVALID_ARGUMENT: 请输入命令和候选库的绝对路径。");
  try {
    const [executablePath, databasePath] = await Promise.all([realpath(parsed.executablePath), realpath(parsed.databasePath)]);
    const [executable, database] = await Promise.all([stat(executablePath), stat(databasePath)]);
    if (!executable.isFile() || !database.isFile()) throw new Error("SOURCE_PATH_INVALID");
    await access(executablePath, constants.X_OK);
    return { executablePath, databasePath };
  } catch (cause) {
    if (cause instanceof z.ZodError) throw cause;
    throw new Error("SOURCE_PATH_INVALID: 请选择已存在的可执行 todohub 命令和候选数据库；不会自动创建或迁移。", { cause });
  }
};

/** One configured cache per CampusOS account; importing never runs source scans or changes source status. */
export const createTodoHubController = (options: {
  storage: LocalStateStorage; codec: PayloadCodec; accountId: () => Promise<string>;
  onChanged: () => void | Promise<void>;
  run?: RunSnapshot; canonicalPaths?: typeof canonicalTodoHubPaths; now?: () => number; home?: string;
}) => {
  const now = options.now ?? Date.now;
  const runner = options.run ?? runTodoHubSnapshot;
  const canonicalPaths = options.canonicalPaths ?? canonicalTodoHubPaths;
  const inbox = createInboxService(options.storage, options.codec, () => new Date(now()).toISOString());
  let observedAccount: string | null = null;
  let generation = 0;
  let pending: (TodoHubPreview & { connectionVersion: string }) | null = null;
  let pendingTimer: NodeJS.Timeout | undefined;
  let running: AbortController | null = null;
  const clear = () => {
    generation++;
    pending = null;
    clearTimeout(pendingTimer); pendingTimer = undefined;
    running?.abort(); running = null;
  };
  const account = async (expected?: string): Promise<string> => {
    const current = await options.accountId();
    if (observedAccount !== current) { clear(); observedAccount = current; }
    if (expected && current !== expected) throw new Error("ACCOUNT_CHANGED");
    return current;
  };
  const loadSource = (accountId: string): SourceState => {
    const envelope = options.storage.loadHubLocalState(accountId, "todohub-source");
    if (envelope === null) return { version: 1, accountId, connectionVersion: "unconfigured", connection: null, receipts: [] };
    const protectedValue = z.strictObject({ protectedPayload: z.string() }).parse(envelope);
    const value = sourceStateSchema.parse(JSON.parse(options.codec.decode(protectedValue.protectedPayload)));
    if (value.accountId !== accountId) throw new Error("ACCOUNT_CHANGED");
    return value;
  };
  const saveSource = (value: SourceState) => {
    sourceStateSchema.parse(value);
    options.storage.saveHubLocalState(value.accountId, "todohub-source", {
      protectedPayload: options.codec.encode(JSON.stringify(value))
    }, new Date(now()).toISOString());
  };
  const stateFor = async (accountId: string): Promise<TodoHubConnectionState> => {
    const suggestedPaths = {
      executablePath: join(options.home ?? homedir(), ".local", "bin", "todohub"),
      databasePath: join(options.home ?? homedir(), ".local", "share", "todohub", "todohub.db")
    };
    const available = async (path: string, mode: number): Promise<boolean> => {
      try {
        if (!(await stat(path)).isFile()) return false;
        await access(path, mode);
        return true;
      } catch (cause) {
        const code = (cause as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "EACCES" || code === "EPERM") return false;
        throw cause;
      }
    };
    const checks = await Promise.all([
      available(suggestedPaths.executablePath, constants.X_OK),
      available(suggestedPaths.databasePath, constants.R_OK)
    ]);
    await account(accountId);
    return { accountId, connection: loadSource(accountId).connection, suggestedPaths, suggestedAvailable: checks.every(Boolean) };
  };
  const bridge: TodoHubBridge = {
    load: async () => stateFor(await account()),
    configure: async value => {
      const input = configureSchema.parse(value);
      const accountId = await account(input.expectedAccountId);
      clear();
      const version = generation;
      const paths = await canonicalPaths({ executablePath: input.executablePath, databasePath: input.databasePath });
      await account(accountId);
      if (version !== generation) throw new Error("STALE_SOURCE: 来源配置已变化，请重新配置。");
      options.storage.transaction(() => saveSource({ ...loadSource(accountId), connection: paths, connectionVersion: randomUUID() }));
      return stateFor(accountId);
    },
    disconnect: async value => {
      const input = accountRequest.parse(value);
      const accountId = await account(input.expectedAccountId);
      clear();
      options.storage.transaction(() => saveSource({ ...loadSource(accountId), connection: null, connectionVersion: randomUUID() }));
      return stateFor(accountId);
    },
    preview: async value => {
      const input = accountRequest.parse(value);
      const accountId = await account(input.expectedAccountId);
      clear();
      const version = generation;
      const source = loadSource(accountId);
      if (!source.connection) throw new Error("SOURCE_NOT_CONFIGURED: 请先保存 todohub 连接。");
      const paths = await canonicalPaths(source.connection);
      await account(accountId);
      if (version !== generation) throw new Error("STALE_SOURCE: 来源配置已变化，请重新刷新。");
      if (paths.databasePath !== source.connection.databasePath || paths.executablePath !== source.connection.executablePath) throw new Error("SOURCE_PATH_CHANGED: 来源文件位置已变化，请重新配置。");
      const abort = new AbortController(); running = abort;
      let stdout: string;
      try { stdout = await runner(paths, abort.signal); }
      finally { if (running === abort) running = null; }
      await account(accountId);
      if (version !== generation || loadSource(accountId).connectionVersion !== source.connectionVersion) throw new Error("STALE_SOURCE: 来源配置已变化，请重新刷新。");
      if (Buffer.byteLength(stdout, "utf8") > byteLimit) throw new Error("OUTPUT_LIMIT: 候选快照过大，本次未导入任何条目。");
      let snapshot: z.infer<typeof todoHubSnapshotSchema>;
      try { snapshot = todoHubSnapshotSchema.parse(JSON.parse(stdout)); }
      catch { throw new Error("INVALID_SNAPSHOT: todohub 快照格式不匹配或不完整，请升级所选入口。"); }
      if (snapshot.database_path !== paths.databasePath) throw new Error("SOURCE_MISMATCH: 返回的候选库与所选路径不一致。");
      const currentInbox = inbox.load(accountId);
      const receipts = new Map(source.receipts.filter(receipt => receipt.databasePath === paths.databasePath).map(receipt => [receipt.key, receipt]));
      const preview: TodoHubPreview = {
        id: randomUUID(), accountId, databasePath: paths.databasePath, generatedAt: snapshot.generated_at,
        expiresAt: new Date(now() + 5 * 60_000).toISOString(),
        rows: snapshot.todos.map(raw => {
          const row = todoHubItem(raw);
          const receipt = receipts.get(row.key);
          const blockedReason = receipt ? "已导入；不会覆盖已有编辑或重新创建已清理的记录。" : row.status !== "open" ? "来源已完成或已忽略，不作为新候选导入。" : !row.excerpt.trim() ? "缺少可核对的原文片段，不能导入。" : null;
          return { ...row, imported: !!receipt, recordId: receipt && currentInbox.records.some(record => record.id === receipt.recordId) ? receipt.recordId : null,
            changedSinceImport: !!receipt && receipt.updatedAt !== row.updatedAt, canImport: blockedReason === null, blockedReason };
        })
      };
      pending = { ...preview, connectionVersion: source.connectionVersion };
      pendingTimer = setTimeout(() => { pending = null; pendingTimer = undefined; }, 5 * 60_000); pendingTimer.unref();
      return structuredClone(preview);
    },
    importSelected: async value => {
      const input = importSchema.parse(value);
      const accountId = await account(input.expectedAccountId);
      const selected = pending;
      if (!selected || selected.id !== input.previewId || selected.accountId !== accountId || Date.parse(selected.expiresAt) <= now()) throw new Error("PREVIEW_EXPIRED: 预览已失效，请重新刷新。");
      const source = loadSource(accountId);
      if (!source.connection || source.connectionVersion !== selected.connectionVersion || source.connection.databasePath !== selected.databasePath) throw new Error("STALE_SOURCE: 来源配置已变化，请重新刷新。");
      const rows = new Map(selected.rows.map(row => [row.key, row]));
      if (input.keys.some(key => !rows.has(key))) throw new Error("INVALID_ARGUMENT: 所选候选不在本次预览中。");
      const result = options.storage.transaction(() => {
        const saved = loadSource(accountId);
        const receipts = new Map(saved.receipts.filter(receipt => receipt.databasePath === selected.databasePath).map(receipt => [receipt.key, receipt]));
        let skipped = 0;
        const entries = input.keys.flatMap(key => {
          if (receipts.has(key)) { skipped++; return []; }
          const row = rows.get(key)!;
          if (row.status !== "open" || !row.excerpt.trim()) throw new Error("INVALID_ARGUMENT: 所选候选缺少原文或来源已处理。");
          const origin: TodoHubOrigin = { provider: "todohub", databasePath: selected.databasePath, key: row.key, source: row.source,
            chatId: row.chatId, chatName: row.chatName, chatType: row.chatType, messageId: row.messageId, sender: row.sender,
            messageAt: row.messageAt, rawDeadline: row.rawDeadline, score: row.score, reasons: row.reasons, needsConfirm: row.needsConfirm,
            llmUsed: row.llmUsed, upstreamStatus: row.status, upstreamUpdatedAt: row.updatedAt, media: row.media };
          return [{ title: row.summary, excerpt: row.excerpt, origin }];
        });
        if (saved.receipts.length + entries.length > 20000) throw new Error("CAPACITY_REACHED: 已达到来源导入记录上限，本次未导入。");
        const state = inbox.importTodoHub(accountId, entries);
        const appended = entries.length ? state.records.slice(-entries.length) : [];
        entries.forEach((entry, index) => saved.receipts.push({ databasePath: selected.databasePath, key: entry.origin.key,
          recordId: appended[index]!.id, updatedAt: entry.origin.upstreamUpdatedAt }));
        if (entries.length) saveSource(saved);
        return { state, imported: entries.length, skipped };
      });
      if (result.imported) {
        try { await options.onChanged(); }
        catch (cause) {
          await account(accountId);
          throw new Error("SAVED_REFRESH_FAILED: 候选已保存到入箱，界面刷新失败；请刷新入箱，不要重复创建。", { cause });
        }
      }
      await account(accountId);
      return result;
    }
  };
  return { ...bridge, close: clear };
};
