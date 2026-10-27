import { createHash } from "node:crypto";
import type { LocalStateStorage } from "./hubInboxService";
import { loadHubOutbox, saveHubOutbox } from "./hubEventStore";
import { readHubDelivery, acknowledgeHubDelivery, HubCursorExpired, type HubSubscriptionRule, type HubEvent } from "../../../shared/src/hubSubscriptions";

export const hubRuleQuietNow = (rule: HubSubscriptionRule, date: Date): boolean => {
  if (rule.quiet) return true;
  if (!rule.quietHours) return false;
  const current = date.getHours() * 60 + date.getMinutes();
  const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  const start = minutes(rule.quietHours.start), end = minutes(rule.quietHours.end);
  return start <= end ? current >= start && current < end : current >= start || current < end;
};
/** Reuses notification-center persistence/idempotence. Delivery status means handed to app, never user received. */
export type HubOutboxDispatchOptions = { resume?: boolean };

export const dispatchHubOutbox = async (storage: LocalStateStorage, accountId: string, notify: (event: HubEvent, id: string, showDesktop: boolean) => void | Promise<unknown>, date = new Date(), offline = false, options: HubOutboxDispatchOptions = {}): Promise<{ consumerId: string; code: "CURSOR_EXPIRED" }[]> => {
  let state = loadHubOutbox(storage, accountId);
  const warnings: { consumerId: string; code: "CURSOR_EXPIRED" }[] = [];
  if (options.resume) {
    const boundary = state.nextCursor - 1;
    storage.transaction(() => {
      const latest = loadHubOutbox(storage, accountId);
      state = {
        ...latest,
        consumers: latest.consumers.map(consumer => {
          if (consumer.revoked || consumer.rule.channel !== "notification") return consumer;
          const resumeThrough = Math.max(consumer.resumeThrough ?? consumer.cursor, boundary);
          return resumeThrough > consumer.cursor ? { ...consumer, resumeThrough } : consumer;
        })
      };
      saveHubOutbox(storage, accountId, state, date.toISOString());
    });
  }
  for (const consumer of state.consumers.filter(consumer => !consumer.revoked && consumer.rule.enabled && consumer.rule.channel === "notification")) {
    let page: ReturnType<typeof readHubDelivery>;
    try { page = readHubDelivery(state, consumer.id); }
    catch (error) { if (error instanceof HubCursorExpired) { warnings.push({ consumerId: consumer.id, code: "CURSOR_EXPIRED" }); continue; } throw error; }
    const through = consumer.resumeThrough;
    if (through !== undefined) {
      // A wake boundary is durable, so a quiet/re-enabled consumer can summarize
      // the same sleep backlog later, including after an app restart.
      if (hubRuleQuietNow(consumer.rule, date)) continue;
      if (through <= consumer.cursor) {
        storage.transaction(() => {
          const latest = loadHubOutbox(storage, accountId);
          state = { ...latest, consumers: latest.consumers.map(entry => entry.id === consumer.id && entry.resumeThrough === through ? withoutResumeMarker(entry) : entry) };
          saveHubOutbox(storage, accountId, state, date.toISOString());
        });
        continue;
      }
      let scanState = state;
      let scan = page;
      const pending = page.events.filter(event => event.cursor <= through);
      try {
        while (scan.nextCursor < through) {
          scanState = acknowledgeHubDelivery(scanState, consumer.id, scan.nextCursor);
          scan = readHubDelivery(scanState, consumer.id);
          pending.push(...scan.events.filter(event => event.cursor <= through));
        }
      } catch (error) {
        if (error instanceof HubCursorExpired) { warnings.push({ consumerId: consumer.id, code: "CURSOR_EXPIRED" }); continue; }
        throw error;
      }
      if (pending.length > 0) {
        const id = `hub:${createHash("sha256").update(JSON.stringify([accountId, consumer.id, "resume", consumer.cursor, through])).digest("hex")}`;
        const summary: HubEvent = {
          cursor: through, id: `resume:${consumer.cursor + 1}:${through}`, entityId: "hub", revision: through,
          kind: "updates.summary", scope: "local", observedAt: date.toISOString(), gap: pending.some(event => event.gap)
        };
        const current = loadHubOutbox(storage, accountId).consumers.find(entry => entry.id === consumer.id);
        if (!current || current.revoked || !current.rule.enabled || hubRuleQuietNow(current.rule, date)) continue;
        await notify(summary, id, !offline);
      }
      storage.transaction(() => {
        let latest = loadHubOutbox(storage, accountId);
        const current = latest.consumers.find(entry => entry.id === consumer.id);
        if (!current || current.revoked || !current.rule.enabled || hubRuleQuietNow(current.rule, date)) { state = latest; return; }
        try {
          while (latest.consumers.find(entry => entry.id === consumer.id)!.cursor < through) {
            const currentCursor = latest.consumers.find(entry => entry.id === consumer.id)!.cursor;
            const next = readHubDelivery(latest, consumer.id).nextCursor;
            if (next <= currentCursor) break;
            latest = acknowledgeHubDelivery(latest, consumer.id, Math.min(next, through));
          }
        } catch (error) {
          if (error instanceof HubCursorExpired) warnings.push({ consumerId: consumer.id, code: "CURSOR_EXPIRED" });
          else throw error;
        }
        const acknowledged = latest.consumers.find(entry => entry.id === consumer.id)!.cursor;
        latest = { ...latest, consumers: latest.consumers.map(entry => entry.id === consumer.id && entry.resumeThrough === through && acknowledged >= through ? withoutResumeMarker(entry) : entry) };
        state = latest;
        saveHubOutbox(storage, accountId, state, date.toISOString());
      });
      continue;
    }
    if (hubRuleQuietNow(consumer.rule, date)) continue;
    // A resumed source gap is recorded, never interpreted as proof of a complete stream.
    for (const event of page.events) {
      const id = `hub:${createHash("sha256").update(JSON.stringify([accountId, event.deliveryKey])).digest("hex")}`;
      const current = loadHubOutbox(storage, accountId).consumers.find(entry => entry.id === consumer.id);
      if (!current || current.revoked || !current.rule.enabled || hubRuleQuietNow(current.rule, date)) break;
      await notify(event, id, !offline);
    }
    storage.transaction(() => {
      const latest = loadHubOutbox(storage, accountId);
      const current = latest.consumers.find(entry => entry.id === consumer.id);
      if (!current || current.revoked || !current.rule.enabled || hubRuleQuietNow(current.rule, date)) { state = latest; return; }
      state = current.cursor >= page.nextCursor ? latest : acknowledgeHubDelivery(latest, consumer.id, page.nextCursor);
      saveHubOutbox(storage, accountId, state, date.toISOString());
    });
  }
  return warnings;
};

const withoutResumeMarker = <T extends { resumeThrough?: number }>(consumer: T): T => {
  const copy = { ...consumer };
  delete copy.resumeThrough;
  return copy;
};
