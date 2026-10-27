import { describe, expect, it, vi } from "vitest";
import type { LocalStateStorage } from "./hubInboxService";
import { dispatchHubOutbox, hubRuleQuietNow } from "./hubOutboxDispatcher";
import { appendHubEvents, createHubOutbox, type HubEvent, type HubOutbox, type HubSubscriptionRule } from "../../../shared/src/hubSubscriptions";
import { saveHubOutbox } from "./hubEventStore";

const accountId = "account-a";
const observedAt = "2026-10-14T10:00:00.000Z";
const event = (cursor: number, id = `event-${cursor}`, gap = false): HubEvent => ({
  cursor, id, entityId: `item-${cursor}`, revision: cursor, kind: "updated", scope: "course:physics", observedAt, gap
});
const rule = (overrides: Partial<HubSubscriptionRule> = {}): HubSubscriptionRule => ({
  id: "rule", scopes: ["course:physics"], kinds: [], channel: "notification", enabled: true, quiet: false, ...overrides
});
const consumer = (id: string, cursor: number, overrides: { rule?: Partial<HubSubscriptionRule>; revoked?: boolean } = {}) => ({
  id, cursor, rule: rule({ id: `rule-${id}`, ...overrides.rule }), revoked: overrides.revoked ?? false
});
const storageFor = (state: HubOutbox) => {
  const values = new Map<string, unknown>([[`${accountId}:outbox`, state]]);
  const storage: LocalStateStorage = {
    loadHubLocalState: (account, key) => values.get(`${account}:${key}`) ?? null,
    saveHubLocalState: (account, key, value) => { values.set(`${account}:${key}`, value); },
    transaction: operation => operation()
  };
  return { storage, values };
};

