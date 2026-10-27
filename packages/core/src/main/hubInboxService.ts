import { randomUUID } from "node:crypto";
import { z } from "zod";
import { createInbox, previewCapture, type CaptureInput, type HubInboxState } from "../../../shared/src/hubInbox";
import { inboxRecordCandidates, MAX_INBOX_CANDIDATES, type InboxCandidate, type InboxCandidateFields } from "../../../shared/src/hubInboxCandidates";
import type { InboxAction } from "../shared/hubInboxBridge";
import { appendHubEvents, type HubEvent } from "../../../shared/src/hubSubscriptions";
import type { TodoHubOrigin } from "../../../shared/src/hubTodoHub";
import { todoHubOriginSchema } from "./hubTodoHubSchema";
import { loadHubOutbox, saveHubOutbox } from "./hubEventStore";

const id = z.string().min(1).max(2048);
const inputSchema = z.strictObject({ text: z.string().min(1).max(65536), title: z.string().trim().min(1).max(300), source: z.enum(["manual", "news"]), sourceRef: z.string().max(2048).optional() });
const previewSchema = inputSchema.extend({ proposedDueAt: z.string().nullable(), evidence: z.string().nullable(), warnings: z.array(z.string()) });
const evidenceSchema = z.strictObject({ start: z.number().int().min(0).max(65536), end: z.number().int().min(1).max(65536), text: z.string().min(1).max(65536) });
const candidateFieldsSchema = z.strictObject({ title: z.string().trim().min(1).max(300), courseName: z.string().trim().min(1).max(100).nullable(), type: z.enum(["deadline", "fixed"]), startAt: z.iso.datetime({ offset: true }).nullable(), endAt: z.iso.datetime({ offset: true }).nullable() });
const candidateProposalSchema = candidateFieldsSchema.extend({ evidence: evidenceSchema, timeEvidence: evidenceSchema.nullable(), warnings: z.array(z.string().max(1000)).max(20) });
const candidateSchema = candidateProposalSchema.extend({ id, scheduledTaskId: id.nullable() });
export const adoptInboxCandidateSchema = candidateFieldsSchema.extend({ id, candidateId: id, expectedAccountId: id, expectedRevision: z.number().int().nonnegative() });
const stateSchema = z.strictObject({ version: z.literal(1), accountId: id, revision: z.number().int().nonnegative(),
  records: z.array(previewSchema.extend({ id, capturedAt: z.iso.datetime({ offset: true }), processed: z.boolean(), workspaceId: id.nullable(), linkedItemId: id.nullable(), scheduledTaskId: id.nullable(), candidates: z.array(candidateSchema).max(MAX_INBOX_CANDIDATES).optional(), origin: todoHubOriginSchema.optional() })).max(1000),
  workspaces: z.array(z.strictObject({ id, name: z.string().min(1).max(100), kind: z.enum(["course", "project"]), itemIds: z.array(id).max(1000) })).max(100) });
const actionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("confirm"), input: inputSchema, expectedAccountId: z.string().min(1).optional(), candidates: z.array(candidateProposalSchema).max(MAX_INBOX_CANDIDATES).optional() }),
  adoptInboxCandidateSchema.extend({ kind: z.literal("candidate-edit") }),
  z.strictObject({ kind: z.literal("process"), id, processed: z.boolean() }),
  z.strictObject({ kind: z.literal("workspace"), name: z.string().trim().min(1).max(100), workspaceKind: z.enum(["course", "project"]) }),
  z.strictObject({ kind: z.literal("workspace-rename"), workspaceId: id, name: z.string().trim().min(1).max(100), expectedRevision: z.number().int().nonnegative(), expectedAccountId: id }),
  z.strictObject({ kind: z.literal("workspace-delete"), workspaceId: id, expectedRevision: z.number().int().nonnegative(), expectedAccountId: id }),
  z.strictObject({ kind: z.literal("cleanup-processed"), workspaceId: id.nullable(), expectedRevision: z.number().int().nonnegative(), expectedAccountId: id }),
  z.strictObject({ kind: z.literal("assign"), id, workspaceId: id.nullable(), linkedItemId: id.nullable() }),
  z.strictObject({ kind: z.literal("workspace-items"), workspaceId: id, itemIds: z.array(id).max(1000) }),
  z.strictObject({ kind: z.literal("delete"), id }),
  z.strictObject({ kind: z.literal("clear"), expectedRevision: z.number().int().nonnegative() })
]);
export type LocalStateStorage = { loadHubLocalState: (accountId: string, key: string) => unknown | null; saveHubLocalState: (accountId: string, key: string, value: unknown, now: string) => void; transaction: <T>(fn: () => T) => T };
export type PayloadCodec = { encode: (text: string) => string; decode: (text: string) => string };

