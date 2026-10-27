import { z } from "zod";
import { hubProjection, loadHubState, mutateHubState, type HubStorage } from "./hubService";
import { loadHubOutbox, saveHubOutbox, subscriptionRuleSchema } from "./hubEventStore";
import { subscribeHub, readHubDelivery, acknowledgeHubDelivery, revokeHubConsumer } from "../../../shared/src/hubSubscriptions";
import { exportHubCalendar } from "../../../shared/src/hubCalendar";
import type { LocalStateStorage } from "./hubInboxService";
import type { HubHostOperation } from "./hubLocalHost";
import type { createInboxController } from "./hubInboxIpc";
import type { HubAction } from "../shared/hubBridge";
import { parseSiteCapture, type createSiteCaptureController } from "./hubSiteCapture";

const id = z.string().min(1).max(2048);
const consumerId = z.string().min(1).max(100);
const empty = z.strictObject({});
const browserCapture = (args: Record<string, unknown>) => {
  const input = z.strictObject({ source: z.enum(["zdbk", "pta"]), page: z.strictObject({ origin: z.string(), path: z.string().startsWith("/") }), observedAt: z.iso.datetime({ offset: true }), selection: z.string().min(1).max(8192) }).parse(args);
  const url = new URL(input.page.path, input.page.origin);
  if (url.protocol !== "https:" || url.origin !== input.page.origin || url.username || url.password || url.port || url.search || url.hash) throw new Error("PERMISSION_DENIED");
  return { source: "manual" as const, sourceRef: url.href, title: `${input.source} 页面选文`, text: input.selection };
};
const browserSiteCapture = (args: Record<string, unknown>) => {
  const input = z.strictObject({ source: z.enum(["zdbk", "pta"]), page: z.unknown(), observedAt: z.string(), selection: z.string().min(1).max(8192), siteSnapshot: z.unknown() }).parse(args);
  return parseSiteCapture({ source: input.source, page: input.page, observedAt: input.observedAt, siteSnapshot: input.siteSnapshot });
};
export const createHubHostBusiness = (options: {
  storage: HubStorage & LocalStateStorage;
  accountId: () => Promise<string>;
  inbox: ReturnType<typeof createInboxController>;
  site?: ReturnType<typeof createSiteCaptureController>;
  changed: (action?: HubAction, accountId?: string) => Promise<void>;
  now?: () => string;
}) => {
  const now = options.now ?? (() => new Date().toISOString());
  const execute = async (accountId: string, operation: HubHostOperation, args: Record<string, unknown>): Promise<unknown> => {
    if (await options.accountId() !== accountId) throw new Error("ACCOUNT_CHANGED");
    const state = loadHubState(options.storage, accountId);
    const projection = hubProjection(state, now());
    switch (operation) {
      case "host.status": empty.parse(args); return { available: true, mode: "desktop", requiresDesktopHost: true, readOnly: false, sourcesRefreshAutomatically: false };
      case "host.stop": throw new Error("PERMISSION_DENIED");
      case "tasks.list": empty.parse(args); return projection;
      case "today": empty.parse(args); return { ...projection, items: projection.items.filter(item => !item.assignment.dueAt || Date.parse(item.assignment.dueAt) <= Date.parse(now()) + 86400000) };
      case "sources.list": empty.parse(args); return { sources: projection.sources, coverage: projection.coverage, warnings: projection.warnings };
      case "changes.list": empty.parse(args); return projection.pendingChanges;
      case "inbox.list": empty.parse(args); return options.inbox.load(accountId);
      case "capture.stage": {
        if (args.siteSnapshot !== undefined) {
          if (!options.site) throw new Error("HOST_UNAVAILABLE");
          return options.site.stage(browserSiteCapture(args), accountId);
        }
        return options.inbox.stage(browserCapture(args), accountId);
      }
      case "capture.preview": {
        if (args.siteSnapshot !== undefined) {
          return { capture: browserSiteCapture(args), coverage: "partial", warnings: ["仅当前页面元数据；需在桌面审核后确认同步。"] };
        }
        // Browser bridge passes whitelisted selected text only; preview has no persistence side effects.
        if (args.selection !== undefined) {
          return options.inbox.preview(browserCapture(args));
        }
        return options.inbox.preview(args);
      }
      case "capture.confirm": {
        const result = await options.inbox.mutate({ kind: "confirm", input: args }, accountId);
        return { confirmed: true, revision: result.revision, id: result.records.at(-1)!.id };
      }
      case "inbox.process": {
        const input = z.strictObject({ id, processed: z.boolean() }).parse(args);
        const result = await options.inbox.mutate({ kind: "process", ...input }, accountId);
        return { revision: result.revision, ...input };
      }
      case "workspace.set": {
        const input = z.discriminatedUnion("kind", [
          z.strictObject({ kind: z.literal("workspace"), name: z.string().trim().min(1).max(100), workspaceKind: z.enum(["course", "project"]) }),
          z.strictObject({ kind: z.literal("workspace-items"), workspaceId: id, itemIds: z.array(id).max(1000) }),
          z.strictObject({ kind: z.literal("assign"), id, workspaceId: id.nullable(), linkedItemId: id.nullable() })
        ]).parse(args);
        const result = await options.inbox.mutate(input, accountId);
        return { updated: true, revision: result.revision, ...(input.kind === "workspace" ? { workspaceId: result.workspaces.at(-1)!.id } : { workspaceId: input.workspaceId }) };
      }
      case "work.set": {
        const input = z.strictObject({ itemId: id, state: z.enum(["not_started", "in_progress", "done", "archived"]) }).parse(args);
        const next = mutateHubState(state, { kind: "work", ...input }, now()); options.storage.saveHubJournal(accountId, next, now());
        await options.changed({ kind: "work", ...input }, accountId); return { itemId: input.itemId, state: input.state, revision: next.revision };
      }
      case "changes.ack": {
        const input = z.strictObject({ changeIds: z.array(id).min(1).max(100) }).parse(args);
        const next = mutateHubState(state, { kind: "acknowledge", ...input }, now()); options.storage.saveHubJournal(accountId, next, now());
        await options.changed({ kind: "acknowledge", ...input }, accountId);
        return { acknowledged: true, changeIds: input.changeIds, revision: next.revision };
      }
      case "watch.read": {
        const input = z.strictObject({ after: z.number().int().nonnegative(), limit: z.number().int().min(1).max(100).optional() }).parse(args);
        const outbox = loadHubOutbox(options.storage, accountId);
        if (input.after >= outbox.nextCursor || input.after < (outbox.events[0]?.cursor ?? outbox.nextCursor) - 1) throw new Error("CURSOR_EXPIRED");
        const events = outbox.events.filter(event => event.cursor > input.after).slice(0, input.limit ?? 100);
        return { events, nextCursor: events.at(-1)?.cursor ?? input.after, gap: events.some(event => event.gap) };
      }
      case "subscriptions.list": empty.parse(args); return loadHubOutbox(options.storage, accountId).consumers;
      case "subscriptions.preview": {
        const input = z.strictObject({ consumerId, limit: z.number().int().min(1).max(100).optional() }).parse(args);
        return readHubDelivery(loadHubOutbox(options.storage, accountId), input.consumerId, input.limit);
      }
      case "subscriptions.set": {
        const input = z.strictObject({ consumerId, rule: subscriptionRuleSchema }).parse(args);
        const allowedScopes = new Set([...state.sources.map(source => source.scope), "manual"]);
        if (input.rule.scopes.some(scope => !allowedScopes.has(scope))) throw new Error("PERMISSION_DENIED");
        return options.storage.transaction(() => {
          const outbox = loadHubOutbox(options.storage, accountId);
          if (outbox.consumers.length >= 100) throw new Error("CAPACITY_REACHED");
          const next = subscribeHub(outbox, input.consumerId, input.rule); saveHubOutbox(options.storage, accountId, next, now()); return { consumerId: input.consumerId, subscribed: true };
        });
      }
      case "subscriptions.ack": {
        const input = z.strictObject({ consumerId, cursor: z.number().int().nonnegative(), expectedAccountId: id.optional() }).parse(args);
        if (input.expectedAccountId !== undefined && input.expectedAccountId !== accountId) throw new Error("ACCOUNT_CHANGED");
        return options.storage.transaction(() => { const next = acknowledgeHubDelivery(loadHubOutbox(options.storage, accountId), input.consumerId, input.cursor); saveHubOutbox(options.storage, accountId, next, now()); return { consumerId: input.consumerId, cursor: input.cursor }; });
      }
      case "subscriptions.revoke": {
        const input = z.strictObject({ consumerId }).parse(args);
        return options.storage.transaction(() => { const next = revokeHubConsumer(loadHubOutbox(options.storage, accountId), input.consumerId); saveHubOutbox(options.storage, accountId, next, now()); return { consumerId: input.consumerId, revoked: true }; });
      }
      case "calendar.export": {
        const input = z.strictObject({ itemIds: z.array(id).min(1).max(100) }).parse(args);
        if (input.itemIds.some(id => !projection.items.some(item => item.id === id))) throw new Error("PERMISSION_DENIED");
        return exportHubCalendar({ items: projection.items.filter(item => input.itemIds.includes(item.id)).map(item => ({ id: item.id, title: item.label, startAt: item.assignment.dueAt })), revision: state.revision, generatedAt: now() });
      }
    }
  };
  return async (accountId: string, operation: HubHostOperation, args: Record<string, unknown>): Promise<unknown> => {
    const data = await execute(accountId, operation, args);
    if (await options.accountId() !== accountId) throw new Error("ACCOUNT_CHANGED");
    return data;
  };
};
