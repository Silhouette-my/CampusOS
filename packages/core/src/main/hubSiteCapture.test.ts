import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabaseService } from "./databaseService";
import { createSiteCaptureController, parseSiteCapture } from "./hubSiteCapture";
import { loadHubState } from "./hubService";
import { loadHubOutbox } from "./hubEventStore";
import type { SiteCapture } from "../../../shared/src/siteCapture";

const at = "2026-10-15T12:00:00.000Z";
const codec = { encode: (value: string) => Buffer.from(value).toString("base64"), decode: (value: string) => Buffer.from(value, "base64").toString("utf8") };
const pta = (patch: Record<string, unknown> = {}): SiteCapture => ({ source: "pta", page: { origin: "https://synthetic.example", path: "/sets/1" }, observedAt: at,
  siteSnapshot: { kind: "pta.assignments.v1", observedAt: at, attemptedAt: at, assignments: [{ sourceId: "assignment-1", title: "Synthetic report", courseName: "Synthetic physics", dueAt: "2026-10-20T12:00:00Z", submissionStatus: "submitted", rawSubmissionStatus: "已提交", rawScore: "0", ...patch }] } });
const zdbk = (rawStatus: string, status: "unknown" | "processing" | "approved" = "unknown"): SiteCapture => ({ source: "zdbk", page: { origin: "https://synthetic.example", path: "/applications/1" }, observedAt: at,
  siteSnapshot: { kind: "zdbk.applications.v1", observedAt: at, attemptedAt: at, applications: [{ applicationId: "synthetic-id", title: "PRIVATE_APPLICATION", rawStatus, status }] } });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
const setup = async () => {
  const directory = await mkdtemp(join(tmpdir(), "campus-site-test-"));
  const storage = createDatabaseService({ databasePath: join(directory, "fixture.sqlite") });
  let account = "account-a";
  let clock = Date.parse(at);
  const onCommitted = vi.fn(async () => undefined);
  const controller = createSiteCaptureController({ storage, codec, accountId: async () => account, onChanged: vi.fn(), onCommitted, now: () => clock });
  cleanups.push(async () => { controller.close(); storage.close(); await rm(directory, { recursive: true, force: true }); });
  return { storage, controller, onCommitted, setAccount: (value: string) => { account = value; }, setClock: (value: number) => { clock = value; } };
};
const reviewAndConfirm = async (controller: Awaited<ReturnType<typeof setup>>["controller"], capture: SiteCapture) => {
  const staged = await controller.stage(capture, "account-a");
  const selection = { id: staged.id, expectedAccountId: "account-a" };
  await controller.review(selection); await controller.confirm(selection);
};

