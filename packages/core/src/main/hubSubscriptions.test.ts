import { describe, expect, it } from "vitest";
import { createHubOutbox, appendHubEvents, subscribeHub, readHubDelivery, acknowledgeHubDelivery, revokeHubConsumer } from "../../../shared/src/hubSubscriptions";
const rule = { id: "rule", scopes: ["course"], kinds: [], channel: "jsonl" as const, enabled: true, quiet: false };
const event = (revision: number) => ({ id: `e${revision}`, entityId: "item", revision, kind: "deadline.changed", scope: "course", observedAt: "2026-10-14", gap: false });
describe("durable outbox", () => {
  it("establishes baseline without historical notification storm, then replays until acknowledged", () => {
    let state = appendHubEvents(createHubOutbox(), [event(1)]);
    expect(state.events).toEqual([]);
    state = subscribeHub(state, "cli", rule);
    state = appendHubEvents(state, [event(2), event(2)]);
    const delivery = readHubDelivery(state, "cli");
    expect(delivery.events).toHaveLength(1);
    expect(readHubDelivery(JSON.parse(JSON.stringify(state)), "cli")).toEqual(delivery);
    state = acknowledgeHubDelivery(state, "cli", delivery.nextCursor);
    expect(readHubDelivery(state, "cli").events).toEqual([]);
  });
  it("keeps consumers independent, signals gaps and quiet mode, and denies revoked consumers", () => {
    let state = subscribeHub(appendHubEvents(createHubOutbox(), []), "cli", { ...rule, quiet: true });
    state = subscribeHub(state, "other", rule);
    state = appendHubEvents(state, [{ ...event(1), gap: true }]);
    expect(readHubDelivery(state, "cli")).toMatchObject({ quiet: true, gap: true });
    state = acknowledgeHubDelivery(state, "cli", 1);
    expect(readHubDelivery(state, "other").events).toHaveLength(1);
    expect(() => readHubDelivery(revokeHubConsumer(state, "cli"), "cli")).toThrow("PERMISSION_DENIED");
  });
  it("expires slow cursors rather than silently losing retained events", () => {
    let state = subscribeHub(appendHubEvents(createHubOutbox(), []), "cli", rule);
    state = appendHubEvents(state, [event(1), event(2), event(3)], 2);
    expect(() => readHubDelivery(state, "cli")).toThrow("Rebuild snapshot");
    expect(() => acknowledgeHubDelivery(state, "cli", 4)).toThrow("Invalid acknowledgement");
  });
  it("bounds batches and filters by explicit scope", () => {
    let state = subscribeHub(appendHubEvents(createHubOutbox(), []), "cli", rule);
    state = appendHubEvents(state, Array.from({ length: 150 }, (_, index) => ({ ...event(index + 1), scope: index === 0 ? "private" : "course" })));
    expect(readHubDelivery(state, "cli").events).toHaveLength(99);
    expect(readHubDelivery(state, "cli").nextCursor).toBe(100);
  });
});
