import { z } from "zod";
import type { TodoHubItem } from "../../../shared/src/hubTodoHub";

const short = z.string().max(4096);
const mediaSchema = z.strictObject({ kind: z.string().min(1).max(64), fileName: short.nullable(), localPath: short.nullable() });
export const todoHubOriginSchema = z.strictObject({
  provider: z.literal("todohub"), databasePath: z.string().min(1).max(4096), key: z.string().min(1).max(8192),
  source: z.string().min(1).max(64), chatId: short, chatName: short, chatType: short, messageId: short,
  sender: short, messageAt: short, rawDeadline: short.nullable(), score: z.number().int(), reasons: z.array(short).max(100),
  needsConfirm: z.boolean(), llmUsed: z.boolean(), upstreamStatus: z.enum(["open", "done", "ignored"]),
  upstreamUpdatedAt: short, media: mediaSchema.nullable()
});

const snapshotTodoSchema = z.strictObject({
  key: z.string().min(1).max(8192), source: z.string().min(1).max(64), chat_id: short, chat_name: short,
  chat_type: short, msg_id: short, sender: short, ts: short, deadline: short.nullable(),
  deadline_precision: z.literal("unverified"), summary: z.string().min(1).max(4096), excerpt: z.string().max(65536),
  score: z.number().int(), reasons: z.array(short).max(100), needs_confirm: z.boolean(), llm_used: z.boolean(),
  status: z.enum(["open", "done", "ignored"]), created_at: short, updated_at: short,
  media: z.strictObject({ kind: z.string().min(1).max(64), file_name: short.nullable(), local_path: short.nullable() }).nullable()
});
export const todoHubSnapshotSchema = z.strictObject({
  kind: z.literal("todohub.snapshot"), schema_version: z.literal(1), database_path: z.string().min(1).max(4096),
  generated_at: z.iso.datetime({ offset: true }), complete: z.literal(true), count: z.number().int().min(0).max(10000),
  todos: z.array(snapshotTodoSchema).max(10000)
}).superRefine((value, context) => {
  if (value.count !== value.todos.length) context.addIssue({ code: "custom", message: "Snapshot count does not match rows" });
  if (new Set(value.todos.map(row => row.key)).size !== value.todos.length) context.addIssue({ code: "custom", message: "Duplicate source keys" });
  if (value.todos.some(row => row.key !== `${row.source}:${row.chat_id}:${row.msg_id}`)) context.addIssue({ code: "custom", message: "Source key does not match message identity" });
});

export const todoHubItem = (row: z.infer<typeof snapshotTodoSchema>): TodoHubItem => ({
  key: row.key, source: row.source, chatId: row.chat_id, chatName: row.chat_name, chatType: row.chat_type,
  messageId: row.msg_id, sender: row.sender, messageAt: row.ts, rawDeadline: row.deadline,
  summary: row.summary, excerpt: row.excerpt, score: row.score, reasons: row.reasons,
  needsConfirm: row.needs_confirm, llmUsed: row.llm_used, status: row.status,
  createdAt: row.created_at, updatedAt: row.updated_at,
  media: row.media ? { kind: row.media.kind, fileName: row.media.file_name, localPath: row.media.local_path } : null
});
