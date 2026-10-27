import { describe, expect, it, vi } from "vitest";
import { SiteAuthorizer } from "../../../browser-extension/src/authorization.js";
import { captureActiveSelection } from "../../../browser-extension/src/activeSelection.js";
import { captureSelectionFromActiveTab, captureSiteSnapshotFromActiveTab } from "../../../browser-extension/src/activeTabCapture.js";
import { parseStructuredFixture } from "../../../browser-extension/src/adapters/fixtureParsers.js";
import { readSemanticSiteSnapshot } from "../../../browser-extension/src/adapters/domSnapshot.js";
import { CaptureService } from "../../../browser-extension/src/serviceWorker.js";
import type { RuntimeSender } from "../../../browser-extension/src/serviceWorker.js";
import { validateCapture, type PageCaptureRequest } from "../../../browser-extension/src/protocol.js";
import { createRequire } from "node:module";

const JSDOM = createRequire(import.meta.url)("jsdom").JSDOM as new (
  markup: string,
  options: { url: string }
) => { window: Window & { close(): void } };
import { createBridgeHandler, validateCaptureEnvelope } from "../../../../scripts/native-messaging/bridge.mjs";
import { createFrameReader, decodeFrame, encodeFrame } from "../../../../scripts/native-messaging/framing.mjs";

const origin = "https://synthetic.example";
const capture = {
  schemaVersion: 1,
  type: "page.capture",
  source: "pta",
  observedAt: "2026-10-14T12:00:00.000Z",
  page: { origin, pathname: "/course/work", title: "合成页面" },
  records: [{ kind: "selection", text: "用户选择的合成文本" }]
} as const;

function setup() {
  const grants = new Set<string>();
  const permissions = {
    request: vi.fn(async ({ origins }: { origins: string[] }) => {
      origins.forEach((entry) => grants.add(entry));
      return true;
    }),
    remove: vi.fn(async ({ origins }: { origins: string[] }) => {
      origins.forEach((entry) => grants.delete(entry));
      return true;
    }),
    contains: vi.fn(async ({ origins }: { origins: string[] }) => origins.every((entry) => grants.has(entry)))
  };
  const store = {
    getAll: vi.fn(async () => structuredClone(items)),
    replace: vi.fn(async (next: typeof items) => { items = structuredClone(next); })
  };
  let items: Array<{ source: "zdbk" | "pta"; origin: string; grantedAt: string }> = [];
  const authorizer = new SiteAuthorizer(permissions, store);
  return { authorizer, permissions, store };
}