const validateCandidateEvidence = (text: string, candidates: Pick<InboxCandidate, "evidence" | "timeEvidence">[]): void => {
  for (const candidate of candidates) {
    for (const span of [candidate.evidence, candidate.timeEvidence]) {
      if (span && (span.end <= span.start || span.end > text.length || text.slice(span.start, span.end) !== span.text)) {
        throw new Error("INVALID_ARGUMENT: 候选依据与原文不一致，请重新预览。");
      }
    }
  }
};

const candidateFields = (value: InboxCandidateFields): InboxCandidateFields => ({
  title: value.title, courseName: value.courseName, type: value.type, startAt: value.startAt, endAt: value.endAt
});

const validateInterval = (fields: InboxCandidateFields, requireBoth = false): void => {
  if (requireBoth && (!fields.startAt || !fields.endAt)) throw new Error("INVALID_ARGUMENT: 请先确认开始和结束时间；未知时间的候选可留在入箱。");
  if (fields.startAt && fields.endAt && Date.parse(fields.endAt) <= Date.parse(fields.startAt)) throw new Error("INVALID_ARGUMENT: 结束时间必须晚于开始时间。");
};

const capturePreview = (input: CaptureInput) => {
  if (!input.sourceRef) return previewCapture(input);
  const url = new URL(input.sourceRef);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("INVALID_ARGUMENT: source reference must be HTTPS without credentials");
  }
  url.search = "";
  url.hash = "";
  return previewCapture({ ...input, sourceRef: url.href });
};