describe("explicit site capture integration", () => {
  it("does not save at stage/review, requires review and reuses Hub submission evidence without treating zero as pending", async () => {
    const { storage, controller, onCommitted } = await setup();
    const staged = await controller.stage(pta(), "account-a");
    const selection = { id: staged.id, expectedAccountId: "account-a" };
    expect(await controller.pending()).toEqual(expect.objectContaining({ source: "pta", recordCount: 1 }));
    expect(JSON.stringify(await controller.pending())).not.toContain("Synthetic report");
    expect(storage.loadHubJournal("account-a")).toBeNull();
    await expect(controller.confirm(selection)).rejects.toThrow("REVIEW_REQUIRED");
    await controller.review(selection);
    expect(storage.loadHubJournal("account-a")).toBeNull();
    await controller.confirm(selection);
    expect(onCommitted).toHaveBeenCalledWith("account-a");
    const state = loadHubState(storage, "account-a");
    expect(state.items).toHaveLength(1);
    expect(state.items[0]).toMatchObject({ source: { connector: "pta" }, submissionEvidence: { status: "submitted" }, workState: "not_started", assignment: { sourceUrl: "https://synthetic.example/sets/1" } });
    expect(state.sources[0]).toMatchObject({ coverage: "partial", gapDetected: true });
    expect(JSON.stringify(storage.loadHubLocalState("account-a", "site-captures"))).not.toContain("Synthetic report");
    await reviewAndConfirm(controller, pta());
    expect(loadHubState(storage, "account-a").items).toHaveLength(1);
    expect(loadHubState(storage, "account-a").changeJournal.filter(event => event.kind === "added")).toHaveLength(1);
    expect(loadHubOutbox(storage, "account-a").events).toHaveLength(0); // Initial baseline is deliberately quiet.
  });

  it("retains unrelated rows, emits one opaque event for raw application status changes, and never guesses stages", async () => {
    const { storage, controller } = await setup();
    await reviewAndConfirm(controller, zdbk("初始校验"));
    await reviewAndConfirm(controller, zdbk("等待补充材料"));
    await reviewAndConfirm(controller, zdbk("等待补充材料"));
    const events = loadHubOutbox(storage, "account-a").events.filter(event => event.kind === "application.status_changed");
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toMatch(/PRIVATE_APPLICATION|synthetic-id|等待补充材料/);
    const saved = await controller.saved({ expectedAccountId: "account-a" });
    expect(saved[0]?.capture.siteSnapshot).toMatchObject({ applications: [{ rawStatus: "等待补充材料", status: "unknown" }] });
    expect(loadHubState(storage, "account-a").items).toHaveLength(0);
  });

  it("preserves existing tasks when another rendered page is missing them", async () => {
    const { storage, controller } = await setup();
    await reviewAndConfirm(controller, pta());
    await reviewAndConfirm(controller, pta({ sourceId: "assignment-2", title: "Other task" }));
    expect(loadHubState(storage, "account-a").items).toHaveLength(2);
    expect(loadHubState(storage, "account-a").items.every(item => !item.removedAt)).toBe(true);
  });

  it("expires drafts, rejects parallel stage and account changes before writing", async () => {
    const { storage, controller, setClock, setAccount } = await setup();
    const staged = await controller.stage(pta(), "account-a");
    await expect(controller.stage(pta(), "account-a")).rejects.toThrow("PENDING_CAPTURE_EXISTS");
    const selection = { id: staged.id, expectedAccountId: "account-a" };
    await controller.review(selection); setAccount("account-b");
    await expect(controller.confirm(selection)).rejects.toThrow("ACCOUNT_CHANGED");
    expect(await controller.pending()).toBeNull();
    expect(storage.loadHubJournal("account-a")).toBeNull();
    setAccount("account-a"); const next = await controller.stage(pta(), "account-a");
    setClock(Date.parse(at) + 300001);
    await expect(controller.review({ id: next.id, expectedAccountId: "account-a" })).rejects.toThrow("PENDING_CAPTURE_EXPIRED");
  });

  it("rolls back the Hub/outbox when protected persistence fails", async () => {
    const { storage } = await setup();
    const controller = createSiteCaptureController({ storage, codec: { ...codec, encode: () => { throw new Error("VAULT_UNAVAILABLE"); } }, accountId: async () => "account-a", onChanged: vi.fn(), onCommitted: vi.fn(), now: () => Date.parse(at) });
    try {
      await expect(reviewAndConfirm(controller, pta())).rejects.toThrow("VAULT_UNAVAILABLE");
      expect(storage.loadHubJournal("account-a")).toBeNull();
      expect(loadHubOutbox(storage, "account-a").events).toHaveLength(0);
    } finally { controller.close(); }
  });

  it("commits concurrent confirmations only once and distinguishes post-commit refresh failure", async () => {
    const { storage, controller } = await setup();
    const staged = await controller.stage(pta(), "account-a");
    const input = { id: staged.id, expectedAccountId: "account-a" };
    await controller.review(input);
    const results = await Promise.allSettled([controller.confirm(input), controller.confirm(input)]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(loadHubState(storage, "account-a").items).toHaveLength(1);
    const failedRefresh = createSiteCaptureController({ storage, codec, accountId: async () => "account-a", onChanged: vi.fn(), onCommitted: async () => { throw new Error("REFRESH_FAILED"); }, now: () => Date.parse(at) });
    try {
      await expect(reviewAndConfirm(failedRefresh, pta({ sourceId: "second" }))).rejects.toThrow("网页记录已保存");
      expect(loadHubState(storage, "account-a").items).toHaveLength(2);
      expect(await failedRefresh.pending()).toBeNull();
    } finally { failedRefresh.close(); }
  });

  it("rejects unrecognized fields, answer content, cross-origin paths and ambiguous timestamps at the host boundary", () => {
    expect(() => parseSiteCapture({ ...pta(), page: { origin: "https://synthetic.example", path: "//other.example/read" } })).toThrow("PERMISSION_DENIED");
    expect(() => parseSiteCapture(pta({ answer: "PRIVATE_ANSWER" }))).toThrow("INVALID_SITE_SNAPSHOT");
    expect(() => parseSiteCapture(pta({ dueAt: "2026-10-20 12:00" }))).toThrow("INVALID_SITE_SNAPSHOT");
    expect(() => parseSiteCapture({ ...pta(), source: "zdbk" })).toThrow("INVALID_SITE_SNAPSHOT");
  });
});
