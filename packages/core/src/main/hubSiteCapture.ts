import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { applyHubSync, type LearningAssignmentRecord } from "@campusos/shared";
import { applyZdbkObservation, createZdbkSnapshotState } from "../../../shared/src/siteSnapshotEngine";
import { appendHubEvents } from "../../../shared/src/hubSubscriptions";
import type { SiteCapture } from "../../../shared/src/siteCapture";
import type { HubSiteBridge, SitePending, SiteReview } from "../shared/hubSiteBridge";
import { parseSiteSnapshot } from "../../../../scripts/native-messaging/site-snapshot.mjs";
import { loadHubState, type HubStorage } from "./hubService";
import { loadHubOutbox, saveHubOutbox } from "./hubEventStore";
import type { LocalStateStorage, PayloadCodec } from "./hubInboxService";

const timestamp = z.iso.datetime({ offset: true });
const captureSchema = z.strictObject({ source: z.enum(["zdbk", "pta"]), page: z.strictObject({ origin: z.string().max(2048), path: z.string().startsWith("/").max(2048) }), observedAt: timestamp, siteSnapshot: z.unknown() });
export const parseSiteCapture = (value: unknown): SiteCapture => {
  const input = captureSchema.parse(value);
  const url = new URL(input.page.path, input.page.origin);
  if (url.protocol !== "https:" || url.origin !== input.page.origin || url.username || url.password || url.port || url.search || url.hash) throw new Error("PERMISSION_DENIED");
  return { ...input, siteSnapshot: parseSiteSnapshot(input.siteSnapshot, input.source, input.observedAt) };
};
const selector = z.strictObject({ id: z.string().uuid(), expectedAccountId: z.string().min(1) });
const zdbkState = z.strictObject({ version: z.literal(1), revision: z.number().int().nonnegative(), applications: z.array(z.strictObject({ applicationId: z.string(), title: z.string(), rawStatus: z.string().nullable(), status: z.enum(["unknown", "draft", "submitted", "processing", "approved", "rejected"]), observedAt: timestamp })).max(1000), source: z.strictObject({ attemptedAt: timestamp.nullable(), lastSuccessAt: timestamp.nullable(), status: z.enum(["unknown", "ok", "failed"]), warning: z.string().nullable() }) });
const storedSchema = z.strictObject({ version: z.literal(1), accountId: z.string(), entries: z.array(z.strictObject({ scope: z.string(), capture: z.unknown(), zdbk: zdbkState.optional() })).max(100) });
type Stored = { version: 1; accountId: string; entries: { scope: string; capture: SiteCapture; zdbk?: z.infer<typeof zdbkState> }[] };