export const createInboxService = (storage: LocalStateStorage, codec: PayloadCodec, now = () => new Date().toISOString()) => {
  const load = (accountId: string): HubInboxState => {
    const value = storage.loadHubLocalState(accountId, "inbox");
    if (value === null) return createInbox(accountId);
    const envelope = z.strictObject({ protectedPayload: z.string() }).parse(value);
    const state = stateSchema.parse(JSON.parse(codec.decode(envelope.protectedPayload)));
    if (state.accountId !== accountId) throw new Error("PERMISSION_DENIED: Inbox account mismatch");
    for (const record of state.records) if (record.candidates) {
      validateCandidateEvidence(record.text, record.candidates);
      if (new Set(record.candidates.map(candidate => candidate.id)).size !== record.candidates.length) throw new Error("INVALID_ARGUMENT: duplicate candidate identity");
    }
    return state;
  };
  const save = (state: HubInboxState, event?: Omit<HubEvent, "cursor">): HubInboxState => {
    stateSchema.parse(state);
    storage.saveHubLocalState(state.accountId, "inbox", { protectedPayload: codec.encode(JSON.stringify(state)) }, now());
    if (event) {
      const outbox = loadHubOutbox(storage, state.accountId);
      saveHubOutbox(storage, state.accountId, appendHubEvents({ ...outbox, baselineEstablished: true }, [event]), now());
    }
    return state;
  };
  return { load,
    importTodoHub: (accountId: string, entries: { title: string; excerpt: string; origin: TodoHubOrigin }[]): HubInboxState => storage.transaction(() => {
      const state = load(accountId);
      if (state.records.length + entries.length > 1000) throw new Error("CAPACITY_REACHED: 请先清理入箱记录。");
      for (const entry of entries) {
        const input = inputSchema.parse({ title: entry.title.slice(0, 300), text: entry.excerpt, source: "manual" });
        if (!entry.excerpt.trim()) throw new Error("INVALID_ARGUMENT: 来源没有可核对的原文片段。");
        const origin = todoHubOriginSchema.parse(entry.origin);
        const warnings = ["这是来源规则召回的候选；请核对适用性与个人完成状态。", "来源日期的精度和时区未核验，不自动填写安排时间。"];
        if (entry.title.length > 300) warnings.push("来源摘要较长，标题已截短；请对照原文编辑。");
        state.records.push({ ...input, proposedDueAt: null, evidence: null, warnings,
          id: randomUUID(), capturedAt: now(), processed: false, workspaceId: null, linkedItemId: null, scheduledTaskId: null, origin,
          candidates: [{ id: randomUUID(), title: input.title, courseName: null, type: "deadline", startAt: null, endAt: null,
            evidence: { start: 0, end: entry.excerpt.length, text: entry.excerpt }, timeEvidence: null, warnings, scheduledTaskId: null }] });
      }
      if (!entries.length) return state;
      state.revision++;
      return save(state, { id: `inbox:import:${randomUUID()}`, entityId: state.accountId, revision: state.revision, kind: "message.captured", scope: "manual", observedAt: now(), gap: false });
    }),
    preview: (value: unknown) => capturePreview(inputSchema.parse(value)),
    mutate: (accountId: string, value: unknown, allowedItemIds: string[]): HubInboxState => storage.transaction(() => {
      const action: InboxAction = actionSchema.parse(value);
      if ("expectedAccountId" in action && action.expectedAccountId !== accountId) throw new Error("ACCOUNT_CHANGED");
      const state = load(accountId);
      if ("expectedRevision" in action && state.revision !== action.expectedRevision) throw new Error("STALE_DATA: 入箱已变化，请刷新后重新预览。");
      if (action.kind === "confirm") {
        if (state.records.length >= 1000) throw new Error("CAPACITY_REACHED: 请先清理入箱记录。");
        const preview = capturePreview(action.input);
        if (action.candidates) validateCandidateEvidence(preview.text, action.candidates);
        const candidates = action.candidates?.map(candidate => ({ ...candidate, id: randomUUID(), scheduledTaskId: null }));
        state.records.push({ ...preview, id: randomUUID(), capturedAt: now(), processed: false, workspaceId: null, linkedItemId: null, scheduledTaskId: null, ...(candidates ? { candidates } : {}) });
      } else if (action.kind === "candidate-edit") {
        const record = state.records.find(item => item.id === action.id);
        if (!record || record.scheduledTaskId) throw new Error("INVALID_ARGUMENT: unknown or already scheduled record");
        const candidates = inboxRecordCandidates(record);
        const candidate = candidates.find(item => item.id === action.candidateId);
        if (!candidate || candidate.scheduledTaskId) throw new Error("ALREADY_ADOPTED: 候选不存在或已加入待办，请刷新入箱。");
        validateInterval(action);
        Object.assign(candidate, candidateFields(action));
        record.candidates = candidates;
      } else if (action.kind === "workspace") {
        if (state.workspaces.length >= 100) throw new Error("CAPACITY_REACHED: workspace limit");
        state.workspaces.push({ id: randomUUID(), name: action.name, kind: action.workspaceKind, itemIds: [] });
      } else if (action.kind === "workspace-items") {
        const workspace = state.workspaces.find(item => item.id === action.workspaceId);
        if (!workspace || action.itemIds.some(item => !allowedItemIds.includes(item))) throw new Error("INVALID_ARGUMENT: unknown workspace/item");
        workspace.itemIds = [...new Set(action.itemIds)];
      } else if (action.kind === "workspace-rename" || action.kind === "workspace-delete") {
        const workspace = state.workspaces.find(item => item.id === action.workspaceId);
        if (!workspace) throw new Error("INVALID_ARGUMENT: unknown workspace");
        if (action.kind === "workspace-rename") workspace.name = action.name;
        else {
          state.workspaces = state.workspaces.filter(item => item.id !== action.workspaceId);
          for (const record of state.records) if (record.workspaceId === action.workspaceId) record.workspaceId = null;
        }
      } else if (action.kind === "cleanup-processed") {
        if (action.workspaceId && !state.workspaces.some(item => item.id === action.workspaceId)) throw new Error("INVALID_ARGUMENT: unknown workspace");
        state.records = state.records.filter(record => !record.processed || (action.workspaceId !== null && record.workspaceId !== action.workspaceId));
      } else if (action.kind === "clear") {
        state.records = []; state.workspaces = [];
      } else {
        const record = state.records.find(item => item.id === action.id);
        if (!record) throw new Error("INVALID_ARGUMENT: unknown Inbox record");
        if (action.kind === "delete") state.records = state.records.filter(item => item.id !== action.id);
        else if (action.kind === "process") record.processed = action.processed;
        else {
          if (action.workspaceId && !state.workspaces.some(item => item.id === action.workspaceId)) throw new Error("INVALID_ARGUMENT: unknown workspace");
          if (action.linkedItemId && !allowedItemIds.includes(action.linkedItemId)) throw new Error("INVALID_ARGUMENT: unknown item");
          record.workspaceId = action.workspaceId; record.linkedItemId = action.linkedItemId;
        }
      }
      state.revision++;
      const entityId = action.kind === "confirm" ? state.records.at(-1)!.id : "id" in action ? action.id : state.accountId;
      return save(state, { id: `inbox:${entityId}:${state.revision}`, entityId, revision: state.revision, kind: action.kind === "confirm" ? "message.captured" : `inbox.${action.kind}`, scope: "manual", observedAt: now(), gap: false });
    }),
    adoptCandidate: (accountId: string, value: unknown, createTask: (candidate: InboxCandidate & { startAt: string; endAt: string }) => string): HubInboxState => storage.transaction(() => {
      const action = adoptInboxCandidateSchema.parse(value);
      if (action.expectedAccountId !== accountId) throw new Error("ACCOUNT_CHANGED");
      validateInterval(action, true);
      const state = load(accountId);
      if (state.revision !== action.expectedRevision) throw new Error("STALE_DATA: 入箱已变化，请刷新后重新确认候选。");
      const record = state.records.find(item => item.id === action.id);
      if (!record || record.scheduledTaskId) throw new Error("INVALID_ARGUMENT: unknown or already scheduled record");
      const candidates = inboxRecordCandidates(record);
      const candidate = candidates.find(item => item.id === action.candidateId);
      if (!candidate || candidate.scheduledTaskId) throw new Error("ALREADY_ADOPTED: 候选不存在或已加入待办，请刷新入箱。");
      const confirmed = { ...candidate, ...candidateFields(action), startAt: action.startAt!, endAt: action.endAt! };
      const taskId = createTask(confirmed);
      Object.assign(candidate, confirmed, { scheduledTaskId: taskId });
      record.candidates = candidates;
      record.processed = candidates.length > 0 && candidates.every(item => item.scheduledTaskId !== null);
      state.revision++;
      return save(state, { id: `inbox:${record.id}:${state.revision}`, entityId: record.id, revision: state.revision, kind: "task.confirmed", scope: "manual", observedAt: now(), gap: false });
    }),
    markScheduled: (accountId: string, recordId: string, expectedRevision: number, taskId: string): HubInboxState => {
      const state = load(accountId);
      if (state.revision !== expectedRevision) throw new Error("STALE_DATA: Inbox changed");
      const record = state.records.find(item => item.id === recordId);
      if (!record || record.scheduledTaskId || record.candidates?.some(candidate => candidate.scheduledTaskId)) throw new Error("INVALID_ARGUMENT: unknown or already scheduled record");
      record.scheduledTaskId = taskId; record.processed = true; state.revision++;
      return save(state, { id: `inbox:${recordId}:${state.revision}`, entityId: recordId, revision: state.revision, kind: "task.confirmed", scope: "manual", observedAt: now(), gap: false });
    }
  };
};
