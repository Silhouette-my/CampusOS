import { randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { CampusPage } from "./campus-pagination.ts";

export type CampusOperation = "tasks.list" | "today" | "inbox.list" | "sources.list" | "changes.list" | "watch.read" | "capture.preview" | "capture.stage" | "subscriptions.list" | "subscriptions.preview" | "calendar.export" | "work.set" | "changes.ack" | "capture.confirm" | "inbox.process" | "workspace.set" | "subscriptions.set" | "subscriptions.ack" | "subscriptions.revoke" | "host.status" | "host.stop";
export class CampusSdkError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; }
}
/** Snapshot cursors fail on concurrent changes; callers explicitly restart rather than mix revisions. */
export async function* campusPages(operation: CampusOperation, options: CampusSdkOptions, pageSize = 50): AsyncGenerator<CampusPage> {
  let cursor: string | undefined;
  let snapshot: string | undefined;
  const seen = new Set<string>();
  do {
    const page = await campusRequest(operation, { pageSize, ...(cursor ? { cursor } : {}) }, options) as CampusPage;
    if (!page || !page.page || !["object", "array"].includes(page.page.kind) || typeof page.page.snapshot !== "string" ||
        !page.data || typeof page.data !== "object" || (page.page.nextCursor !== null && typeof page.page.nextCursor !== "string") ||
        (snapshot !== undefined && snapshot !== page.page.snapshot)) throw new CampusSdkError("INVALID_RESPONSE");
    snapshot = page.page.snapshot;
    cursor = page.page.nextCursor ?? undefined;
    if (cursor && seen.has(cursor)) throw new CampusSdkError("INVALID_RESPONSE");
    if (cursor) seen.add(cursor);
    yield page;
  } while (cursor);
}
export async function campusQuery(operation: CampusOperation, options: CampusSdkOptions): Promise<unknown> {
  let result: CampusPage["data"] | undefined;
  for await (const page of campusPages(operation, options)) {
    if (result === undefined) result = page.data;
    else if (Array.isArray(result) && Array.isArray(page.data)) result.push(...page.data);
    else if (!Array.isArray(result) && !Array.isArray(page.data)) {
      for (const [key, value] of Object.entries(page.data)) if (Array.isArray(value)) (result[key] as unknown[]).push(...value);
    } else throw new CampusSdkError("INVALID_RESPONSE");
  }
  return result;
}
export type CampusSdkOptions = { directory: string; clientId?: string; timeoutMs?: number; signal?: AbortSignal };
export async function campusRequest(operation: CampusOperation, args: Record<string, unknown>, options: CampusSdkOptions): Promise<unknown> {
  if (!options.directory) throw new CampusSdkError("HOST_UNAVAILABLE");
  if (options.signal?.aborted) throw new CampusSdkError("CANCELLED");
  const clientId = options.clientId ?? "local-cli";
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(clientId)) throw new CampusSdkError("PERMISSION_DENIED");
  const tokenPath = join(options.directory, clientId === "local-cli" ? "token" : `client-${clientId}.json`);
  let token: string;
  try {
    const [directory, credential] = await Promise.all([lstat(options.directory), lstat(tokenPath)]);
    if (options.signal?.aborted) throw new CampusSdkError("CANCELLED");
    if (!directory.isDirectory() || directory.isSymbolicLink() || directory.uid !== process.getuid?.() || (directory.mode & 0o077) !== 0 || !credential.isFile() || credential.isSymbolicLink() || credential.uid !== directory.uid || (credential.mode & 0o077) !== 0) throw new CampusSdkError("PERMISSION_DENIED");
    const stored = JSON.parse(await readFile(tokenPath, "utf8")) as { version?: number; token?: string; clientId?: string; scopes?: string[] };
    if (options.signal?.aborted) throw new CampusSdkError("CANCELLED");
    if (stored.version !== 1 || typeof stored.token !== "string" || stored.clientId !== clientId || !Array.isArray(stored.scopes) || !stored.scopes.includes(operation)) throw new CampusSdkError("PERMISSION_DENIED");
    token = stored.token;
    if (!/^[a-f0-9]{64}$/.test(token)) throw new CampusSdkError("PERMISSION_DENIED");
  } catch (error) {
    if (options.signal?.aborted) throw new CampusSdkError("CANCELLED");
    if (error instanceof CampusSdkError) throw error;
    if (clientId !== "local-cli" && (error as NodeJS.ErrnoException).code === "ENOENT" && (error as NodeJS.ErrnoException).path === tokenPath) throw new CampusSdkError("PERMISSION_DENIED");
    throw new CampusSdkError("HOST_UNAVAILABLE");
  }
  const id = randomUUID();
  const payload = JSON.stringify({ version: 1, id, clientId, token, operation, args });
  if (Buffer.byteLength(payload) > 65536) throw new CampusSdkError("REQUEST_TOO_LARGE");
  return new Promise((resolve, reject) => {
    const socket = createConnection(join(options.directory, "host.sock"));
    let input = "";
    const decoder = new StringDecoder("utf8");
    let bytes = 0;
    let settled = false;
    const finish = (error: CampusSdkError | null, value?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);
      socket.destroy();
      if (error) reject(error); else resolve(value);
    };
    const abort = () => finish(new CampusSdkError("CANCELLED"));
    const timeout = setTimeout(() => finish(new CampusSdkError("TIMEOUT")), options.timeoutMs ?? 5000);
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    socket.on("connect", () => socket.write(`${payload}\n`));
    socket.on("error", () => finish(new CampusSdkError("HOST_UNAVAILABLE")));
    socket.on("end", () => { if (!settled) finish(new CampusSdkError("INVALID_RESPONSE")); });
    socket.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 65536) { finish(new CampusSdkError("RESPONSE_TOO_LARGE")); return; }
      input += decoder.write(chunk);
      if (!input.includes("\n")) return;
      try {
        const response = JSON.parse(input.trim()) as { version: number; id: string; data?: unknown; error?: { code?: string } };
        if (response.version !== 1 || response.id !== id) throw new Error("Invalid envelope");
        finish(response.error ? new CampusSdkError(response.error.code ?? "INTERNAL_ERROR") : null, response.data);
      } catch { finish(new CampusSdkError("INVALID_RESPONSE")); }
    });
  });
}
/** Polls persisted outbox only. It never refreshes connectors or starts a host. */
export async function* campusWatch(args: Record<string, unknown>, options: CampusSdkOptions & { intervalMs?: number }): AsyncGenerator<unknown> {
  if (!Number.isInteger(args.after) || Number(args.after) < 0) throw new CampusSdkError("INVALID_REQUEST");
  let after = args.after as number;
  while (!options.signal?.aborted) {
    const response = await campusRequest("watch.read", { ...args, after }, options) as { events?: unknown[]; nextCursor?: number; gap?: boolean };
    if (!response || !Array.isArray(response.events) || !Number.isInteger(response.nextCursor) || response.nextCursor! < after || typeof response.gap !== "boolean") throw new CampusSdkError("INVALID_RESPONSE");
    for (const event of response.events) yield event;
    after = response.nextCursor!;
    if (response.gap) yield { kind: "source.gap", cursor: after };
    if (options.signal?.aborted) break;
    await new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); options.signal?.removeEventListener("abort", done); resolve(); };
      const timer = setTimeout(done, options.intervalMs ?? 1000);
      options.signal?.addEventListener("abort", done, { once: true });
    });
  }
}
