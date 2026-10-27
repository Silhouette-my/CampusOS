import { z } from "zod";
import { appendHubEvents, createHubOutbox, type HubOutbox, type HubEvent } from "../../../shared/src/hubSubscriptions";
import type { CampusHubStateV1 } from "@campusos/shared";
import type { LocalStateStorage } from "./hubInboxService";

const event = z.strictObject({ cursor: z.number().int().positive(), id: z.string(), entityId: z.string(), revision: z.number().int().nonnegative(), kind: z.string(), scope: z.string(), observedAt: z.iso.datetime({ offset: true }), gap: z.boolean() });
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const rule = z.strictObject({ id: z.string().min(1).max(100), scopes: z.array(z.string().min(1)).min(1).max(100), kinds: z.array(z.string()).max(20), channel: z.enum(["inbox", "notification", "jsonl"]), enabled: z.boolean(), quiet: z.boolean(), quietHours: z.strictObject({ start: time, end: time }).optional() });
export const subscriptionRuleSchema = rule;
const outboxSchema = z.strictObject({ version: z.literal(1), nextCursor: z.number().int().positive(), baselineEstablished: z.boolean(), events: z.array(event).max(1000), consumers: z.array(z.strictObject({ id: z.string().min(1).max(100), cursor: z.number().int().nonnegative(), rule, revoked: z.boolean(), resumeThrough: z.number().int().nonnegative().optional() })).max(100) });
export const loadHubOutbox = (storage: LocalStateStorage, accountId: string): HubOutbox => {
  const stored = storage.loadHubLocalState(accountId, "outbox");
  return stored === null ? createHubOutbox() : outboxSchema.parse(stored);
};
export const saveHubOutbox = (storage: LocalStateStorage, accountId: string, state: HubOutbox, now: string): void => {
  storage.saveHubLocalState(accountId, "outbox", outboxSchema.parse(state), now);
};
/** Called inside the exact same transaction that commits source changes. No body payloads in outbox. */
export const recordHubEvents = (storage: LocalStateStorage, accountId: string, state: CampusHubStateV1, now: string): void => {
  const previous = storage.loadHubLocalState(accountId, "outbox-revision");
  const revision = previous === null ? -1 : z.number().int().nonnegative().parse(previous);
  const outbox = loadHubOutbox(storage, accountId);
  const itemsById = new Map<string, CampusHubStateV1["items"][number]>();
  for (const item of state.items) {
    if (!itemsById.has(item.id)) itemsById.set(item.id, item);
  }
  const scopesWithGaps = new Set(state.sources.filter(source => source.gapDetected).map(source => source.scope));
  const events: Omit<HubEvent, "cursor">[] = state.changeJournal.filter(change => change.revision > revision).map(change => {
    const item = itemsById.get(change.itemId);
    return { id: change.id, entityId: change.itemId, revision: change.revision, kind: change.kind, scope: item?.source.scope ?? "unknown", observedAt: change.observedAt,
      gap: item !== undefined && scopesWithGaps.has(item.source.scope) };
  });
  const oldSources = storage.loadHubLocalState(accountId, "outbox-sources");
  const previousSources = oldSources === null ? [] : z.array(z.strictObject({ connector: z.string(), scope: z.string(), status: z.string(), gap: z.boolean() })).parse(oldSources);
  const sourceKey = (source: { connector: string; scope: string }): string => JSON.stringify([source.connector, source.scope]);
  const previousSourcesByKey = new Map<string, (typeof previousSources)[number]>();
  for (const source of previousSources) {
    const key = sourceKey(source);
    if (!previousSourcesByKey.has(key)) previousSourcesByKey.set(key, source);
  }
  for (const source of state.sources) {
    const old = previousSourcesByKey.get(sourceKey(source));
    if (old && (old.status !== source.status || old.gap !== source.gapDetected)) events.push({
      id: `source:${source.connector}:${source.scope}:${source.attemptedAt}:${source.status}:${source.gapDetected}`, entityId: source.connector, revision: state.revision,
      kind: source.status === "ok" && !source.gapDetected ? "source.recovered" : "source.degraded", scope: source.scope, observedAt: source.attemptedAt, gap: source.gapDetected
    });
  }
  storage.saveHubLocalState(accountId, "outbox-sources", state.sources.map(source => ({ connector: source.connector, scope: source.scope, status: source.status, gap: source.gapDetected })), now);
  saveHubOutbox(storage, accountId, appendHubEvents(outbox, events), now);
  storage.saveHubLocalState(accountId, "outbox-revision", state.revision, now);
};
