export type HubEvent = { cursor: number; id: string; entityId: string; revision: number; kind: string; scope: string; observedAt: string; gap: boolean };
export type HubSubscriptionRule = { id: string; scopes: string[]; kinds: string[]; channel: "inbox" | "notification" | "jsonl"; enabled: boolean; quiet: boolean; quietHours?: { start: string; end: string } };
export type HubConsumer = { id: string; cursor: number; rule: HubSubscriptionRule; revoked: boolean; resumeThrough?: number };
export type HubOutbox = { version: 1; nextCursor: number; events: HubEvent[]; consumers: HubConsumer[]; baselineEstablished: boolean };
export class HubCursorExpired extends Error { readonly code = "CURSOR_EXPIRED"; }
export const createHubOutbox = (): HubOutbox => ({ version: 1, nextCursor: 1, events: [], consumers: [], baselineEstablished: false });
export function appendHubEvents(state: HubOutbox, events: Omit<HubEvent, "cursor">[], capacity = 1000): HubOutbox {
  if (!Number.isInteger(capacity) || capacity < 1) throw new Error("Invalid outbox capacity");
  if (!state.baselineEstablished) return { ...state, baselineEstablished: true };
  const retained = [...state.events];
  const seenIds = new Set(retained.map((event) => event.id));
  let cursor = state.nextCursor;
  for (const event of events) {
    if (seenIds.has(event.id)) continue;
    retained.push({ ...event, cursor: cursor++ });
    seenIds.add(event.id);
  }
  return { ...state, nextCursor: cursor, events: retained.slice(-capacity) };
}
export function subscribeHub(state: HubOutbox, id: string, rule: HubSubscriptionRule): HubOutbox {
  if (state.consumers.some((consumer) => consumer.id === id)) throw new Error("Consumer already exists");
  return { ...state, consumers: [...state.consumers, { id, rule, cursor: state.nextCursor - 1, revoked: false }] };
}
export function readHubDelivery(state: HubOutbox, id: string, limit = 100): { events: (HubEvent & { deliveryKey: string })[]; nextCursor: number; quiet: boolean; gap: boolean } {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid delivery limit");
  const consumer = state.consumers.find((entry) => entry.id === id);
  if (!consumer || consumer.revoked || !consumer.rule.enabled) throw new Error("PERMISSION_DENIED");
  const floor = state.events[0]?.cursor ?? state.nextCursor;
  if (consumer.cursor < floor - 1) throw new HubCursorExpired("Rebuild snapshot before replay");
  const scanned = state.events.filter((event) => event.cursor > consumer.cursor).slice(0, limit);
  const rule = consumer.rule;
  const matching = scanned.filter((event) => rule.scopes.includes(event.scope) && (rule.kinds.length === 0 || rule.kinds.includes(event.kind)));
  return { events: matching.map((event) => ({ ...event, deliveryKey: JSON.stringify([event.entityId, event.revision, rule.id, rule.channel]) })), nextCursor: scanned.at(-1)?.cursor ?? consumer.cursor, quiet: rule.quiet, gap: scanned.some((event) => event.gap) };
}
export function acknowledgeHubDelivery(state: HubOutbox, id: string, cursor: number): HubOutbox {
  const consumer = state.consumers.find((entry) => entry.id === id);
  if (!consumer || consumer.revoked) throw new Error("PERMISSION_DENIED");
  if (!Number.isInteger(cursor) || cursor < consumer.cursor || cursor >= state.nextCursor || cursor > readHubDelivery(state, id).nextCursor) throw new Error("Invalid acknowledgement cursor");
  return { ...state, consumers: state.consumers.map((entry) => entry.id === id ? { ...entry, cursor } : entry) };
}
export function revokeHubConsumer(state: HubOutbox, id: string): HubOutbox {
  return { ...state, consumers: state.consumers.map((entry) => entry.id === id ? { ...entry, revoked: true } : entry) };
}
