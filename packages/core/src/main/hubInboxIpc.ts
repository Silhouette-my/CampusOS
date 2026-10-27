import { dialog, safeStorage } from "electron";
import { readFile, stat } from "node:fs/promises";
import { extname, basename } from "node:path";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { LocalTaskInput } from "@campusos/shared";
import type { CapturePreview } from "../../../shared/src/hubInbox";
import { registerTrustedIpcHandler } from "./trustedIpc";
import { adoptInboxCandidateSchema, createInboxService, type LocalStateStorage } from "./hubInboxService";
import { isSecureStorageAvailable } from "./secureStorage";

export const createInboxController = (options: {
  storage: LocalStateStorage;
  accountId: () => Promise<string>;
  itemIds: (accountId: string) => string[];
  saveTask: (input: LocalTaskInput) => string;
  onChanged: () => void | Promise<void>;
  onPendingChanged?: () => void;
}) => {
  const service = createInboxService(options.storage, {
    encode: (text) => {
      if (!isSecureStorageAvailable()) throw new Error("PERMISSION_REQUIRED: 系统安全存储不可用，正文不会明文保存。");
      return safeStorage.encryptString(text).toString("base64");
    },
    decode: (text) => safeStorage.decryptString(Buffer.from(text, "base64"))
  });
  // One explicit browser handoff, held in memory only. It is never a saved Inbox record.
  let pending: { id: string; accountId: string; preview: CapturePreview; expiresAt: number } | null = null;
  let pendingTimer: NodeJS.Timeout | undefined;
  const clearPending = () => { pending = null; clearTimeout(pendingTimer); pendingTimer = undefined; };
  const pendingFor = (accountId: string) => {
    if (pending && (pending.accountId !== accountId || pending.expiresAt <= Date.now())) clearPending();
    return pending;
  };
  const takePending = async (value: unknown) => {
    const input = z.strictObject({ id: z.string().uuid(), expectedAccountId: z.string().min(1) }).parse(value);
    const account = await options.accountId();
    if (account !== input.expectedAccountId) throw new Error("ACCOUNT_CHANGED");
    const current = pendingFor(account);
    if (!current || current.id !== input.id) throw new Error("PENDING_CAPTURE_EXPIRED");
    clearPending();
    options.onPendingChanged?.();
    return current;
  };
  return {
    stage: async (input: unknown, expectedAccountId: string) => {
      if (await options.accountId() !== expectedAccountId) throw new Error("ACCOUNT_CHANGED");
      const preview = service.preview(input);
      if (await options.accountId() !== expectedAccountId) throw new Error("ACCOUNT_CHANGED");
      if (pendingFor(expectedAccountId)) throw new Error("PENDING_CAPTURE_EXISTS");
      pending = { id: randomUUID(), accountId: expectedAccountId, preview, expiresAt: Date.now() + 5 * 60_000 };
      pendingTimer = setTimeout(() => { clearPending(); options.onPendingChanged?.(); }, 5 * 60_000);
      pendingTimer.unref();
      options.onPendingChanged?.();
      return { staged: true as const, id: pending.id, expiresAt: new Date(pending.expiresAt).toISOString() };
    },
    pending: async () => {
      const current = pendingFor(await options.accountId());
      return current ? { id: current.id, accountId: current.accountId, title: current.preview.title, expiresAt: new Date(current.expiresAt).toISOString() } : null;
    },
    reviewPending: async (input: unknown) => {
      const current = await takePending(input);
      return current.preview;
    },
    discardPending: async (input: unknown) => {
      await takePending(input);
    },
    load: async (expectedAccountId?: string) => { const account = await options.accountId(); if (expectedAccountId && account !== expectedAccountId) throw new Error("ACCOUNT_CHANGED"); return service.load(account); },
    preview: (input: unknown) => service.preview(input),
    mutate: async (input: unknown, expectedAccountId?: string) => {
      const account = await options.accountId();
      if (expectedAccountId && account !== expectedAccountId) throw new Error("ACCOUNT_CHANGED");
      const result = service.mutate(account, input, options.itemIds(account));
      try { await options.onChanged(); }
      catch (cause) {
        if (await options.accountId() !== account) throw new Error("ACCOUNT_CHANGED");
        throw new Error("SAVED_REFRESH_FAILED: 入箱更改已保存，界面刷新未完成。请刷新入箱，不要重复保存。", { cause });
      }
      if (await options.accountId() !== account) throw new Error("ACCOUNT_CHANGED");
      return result;
    },
    schedule: async (input: unknown) => {
      const action = z.strictObject({ id: z.string().min(1), expectedRevision: z.number().int().nonnegative(), title: z.string().trim().min(1).max(300), startAt: z.iso.datetime({ offset: true }), endAt: z.iso.datetime({ offset: true }) }).parse(input);
      if (Date.parse(action.endAt) <= Date.parse(action.startAt)) throw new Error("INVALID_ARGUMENT: 结束时间必须晚于开始时间。");
      const account = await options.accountId();
      const updated = options.storage.transaction(() => {
      const state = service.load(account);
      const record = state.records.find(record => record.id === action.id);
      if (state.revision !== action.expectedRevision || !record || record.scheduledTaskId || record.candidates?.some(candidate => candidate.scheduledTaskId)) throw new Error("STALE_DATA: 请重新加载并确认候选。");
      const taskId = options.saveTask({ title: action.title, description: "用户确认的入箱候选；原文保留在受保护入箱中。", startAt: action.startAt, endAt: action.endAt,
        timeSpentMinutes: 0, timeNeededMinutes: 0, location: "", breakable: false, blocksPlanning: false, type: "fixed", repeatType: "norepeat", repeatPeriod: 1, repeatEndsOn: action.endAt.slice(0, 10) });
      return service.markScheduled(account, action.id, action.expectedRevision, taskId);
      });
      await options.onChanged();
      if (await options.accountId() !== account) throw new Error("ACCOUNT_CHANGED");
      return updated;
    },
    adoptCandidate: async (input: unknown) => {
      const action = adoptInboxCandidateSchema.parse(input);
      const account = await options.accountId();
      if (account !== action.expectedAccountId) throw new Error("ACCOUNT_CHANGED");
      const updated = service.adoptCandidate(account, action, candidate => options.saveTask({
        title: candidate.title, courseName: candidate.courseName,
        description: `用户逐项确认的入箱候选；原文依据保留在受保护入箱记录 ${action.id} 中。`,
        startAt: candidate.startAt, endAt: candidate.endAt, type: candidate.type,
        timeSpentMinutes: 0, timeNeededMinutes: 0, location: "", breakable: false, blocksPlanning: false,
        repeatType: "norepeat", repeatPeriod: 1, repeatEndsOn: candidate.endAt.slice(0, 10), reminderMode: "global"
      }));
      try { await options.onChanged(); }
      catch (cause) {
        if (await options.accountId() !== account) throw new Error("ACCOUNT_CHANGED");
        throw new Error("SAVED_REFRESH_FAILED: 候选已加入待办，界面刷新未完成。请刷新入箱，不要重复创建。", { cause });
      }
      if (await options.accountId() !== account) throw new Error("ACCOUNT_CHANGED");
      return updated;
    },
    importFile: async () => {
      const account = await options.accountId();
      const selected = await dialog.showOpenDialog({ properties: ["openFile"], filters: [{ name: "文字", extensions: ["txt", "md"] }] });
      if (selected.canceled) return null;
      const path = selected.filePaths[0]!;
      const info = await stat(path);
      if (!info.isFile() || info.size > 65536 || ![".txt", ".md"].includes(extname(path).toLowerCase())) throw new Error("INVALID_ARGUMENT: 请选择 64 KiB 以内的 TXT/Markdown 文件。");
      const bytes = await readFile(path);
      if (bytes.length > 65536) throw new Error("INVALID_ARGUMENT: 文件过大。");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (await options.accountId() !== account) throw new Error("ACCOUNT_CHANGED");
      return service.preview({ text, title: basename(path), source: "manual" });
    }
  };
};
export const registerInboxHandlers = (controller: ReturnType<typeof createInboxController>): void => {
  registerTrustedIpcHandler("campusos:inbox:pending", () => controller.pending());
  registerTrustedIpcHandler("campusos:inbox:review-pending", (input: unknown) => controller.reviewPending(input));
  registerTrustedIpcHandler("campusos:inbox:discard-pending", (input: unknown) => controller.discardPending(input));
  registerTrustedIpcHandler("campusos:inbox:load", () => controller.load());
  registerTrustedIpcHandler("campusos:inbox:preview", (input: unknown) => controller.preview(input));
  registerTrustedIpcHandler("campusos:inbox:mutate", (input: unknown) => controller.mutate(input));
  registerTrustedIpcHandler("campusos:inbox:schedule", (input: unknown) => controller.schedule(input));
  registerTrustedIpcHandler("campusos:inbox:adopt-candidate", (input: unknown) => controller.adoptCandidate(input));
  registerTrustedIpcHandler("campusos:inbox:import-file", () => controller.importFile());
};