describe("Hub outbox notification dispatcher", () => {
  it("evaluates injected local hours across midnight and retains the cursor during quiet hours", async () => {
    const quietRule = rule({ quietHours: { start: "22:00", end: "07:00" } });
    const lateNight = new Date(2026, 9, 14, 23, 30, 0, 0);
    const earlyMorning = new Date(2026, 9, 15, 6, 59, 0, 0);
    const quietEnd = new Date(2026, 9, 15, 7, 0, 0, 0);
    expect(hubRuleQuietNow(quietRule, lateNight)).toBe(true);
    expect(hubRuleQuietNow(quietRule, earlyMorning)).toBe(true);
    expect(hubRuleQuietNow(quietRule, quietEnd)).toBe(false);

    const { storage, values } = storageFor({
      ...createHubOutbox(), baselineEstablished: true, nextCursor: 2,
      events: [event(1)], consumers: [consumer("quiet-client", 0, { rule: { quietHours: { start: "22:00", end: "07:00" } } })]
    });
    const notify = vi.fn();
    await expect(dispatchHubOutbox(storage, accountId, notify, lateNight)).resolves.toEqual([]);
    expect(notify).not.toHaveBeenCalled();
    expect((values.get(`${accountId}:outbox`) as HubOutbox).consumers[0]?.cursor).toBe(0);
  });

  it("skips revoked consumers and suppresses desktop output for offline dispatch", async () => {
    const { storage, values } = storageFor({
      ...createHubOutbox(), baselineEstablished: true, nextCursor: 2,
      events: [event(1)], consumers: [consumer("revoked", 0, { revoked: true }), consumer("active", 0)]
    });
    const notify = vi.fn();
    await expect(dispatchHubOutbox(storage, accountId, notify, new Date("2026-10-14T10:00:00.000Z"), true)).resolves.toEqual([]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]?.[0]).toMatchObject({ cursor: 1 });
    expect(notify.mock.calls[0]?.[2]).toBe(false);
    const persisted = values.get(`${accountId}:outbox`) as HubOutbox;
    expect(persisted.consumers.find(item => item.id === "revoked")?.cursor).toBe(0);
    expect(persisted.consumers.find(item => item.id === "active")?.cursor).toBe(1);
  });

  it("acknowledges after successful dispatch so repeated runs do not notify twice", async () => {
    const { storage, values } = storageFor({
      ...createHubOutbox(), baselineEstablished: true, nextCursor: 2,
      events: [event(1)], consumers: [consumer("consumer", 0)]
    });
    const notify = vi.fn();
    const date = new Date("2026-10-14T10:00:00.000Z");
    await dispatchHubOutbox(storage, accountId, notify, date);
    const acknowledged = values.get(`${accountId}:outbox`) as HubOutbox;
    expect(acknowledged.consumers[0]?.cursor).toBe(1);
    await dispatchHubOutbox(storage, accountId, notify, date);
    expect(notify).toHaveBeenCalledTimes(1);
    expect((values.get(`${accountId}:outbox`) as HubOutbox).consumers[0]?.cursor).toBe(1);
  });

  it("retains the consumer cursor if notification persistence fails", async () => {
    const { storage, values } = storageFor({
      ...createHubOutbox(), baselineEstablished: true, nextCursor: 2,
      events: [event(1)], consumers: [consumer("consumer", 0)]
    });
    const before = structuredClone(values.get(`${accountId}:outbox`));
    const notify = vi.fn(async () => { throw new Error("notification persistence failed"); });
    await expect(dispatchHubOutbox(storage, accountId, notify, new Date("2026-10-14T10:00:00.000Z")))
      .rejects.toThrow("notification persistence failed");
    expect(values.get(`${accountId}:outbox`)).toEqual(before);
  });

  it("reports an expired cursor for only that consumer and continues with retained delivery", async () => {
    const { storage, values } = storageFor({
      ...createHubOutbox(), baselineEstablished: true, nextCursor: 5,
      events: [event(4)], consumers: [consumer("expired", 0), consumer("current", 3)]
    });
    const notify = vi.fn();
    const warnings = await dispatchHubOutbox(storage, accountId, notify, new Date("2026-10-14T10:00:00.000Z"));
    expect(warnings).toEqual([{ consumerId: "expired", code: "CURSOR_EXPIRED" }]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]?.[0]).toMatchObject({ cursor: 4 });
    const persisted = values.get(`${accountId}:outbox`) as HubOutbox;
    expect(persisted.consumers.find(item => item.id === "expired")?.cursor).toBe(0);
    expect(persisted.consumers.find(item => item.id === "current")?.cursor).toBe(4);
  });

  it("preserves a concurrent append while acknowledging only the dispatched event", async () => {
    const { storage, values } = storageFor({
      ...createHubOutbox(), baselineEstablished: true, nextCursor: 2,
      events: [event(1)], consumers: [consumer("consumer", 0)]
    });
    let release!: () => void;
    const notify = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
    const pending = dispatchHubOutbox(storage, accountId, notify, new Date("2026-10-14T10:00:00.000Z"));
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    const concurrentlyAppended = values.get(`${accountId}:outbox`) as HubOutbox;
    saveHubOutbox(storage, accountId, {
      ...concurrentlyAppended, nextCursor: 3,
      events: [...concurrentlyAppended.events, event(2)]
    }, "2026-10-14T10:00:01.000Z");
    release();
    await pending;
    const persisted = values.get(`${accountId}:outbox`) as HubOutbox;
    expect(persisted.events.map(item => item.cursor)).toEqual([1, 2]);
    expect(persisted.consumers[0]?.cursor).toBe(1);
  });

  it("preserves a concurrent revocation while notification persistence is pending", async () => {
    const { storage, values } = storageFor({
      ...createHubOutbox(), baselineEstablished: true, nextCursor: 2,
      events: [event(1)], consumers: [consumer("consumer", 0)]
    });
    let release!: () => void;
    const notify = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
    const pending = dispatchHubOutbox(storage, accountId, notify, new Date("2026-10-14T10:00:00.000Z"));
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    const current = values.get(`${accountId}:outbox`) as HubOutbox;
    saveHubOutbox(storage, accountId, {
      ...current,
      consumers: current.consumers.map(item => item.id === "consumer" ? { ...item, revoked: true } : item)
    }, "2026-10-14T10:00:01.000Z");
    release();
    await pending;
    const persisted = values.get(`${accountId}:outbox`) as HubOutbox;
    expect(persisted.consumers[0]).toMatchObject({ id: "consumer", cursor: 0, revoked: true });
  });

  it("coalesces a long resume backlog into one persisted summary and advances past every page", async () => {
    let state = { ...createHubOutbox(), baselineEstablished: true };
    state = { ...state, consumers: [consumer("consumer", 0)] };
    state = appendHubEvents(state, Array.from({ length: 205 }, (_, index) => ({
      ...event(index + 1), id: `event-${index + 1}`
    })));
    const { storage, values } = storageFor(state);
    const notify = vi.fn();
    await dispatchHubOutbox(storage, accountId, notify, new Date("2026-10-14T10:00:00.000Z"), false, { resume: true });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]?.[0]).toMatchObject({ kind: "updates.summary", cursor: 205, entityId: "hub" });
    expect((values.get(`${accountId}:outbox`) as HubOutbox).consumers[0]?.cursor).toBe(205);
    await dispatchHubOutbox(storage, accountId, notify, new Date("2026-10-14T10:00:01.000Z"));
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("keeps a resume backlog queued through quiet hours", async () => {
    const { storage, values } = storageFor({
      ...createHubOutbox(), baselineEstablished: true, nextCursor: 2,
      events: [event(1)], consumers: [consumer("consumer", 0, { rule: { quiet: true } })]
    });
    const notify = vi.fn();
    await dispatchHubOutbox(storage, accountId, notify, new Date("2026-10-14T10:00:00.000Z"), false, { resume: true });
    expect(notify).not.toHaveBeenCalled();
    expect((values.get(`${accountId}:outbox`) as HubOutbox).consumers[0]?.cursor).toBe(0);
  });

  it("persists a quiet wake boundary and summarizes it on a later ordinary dispatch after restart", async () => {
    const quietRule = rule({ quietHours: { start: "22:00", end: "07:00" } });
    const { storage, values } = storageFor({
      ...createHubOutbox(), baselineEstablished: true, nextCursor: 2,
      events: [event(1)], consumers: [consumer("consumer", 0, { rule: quietRule })]
    });
    const notify = vi.fn();
    await dispatchHubOutbox(storage, accountId, notify, new Date(2026, 9, 14, 23, 30), false, { resume: true });
    expect(notify).not.toHaveBeenCalled();
    const saved = values.get(`${accountId}:outbox`) as HubOutbox;
    expect(saved.consumers[0]).toMatchObject({ cursor: 0, resumeThrough: 1 });

    const restarted = storageFor(structuredClone(saved));
    const laterNotify = vi.fn();
    await dispatchHubOutbox(restarted.storage, accountId, laterNotify, new Date(2026, 9, 15, 7, 0));
    expect(laterNotify).toHaveBeenCalledTimes(1);
    expect(laterNotify.mock.calls[0]?.[0]).toMatchObject({ kind: "updates.summary", cursor: 1 });
    expect((restarted.values.get(`${accountId}:outbox`) as HubOutbox).consumers[0]).toMatchObject({ cursor: 1 });
    expect((restarted.values.get(`${accountId}:outbox`) as HubOutbox).consumers[0]?.resumeThrough).toBeUndefined();
    await dispatchHubOutbox(restarted.storage, accountId, laterNotify, new Date(2026, 9, 15, 7, 0, 1));
    expect(laterNotify).toHaveBeenCalledTimes(1);
  });

  it("retains a resume boundary for a disabled consumer until notifications are re-enabled", async () => {
    const initial = {
      ...createHubOutbox(), baselineEstablished: true, nextCursor: 2,
      events: [event(1)], consumers: [consumer("consumer", 0, { rule: { enabled: false } })]
    } satisfies HubOutbox;
    const { storage, values } = storageFor(initial);
    const notify = vi.fn();
    await dispatchHubOutbox(storage, accountId, notify, new Date("2026-10-14T10:00:00.000Z"), false, { resume: true });
    expect(notify).not.toHaveBeenCalled();
    expect((values.get(`${accountId}:outbox`) as HubOutbox).consumers[0]?.resumeThrough).toBe(1);

    const marked = values.get(`${accountId}:outbox`) as HubOutbox;
    saveHubOutbox(storage, accountId, {
      ...marked,
      consumers: marked.consumers.map(item => item.id === "consumer" ? { ...item, rule: { ...item.rule, enabled: true } } : item)
    }, "2026-10-14T10:01:00.000Z");
    await dispatchHubOutbox(storage, accountId, notify, new Date("2026-10-14T10:02:00.000Z"));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]?.[0]).toMatchObject({ kind: "updates.summary" });
  });

  it("does not acknowledge resume events if summary persistence fails", async () => {
    const { storage, values } = storageFor({
      ...createHubOutbox(), baselineEstablished: true, nextCursor: 2,
      events: [event(1)], consumers: [consumer("consumer", 0)]
    });
    const notify = vi.fn(async () => { throw new Error("summary persistence failed"); });
    await expect(dispatchHubOutbox(storage, accountId, notify, new Date("2026-10-14T10:00:00.000Z"), false, { resume: true }))
      .rejects.toThrow("summary persistence failed");
    expect((values.get(`${accountId}:outbox`) as HubOutbox).consumers[0]?.cursor).toBe(0);
  });

  it("preserves appends and revocation while a resume summary is being persisted", async () => {
    const { storage, values } = storageFor({
      ...createHubOutbox(), baselineEstablished: true, nextCursor: 2,
      events: [event(1)], consumers: [consumer("consumer", 0)]
    });
    let release!: () => void;
    const notify = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
    const pending = dispatchHubOutbox(storage, accountId, notify, new Date("2026-10-14T10:00:00.000Z"), false, { resume: true });
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    const current = values.get(`${accountId}:outbox`) as HubOutbox;
    saveHubOutbox(storage, accountId, {
      ...current, nextCursor: 3, events: [...current.events, event(2)],
      consumers: current.consumers.map(item => item.id === "consumer" ? { ...item, revoked: true } : item)
    }, "2026-10-14T10:00:01.000Z");
    release();
    await pending;
    expect(values.get(`${accountId}:outbox`)).toMatchObject({
      consumers: [{ id: "consumer", cursor: 0, revoked: true }], events: [{ cursor: 1 }, { cursor: 2 }]
    });
  });
});