/** Explicit snapshots only: no fetch, timers that collect, login, or parallel database. */
export const createSiteCaptureController = (options: {
  storage: HubStorage & LocalStateStorage; codec: PayloadCodec; accountId: () => Promise<string>;
  onChanged: () => void; onCommitted: (accountId: string) => Promise<void>; now?: () => number;
}) => {
  const now = options.now ?? Date.now;
  let pending: (SiteReview & { reviewed: boolean }) | null = null;
  let timer: NodeJS.Timeout | undefined;
  const clear = () => { pending = null; clearTimeout(timer); timer = undefined; options.onChanged(); };
  const current = (account: string) => {
    if (pending && (pending.accountId !== account || Date.parse(pending.expiresAt) <= now())) clear();
    return pending;
  };
  const metadata = (value: SiteReview): SitePending => ({ id: value.id, accountId: value.accountId, source: value.source, recordCount: value.recordCount, expiresAt: value.expiresAt });
  const load = (accountId: string): Stored => {
    const value = options.storage.loadHubLocalState(accountId, "site-captures");
    if (value === null) return { version: 1, accountId, entries: [] };
    const envelope = z.strictObject({ protectedPayload: z.string() }).parse(value);
    const stored = storedSchema.parse(JSON.parse(options.codec.decode(envelope.protectedPayload)));
    if (stored.accountId !== accountId) throw new Error("ACCOUNT_CHANGED");
    return { ...stored, entries: stored.entries.map(entry => ({ ...entry, capture: parseSiteCapture(entry.capture) })) };
  };
  const selected = async (value: unknown) => {
    const input = selector.parse(value);
    const account = await options.accountId();
    if (account !== input.expectedAccountId) throw new Error("ACCOUNT_CHANGED");
    const target = current(account);
    if (!target || target.id !== input.id) throw new Error("PENDING_CAPTURE_EXPIRED");
    return target;
  };
  const stage = async (value: unknown, expectedAccountId: string) => {
    const capture = structuredClone(parseSiteCapture(value));
    const account = await options.accountId();
    if (account !== expectedAccountId) throw new Error("ACCOUNT_CHANGED");
    if (Math.abs(Date.parse(capture.observedAt) - now()) > 5 * 60_000) throw new Error("STALE_OBSERVATION");
    if (current(account)) throw new Error("PENDING_CAPTURE_EXISTS");
    const snapshot = capture.siteSnapshot;
    pending = { id: randomUUID(), accountId: account, source: capture.source, recordCount: snapshot.kind === "pta.assignments.v1" ? snapshot.assignments.length : snapshot.applications.length, expiresAt: new Date(now() + 5 * 60_000).toISOString(), capture, reviewed: false };
    timer = setTimeout(clear, 5 * 60_000); timer.unref(); options.onChanged();
    return { staged: true as const, id: pending.id, expiresAt: pending.expiresAt };
  };
  const bridge: Omit<HubSiteBridge, "onChanged"> = {
    pending: async () => { const value = current(await options.accountId()); return value ? metadata(value) : null; },
    review: async input => { const value = await selected(input); value.reviewed = true; return { ...metadata(value), capture: structuredClone(value.capture) }; },
    discard: async input => { await selected(input); clear(); },
    saved: async input => {
      const { expectedAccountId } = z.strictObject({ expectedAccountId: z.string().min(1) }).parse(input);
      if (await options.accountId() !== expectedAccountId) throw new Error("ACCOUNT_CHANGED");
      return load(expectedAccountId).entries.map(({ scope, capture }) => ({ scope, capture }));
    },
    confirm: async input => {
      const value = await selected(input);
      if (!value.reviewed) throw new Error("REVIEW_REQUIRED");
      // No asynchronous work between the final account/expiry check and the transaction.
      if (await options.accountId() !== value.accountId) throw new Error("ACCOUNT_CHANGED");
      if (current(value.accountId) !== value) throw new Error("PENDING_CAPTURE_EXPIRED");
      options.storage.transaction(() => {
        const stored = load(value.accountId);
        const capture = value.capture;
        const snapshot = capture.siteSnapshot;
        const scope = `page:${createHash("sha256").update(`${capture.source}\n${capture.page.origin}${capture.page.path}`).digest("hex")}`;
        let entry = stored.entries.find(item => item.scope === scope);
        if (!entry) {
          if (stored.entries.length >= 100) throw new Error("CAPACITY_REACHED");
          entry = { scope, capture }; stored.entries.push(entry);
        } else if (Date.parse(entry.capture.observedAt) > Date.parse(capture.observedAt)) throw new Error("STALE_OBSERVATION");
        const state = loadHubState(options.storage, value.accountId);
        const assignments: LearningAssignmentRecord[] = snapshot.kind === "pta.assignments.v1" ? snapshot.assignments.map(row => ({ sourceId: row.sourceId, title: row.title, courseName: row.courseName, dueAt: row.dueAt, submissionStatus: row.submissionStatus, submissionRawStatus: row.rawSubmissionStatus ?? undefined, observedAt: capture.observedAt, submissionObservedAt: capture.observedAt })) : [];
        const updated = applyHubSync(state, { accountId: value.accountId, connector: capture.source, scope, attemptedAt: snapshot.attemptedAt, observedAt: snapshot.observedAt, coverage: "partial", successful: true, sourceStatus: "ok", gapDetected: true, removalSemantics: false, warnings: ["仅用户选择的当前页面；未核验源账号，未读取分页或完整历史。"], assignments, sourceUrls: Object.fromEntries(assignments.map(row => [row.sourceId, `${capture.page.origin}${capture.page.path}`])) });
        options.storage.saveHubJournal(value.accountId, updated.state, new Date(now()).toISOString());
        if (snapshot.kind === "zdbk.applications.v1") {
          const previous = entry.zdbk ?? createZdbkSnapshotState();
          const applied = applyZdbkObservation(previous, { outcome: "success", attemptedAt: snapshot.attemptedAt, observedAt: snapshot.observedAt, applications: snapshot.applications });
          if (applied.state.applications.length > 1000) throw new Error("CAPACITY_REACHED");
          entry.zdbk = applied.state;
          // Raw text and titles remain only in the encrypted payload. Events contain opaque IDs.
          const old = new Map(previous.applications.map(row => [row.applicationId, row]));
          const changes = snapshot.applications.filter(row => old.has(row.applicationId) && (old.get(row.applicationId)!.rawStatus !== row.rawStatus || old.get(row.applicationId)!.status !== row.status));
          const outbox = loadHubOutbox(options.storage, value.accountId);
          saveHubOutbox(options.storage, value.accountId, appendHubEvents(outbox, changes.map(row => {
            const entityId = createHash("sha256").update(`${scope}\n${row.applicationId}`).digest("hex");
            return { id: `zdbk:${entityId}:${applied.state.revision}`, entityId, revision: applied.state.revision, kind: "application.status_changed", scope, observedAt: snapshot.observedAt, gap: true };
          })), new Date(now()).toISOString());
        }
        entry.capture = capture;
        options.storage.saveHubLocalState(value.accountId, "site-captures", { protectedPayload: options.codec.encode(JSON.stringify(stored)) }, new Date(now()).toISOString());
      });
      clear();
      try { await options.onCommitted(value.accountId); }
      catch (cause) { throw new Error("网页记录已保存，但总览刷新失败；请手动刷新后核对。", { cause }); }
      return { confirmed: true, recordCount: value.recordCount };
    }
  };
  return { ...bridge, stage, close: clear };
};