describe("browser extension permission and bridge foundation", () => {
  it("requires a per-source origin grant, validates actual top-frame sender, and stops after revocation", async () => {
    const { authorizer, permissions } = setup();
    const send = vi.fn(async () => ({ ok: true, preview: { text: "selected" } }));
    const service = new CaptureService(authorizer, { send });
    expect(await service.captureFromContentScript(capture, { tab: { id: 9, url: `${origin}/course/work` }, frameId: 0 }))
      .toEqual({ ok: false, code: "PERMISSION_REQUIRED" });
    await authorizer.authorize("pta", origin);
    expect(await service.captureFromContentScript(capture, { tab: { id: 9 }, frameId: 0, url: `${origin}/course/work` }))
      .toEqual({ ok: true, preview: { text: "selected" } });
    expect(await service.captureFromContentScript(capture, { tab: { id: 9 }, frameId: 1, url: `${origin}/course/work` }))
      .toEqual({ ok: false, code: "INVALID_SENDER" });
    expect(await service.captureFromContentScript(capture, { tab: { id: 9 }, frameId: 0, url: `${origin}/other` }))
      .toEqual({ ok: false, code: "SENDER_MISMATCH" });
    expect(await service.captureFromContentScript(capture, {
      tab: { id: 9 }, frameId: 0, url: "https://user:password@synthetic.example/course/work"
    })).toEqual({ ok: false, code: "INVALID_SENDER" });
    await authorizer.revoke("pta", origin);
    expect(await service.captureFromContentScript(capture, { tab: { id: 9 }, frameId: 0, url: `${origin}/course/work` }))
      .toEqual({ ok: false, code: "PERMISSION_REQUIRED" });
    expect(permissions.remove).toHaveBeenCalledWith({ origins: [`${origin}/*`] });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("rejects bad origins and malformed host payloads", () => {
    expect(() => validateCaptureEnvelope({ ...capture, page: { ...capture.page, origin: "https://a.example/path" } }))
      .toThrow("INVALID_PAGE");
    expect(() => validateCaptureEnvelope({ ...capture, type: "shell.exec" }))
      .toThrow("INVALID_MESSAGE");
    expect(() => validateCaptureEnvelope({ ...capture, source: "unknown" }))
      .toThrow("INVALID_MESSAGE");
    expect(() => validateCaptureEnvelope({ ...capture, action: "capture.confirm" }))
      .toThrow("INVALID_MESSAGE");
    expect(() => validateCaptureEnvelope({ ...capture, debug: true }))
      .toThrow("INVALID_MESSAGE");
  });

  it("uses the injected host contract and requires a host-side grant", async () => {
    const acceptCapture = vi.fn(async () => ({ previewId: "synthetic-preview" }));
    const acceptStage = vi.fn(async () => ({ staged: true as const, id: "draft-1", expiresAt: "2026-10-14T12:05:00.000Z" }));
    const handler = createBridgeHandler({ acceptCapture, acceptStage, isOriginAuthorized: async () => false });
    expect(await handler(capture)).toEqual({ schemaVersion: 1, ok: false, code: "PERMISSION_REQUIRED" });
    expect(acceptCapture).not.toHaveBeenCalled();
    const granted = createBridgeHandler({ acceptCapture, acceptStage, isOriginAuthorized: async (source) => source === "pta" });
    expect(await granted(capture)).toEqual({
      schemaVersion: 1,
      ok: true,
      preview: { previewId: "synthetic-preview" }
    });
    expect(acceptCapture).toHaveBeenCalledWith(capture);
    expect(acceptStage).not.toHaveBeenCalled();
  });

  it("keeps preview and staging separate and returns stage metadata only after both grants", async () => {
    const acceptCapture = vi.fn(async () => ({ previewId: "preview-1", text: "selected" }));
    const acceptStage = vi.fn(async () => ({ staged: true as const, id: "draft-1", expiresAt: "2026-10-14T12:05:00.000Z" }));
    const stagedRequest = { ...capture, action: "stage" };
    const unauthorized = createBridgeHandler({ acceptCapture, acceptStage, isOriginAuthorized: async () => false });
    expect(await unauthorized(stagedRequest)).toEqual({ schemaVersion: 1, ok: false, code: "PERMISSION_REQUIRED" });
    expect(acceptStage).not.toHaveBeenCalled();

    const authorized = createBridgeHandler({ acceptCapture, acceptStage, isOriginAuthorized: async () => true });
    expect(await authorized(capture)).toEqual({ schemaVersion: 1, ok: true, preview: { previewId: "preview-1", text: "selected" } });
    expect(acceptStage).not.toHaveBeenCalled();
    expect(await authorized(stagedRequest)).toEqual({ schemaVersion: 1, ok: true, staged: { staged: true, id: "draft-1", expiresAt: "2026-10-14T12:05:00.000Z" } });
    expect(acceptStage).toHaveBeenCalledWith(stagedRequest);

    const leakingStage = createBridgeHandler({
      acceptCapture,
      acceptStage: async () => ({ staged: true, id: "draft-1", expiresAt: "2026-10-14T12:05:00.000Z", text: "must not escape" }),
      isOriginAuthorized: async () => true
    });
    await expect(leakingStage(stagedRequest)).rejects.toThrow("INVALID_STAGE_RESPONSE");
  });

  it("parses only structured synthetic zdbk/PTA fixtures and preserves unknown status", () => {
    expect(parseStructuredFixture("pta", {
      fixtureSource: "pta",
      records: [{ externalId: "set-1", title: "Synthetic", status: "uncertain" }]
    })).toEqual([{ externalId: "set-1", title: "Synthetic", status: "unknown" }]);
    expect(() => parseStructuredFixture("zdbk", { fixtureSource: "pta", records: [] })).toThrow("INVALID_FIXTURE");
  });

  it("reports a malformed native snapshot row through the declared validation error", () => {
    for (const source of ["pta", "zdbk"] as const) {
      const collection = source === "pta" ? "assignments" : "applications";
      expect(() => validateCaptureEnvelope({
        ...capture, source,
        siteSnapshot: {
          kind: `${source}.${collection}.v1`, attemptedAt: capture.observedAt,
          observedAt: capture.observedAt, [collection]: [null]
        }
      })).toThrow("INVALID_SITE_SNAPSHOT");
    }
  });

  it("extracts only labeled zdbk application metadata from the explicitly invoked DOM adapter", () => {
    const dom = new JSDOM(`<!doctype html><title>Synthetic office page</title>
      <table><thead><tr><th>申请编号</th><th>事项名称</th><th>办理状态</th></tr></thead>
      <tbody><tr><td>APP-0042</td><td>合成证明申请</td><td>审核中<input value="never read"></td></tr></tbody></table>
      <form><input name="secret" value="must not be read"></form>`, { url: `${origin}/service/applications` });
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("window", dom.window);
    try {
      const result = readSemanticSiteSnapshot("zdbk");
      expect(result.snapshot).toMatchObject({
        kind: "zdbk.applications.v1",
        applications: [{ applicationId: "APP-0042", title: "合成证明申请", rawStatus: "审核中", status: "processing" }]
      });
      expect(JSON.stringify(result)).not.toContain("must not be read");
      expect(JSON.stringify(result)).not.toContain("never read");
      dom.window.document.querySelector("tbody td:last-child")!.textContent = "已办结";
      const completed = readSemanticSiteSnapshot("zdbk");
      expect("applications" in completed.snapshot ? completed.snapshot.applications[0]?.status : undefined).toBe("unknown");
    } finally {
      vi.unstubAllGlobals();
      dom.window.close();
    }
    const mislabelled = { ...capture, source: "zdbk" as const, siteSnapshot: {
      kind: "zdbk.applications.v1" as const, attemptedAt: capture.observedAt, observedAt: capture.observedAt,
      applications: [{ applicationId: "id", title: "title", rawStatus: "已办结", status: "approved" as const }]
    } };
    expect(() => validateCapture(mislabelled)).toThrow("INVALID_SITE_SUMMARY");
  });

  it("extracts PTA metadata without reading answers or inferring score semantics, and fails closed on unlabeled pages", () => {
    const dom = new JSDOM(`<!doctype html><title>Synthetic PTA</title>
      <table><thead><tr><th>作业编号</th><th>课程</th><th>作业名称</th><th>截止时间</th><th>提交状态</th><th>得分</th><th>答案</th></tr></thead>
      <tbody><tr><td>set-0001</td><td>合成课程</td><td>第一周练习</td><td>2026-10-20T16:00:00+08:00</td><td>等待评分</td><td>0</td><td>do-not-copy</td></tr></tbody></table>
      <form><textarea>private answer</textarea></form>`, { url: `${origin}/course/work` });
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("window", dom.window);
    try {
      const result = readSemanticSiteSnapshot("pta");
      const record = "assignments" in result.snapshot ? result.snapshot.assignments[0] : undefined;
      expect(record).toMatchObject({
        title: "第一周练习", courseName: "合成课程", dueAt: "2026-10-20T08:00:00.000Z",
        submissionStatus: "unknown", rawSubmissionStatus: "等待评分", rawScore: "0"
      });
      expect(JSON.stringify(result)).not.toContain("do-not-copy");
      expect(JSON.stringify(result)).not.toContain("private answer");
      const valid = validateCapture({ ...capture, observedAt: result.snapshot.observedAt,
        records: [{ kind: "selection", text: `PTA 当前页作业元数据（pta.assignments.v1）：1 条；不含答案或代码。` }],
        siteSnapshot: result.snapshot });
      expect(valid.siteSnapshot).toEqual(result.snapshot);

      dom.window.document.body.innerHTML = "<p>没有带字段标题的合成页面</p>";
      expect(() => readSemanticSiteSnapshot("pta")).toThrow("UNSUPPORTED_LAYOUT");
    } finally {
      vi.unstubAllGlobals();
      dom.window.close();
    }
  });

  it("keeps ambiguous completion labels unknown, rejects unstable identifiers, duplicate IDs, and invalid calendar dates", () => {
    const dom = new JSDOM(`<!doctype html><table><thead><tr><th>课程</th><th>作业名称</th><th>截止时间</th><th>提交状态</th></tr></thead>
      <tbody><tr><td>Course</td><td>Set</td><td>2026-02-30T12:00:00Z</td><td>已完成</td></tr></tbody></table>`, { url: `${origin}/course/work` });
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("window", dom.window);
    try {
      expect(() => readSemanticSiteSnapshot("pta")).toThrow("INVALID_SITE_RECORD");
      const row = dom.window.document.querySelector("tbody tr")!;
      row.children[1]!.innerHTML = '<a href="/assignment/fixture-id">Set</a>';
      const accepted = readSemanticSiteSnapshot("pta");
      const assignment = "assignments" in accepted.snapshot ? accepted.snapshot.assignments[0] : undefined;
      expect(assignment).toMatchObject({ sourceId: "/assignment/fixture-id", dueAt: null, submissionStatus: "unknown" });
      row.children[1]!.innerHTML = '<a href="/assignment/fixture-id">Set</a>';
      const second = row.cloneNode(true);
      row.parentElement!.append(second);
      expect(() => readSemanticSiteSnapshot("pta")).toThrow("DUPLICATE_SITE_RECORD");
    } finally {
      vi.unstubAllGlobals();
      dom.window.close();
    }
  });

  it("sends a user-clicked active-page snapshot through preview/stage only when the origin is authorized", async () => {
    const snapshot = {
      kind: "pta.assignments.v1" as const,
      attemptedAt: "2026-10-15T01:00:00.000Z",
      observedAt: "2026-10-15T01:00:00.000Z",
      assignments: [{
        sourceId: "synthetic-assignment", title: "Synthetic set", courseName: "Synthetic course", dueAt: null,
        submissionStatus: "unknown" as const, rawSubmissionStatus: "等待评分", rawScore: "0"
      }]
    };
    const readSiteSnapshot = vi.fn(async () => ({
      origin, pathname: "/course/work", title: "Fixture", frameId: 0, snapshot
    }));
    const api = {
      getActiveTab: vi.fn(async () => ({ id: 23, url: `${origin}/course/work?session=private` })),
      readSiteSnapshot
    };
    const captureFromContentScript = vi.fn(async (message: PageCaptureRequest) => ({
      ok: true as const, preview: { siteSnapshot: message.siteSnapshot }
    }));
    const denied = {
      isAuthorized: vi.fn(async () => false), captureFromContentScript
    } as unknown as CaptureService;
    expect(await captureSiteSnapshotFromActiveTab(api, denied, "pta", "stage"))
      .toEqual({ ok: false, code: "PERMISSION_REQUIRED" });
    expect(readSiteSnapshot).not.toHaveBeenCalled();
    expect(captureFromContentScript).not.toHaveBeenCalled();

    const allowed = {
      isAuthorized: vi.fn(async () => true), captureFromContentScript
    } as unknown as CaptureService;
    const result = await captureSiteSnapshotFromActiveTab(api, allowed, "pta", "stage");
    expect(result).toMatchObject({ ok: true });
    const request = captureFromContentScript.mock.calls[0]?.[0];
    expect(request?.action).toBe("stage");
    expect(request?.siteSnapshot).toEqual(snapshot);
    expect(request?.records[0]?.text).toContain("不含答案或代码");
    for (const suffix of ["?session=changed", "?session=private#another-assignment"]) {
      const changed = {
        ...api,
        getActiveTab: vi.fn()
          .mockResolvedValueOnce({ id: 23, url: `${origin}/course/work?session=private` })
          .mockResolvedValueOnce({ id: 23, url: `${origin}/course/work${suffix}` })
      };
      expect(await captureSiteSnapshotFromActiveTab(changed, allowed, "pta", "stage"))
        .toEqual({ ok: false, code: "SENDER_MISMATCH" });
    }
    expect(captureFromContentScript).toHaveBeenCalledTimes(1);
  });

  it("captures only selected text after an explicit action", () => {
    const document = {
      location: { origin, pathname: "/course/work" },
      title: "Fixture",
      getSelection: () => ({ toString: () => "  user selected text  " })
    };
    expect(captureActiveSelection(document, "pta", capture.observedAt).records)
      .toEqual([{ kind: "selection", text: "user selected text" }]);
    expect(() => captureActiveSelection({ ...document, getSelection: () => null }, "pta"))
      .toThrow("NO_SELECTION");
  });

  it("reads selection only from the user-selected active tab and forwards actual tab metadata", async () => {
    const api = {
      getActiveTab: vi.fn(async () => ({ id: 23, url: `${origin}/course/work?session=redacted` })),
      readSelection: vi.fn(async (tabId: number) => ({
        text: tabId === 23 ? "selected" : "wrong tab",
        origin,
        pathname: "/course/work",
        title: "Fixture",
        frameId: 0
      }))
    };
    const captureFromContentScript = vi.fn(async (_message: PageCaptureRequest, _sender: RuntimeSender) => { void _message; void _sender; return { ok: true as const }; });
    const deniedService = {
      isAuthorized: vi.fn(async () => false),
      captureFromContentScript
    } as unknown as CaptureService;
    expect(await captureSelectionFromActiveTab(api, deniedService, "pta"))
      .toEqual({ ok: false, code: "PERMISSION_REQUIRED" });
    expect(api.readSelection).not.toHaveBeenCalled();
    expect(api.getActiveTab).toHaveBeenCalledTimes(1);
    const service = {
      isAuthorized: vi.fn(async () => true),
      captureFromContentScript
    } as unknown as CaptureService;
    expect(await captureSelectionFromActiveTab(api, service, "pta")).toEqual({ ok: true });
    expect(api.readSelection).toHaveBeenCalledWith(23);
    expect(api.getActiveTab).toHaveBeenCalledTimes(3);
    expect(captureFromContentScript.mock.calls[0]?.[1]).toEqual({
      tab: { id: 23, url: `${origin}/course/work?session=redacted` },
      frameId: 0,
      url: `${origin}/course/work?session=redacted`
    });
    expect(captureFromContentScript.mock.calls[0]?.[0]?.page).toEqual({ origin, pathname: "/course/work", title: "Fixture" });
    expect(captureFromContentScript.mock.calls[0]?.[0]?.records).toEqual([{ kind: "selection", text: "selected" }]);

    const changedTabApi = {
      ...api,
      getActiveTab: vi.fn()
        .mockResolvedValueOnce({ id: 23, url: `${origin}/course/work` })
        .mockResolvedValueOnce({ id: 23, url: `${origin}/other` })
    };
    expect(await captureSelectionFromActiveTab(changedTabApi, service, "pta"))
      .toEqual({ ok: false, code: "SENDER_MISMATCH" });
    expect(captureFromContentScript).toHaveBeenCalledTimes(1);
    for (const suffix of ["?session=changed", "?session=redacted#another-assignment"]) {
      const changed = {
        ...api,
        getActiveTab: vi.fn()
          .mockResolvedValueOnce({ id: 23, url: `${origin}/course/work?session=redacted` })
          .mockResolvedValueOnce({ id: 23, url: `${origin}/course/work${suffix}` })
      };
      expect(await captureSelectionFromActiveTab(changed, service, "pta", "stage"))
        .toEqual({ ok: false, code: "SENDER_MISMATCH" });
    }
    expect(captureFromContentScript).toHaveBeenCalledTimes(1);
  });

  it("encodes bounded little-endian frames and reads coalesced frames", async () => {
    const first = encodeFrame({ hello: "校园" });
    expect(first.readUInt32LE(0)).toBe(Buffer.byteLength(JSON.stringify({ hello: "校园" })));
    expect(decodeFrame(first)).toEqual({ hello: "校园" });
    const second = encodeFrame({ next: true });
    async function* readable() { yield Buffer.concat([first, second]); }
    const read = createFrameReader(readable());
    expect(await read()).toEqual({ hello: "校园" });
    expect(await read()).toEqual({ next: true });
    const oversizedHeader = Buffer.alloc(4);
    oversizedHeader.writeUInt32LE(256 * 1024 + 1, 0);
    expect(() => decodeFrame(oversizedHeader)).toThrow("MESSAGE_TOO_LARGE");
    expect(() => encodeFrame({ data: "x".repeat(256 * 1024) })).toThrow("MESSAGE_TOO_LARGE");
    const invalidUtf8 = Buffer.alloc(13);
    invalidUtf8.writeUInt32LE(9, 0);
    Buffer.from([123, 34, 120, 34, 58, 34, 255, 34, 125]).copy(invalidUtf8, 4);
    expect(() => decodeFrame(invalidUtf8)).toThrow("INVALID_JSON_OR_UTF8");
    async function* truncated() { yield first.subarray(0, 5); }
    const readTruncated = createFrameReader(truncated());
    await expect(readTruncated()).rejects.toThrow("TRUNCATED_FRAME");
  });
});
