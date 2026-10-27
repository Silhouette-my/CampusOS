import { expect, it, vi } from "vitest";
import { createBridgeHandler, validateCaptureEnvelope } from "../../../../scripts/native-messaging/bridge.mjs";

const at = "2026-10-15T12:00:00.000Z";
const envelope = () => ({ schemaVersion: 1, type: "page.capture", action: "stage", source: "pta", observedAt: at, page: { origin: "https://synthetic.example", pathname: "/sets/1" }, records: [{ kind: "selection", text: "PTA 当前页作业元数据（pta.assignments.v1）：1 条；不含答案或代码。" }], siteSnapshot: { kind: "pta.assignments.v1", attemptedAt: at, observedAt: at, assignments: [{ sourceId: "one", title: "Synthetic set", courseName: "Synthetic course", dueAt: null, submissionStatus: "unknown", rawSubmissionStatus: null, rawScore: "0" }] } });
it("validates structured page metadata and sends only a staged receipt", async () => {
  const acceptStage = vi.fn(async () => ({ staged: true as const, id: "draft", expiresAt: at }));
  const handle = createBridgeHandler({ acceptCapture: vi.fn(), acceptStage, isOriginAuthorized: async () => true });
  const input = envelope();
  expect(validateCaptureEnvelope(input)).toBe(input);
  await expect(handle(input)).resolves.toEqual({ schemaVersion: 1, ok: true, staged: { staged: true, id: "draft", expiresAt: at } });
  expect(acceptStage).toHaveBeenCalledWith(input);
  const unsupported = envelope();
  Object.assign(unsupported.siteSnapshot.assignments[0]!, { code: "PRIVATE_CODE" });
  expect(() => validateCaptureEnvelope(unsupported)).toThrow("INVALID_SITE_SNAPSHOT");
  expect(() => validateCaptureEnvelope({ ...input, source: "zdbk" })).toThrow("INVALID_SITE_SNAPSHOT");
  expect(() => validateCaptureEnvelope({ ...input, siteSnapshot: { ...input.siteSnapshot, observedAt: "2026-10-16T12:00:00Z" } })).toThrow("INVALID_SITE_SNAPSHOT");
  const falseSubmission = envelope();
  Object.assign(falseSubmission.siteSnapshot.assignments[0]!, { rawSubmissionStatus: "已完成", submissionStatus: "submitted" });
  expect(() => validateCaptureEnvelope(falseSubmission)).toThrow("INVALID_SITE_STATUS");
});
