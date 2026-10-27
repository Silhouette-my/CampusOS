import { createHash } from "node:crypto";

export const pagedOperations = ["tasks.list", "today", "inbox.list", "sources.list", "changes.list", "subscriptions.list"] as const;
export type CampusPage = {
  data: Record<string, unknown> | unknown[];
  page: { kind: "object" | "array"; snapshot: string; total: number; nextCursor: string | null };
};
export function parsePageArgs(args: Record<string, unknown>): { pageSize: number; cursor?: string } | null {
  if (Object.keys(args).length === 0) return null;
  if (Object.keys(args).some(key => key !== "pageSize" && key !== "cursor") ||
      (args.pageSize !== undefined && (!Number.isInteger(args.pageSize) || Number(args.pageSize) < 1 || Number(args.pageSize) > 100)) ||
      (args.cursor !== undefined && (typeof args.cursor !== "string" || args.cursor.length > 1024))) throw new Error("INVALID_REQUEST");
  return { pageSize: args.pageSize as number ?? 50, ...(args.cursor !== undefined ? { cursor: args.cursor as string } : {}) };
}

/** Pages top-level collections without dropping metadata or splitting a single record. */
export function pageCampusData(data: unknown, scope: string, args: { pageSize: number; cursor?: string }): CampusPage {
  if (!data || typeof data !== "object") throw new Error("INVALID_RESPONSE");
  const kind = Array.isArray(data) ? "array" : "object";
  const snapshot = createHash("sha256").update(scope).update(JSON.stringify(data)).digest("hex");
  let offset = 0;
  if (args.cursor !== undefined) {
    let cursor: { snapshot?: unknown; offset?: unknown };
    try { cursor = JSON.parse(Buffer.from(args.cursor, "base64url").toString("utf8")); }
    catch { throw new Error("INVALID_CURSOR"); }
    if (!cursor || typeof cursor !== "object" || typeof cursor.snapshot !== "string" || !Number.isInteger(cursor.offset) || Number(cursor.offset) < 0) throw new Error("INVALID_CURSOR");
    if (cursor.snapshot !== snapshot) throw new Error("CURSOR_EXPIRED");
    offset = Number(cursor.offset);
  }
  const entries: { key: string; value: unknown }[] = kind === "array"
    ? (data as unknown[]).map(value => ({ key: "", value }))
    : Object.entries(data).flatMap(([key, value]) => Array.isArray(value) ? value.map(item => ({ key, value: item })) : []);
  if (offset > entries.length) throw new Error("INVALID_CURSOR");
  const partial: Record<string, unknown> | unknown[] = kind === "array" ? [] : Object.fromEntries(Object.entries(data).map(([key, value]) => [key, Array.isArray(value) ? [] : value]));
  const result: CampusPage = { data: partial, page: { kind, snapshot, total: entries.length, nextCursor: null } };
  let end = offset;
  // Leave room for transport/MCP envelopes and the bounded cursor.
  const byteLimit = 48 * 1024;
  if (Buffer.byteLength(JSON.stringify(result)) > byteLimit) throw new Error("RECORD_TOO_LARGE");
  for (const entry of entries.slice(offset, offset + args.pageSize)) {
    const list = Array.isArray(partial) ? partial : partial[entry.key] as unknown[];
    list.push(entry.value);
    if (Buffer.byteLength(JSON.stringify(result)) > byteLimit) {
      list.pop();
      if (end === offset) throw new Error("RECORD_TOO_LARGE");
      break;
    }
    end++;
  }
  if (end < entries.length) result.page.nextCursor = Buffer.from(JSON.stringify({ snapshot, offset: end })).toString("base64url");
  return result;
}
