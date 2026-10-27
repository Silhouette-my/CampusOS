import { describe, expect, it } from "vitest";
import type { AiAssistantExtractionIntent, AiAssistantExtractionResult, AiAssistantExtractedField } from "@campusos/shared";
import { inboxCandidatesFromAssistant, inboxRecordCandidates, proposeInboxCandidates } from "../../../shared/src/hubInboxCandidates";
import type { InboxRecord } from "../../../shared/src/hubInbox";

const field = <T>(value: T, evidence: AiAssistantExtractedField<T>["evidence"] = null): AiAssistantExtractedField<T> => ({ value, evidence, confidence: "high", source: "explicit", needsConfirmation: false });
const intent = (overrides: Partial<AiAssistantExtractionIntent> = {}): AiAssistantExtractionIntent => ({
  id: "proposal-1", intent: "create", kind: "deadline", title: field("实验报告"), description: field(""),
  deadlineAt: field<string | null>(null), startAt: field<string | null>(null), endAt: field<string | null>(null),
  durationMinutes: field<number | null>(null), location: field<string | null>(null), courseName: field<string | null>(null),
  confidence: "high", missingFields: [], warnings: [], fingerprint: "synthetic", ...overrides
});
const envelope = (sourceText: string, intents: AiAssistantExtractionIntent[]): AiAssistantExtractionResult => ({ intent: "general", sourceText, source: { app: "manual" }, schemaVersion: 3, promptVersion: "synthetic", intents, unresolvedQuestions: [] });
const input = (text: string) => ({ title: "通知", text, source: "manual" as const });
const record = (text: string): InboxRecord => ({ ...input(text), proposedDueAt: null, evidence: null, warnings: [], id: "record-1", capturedAt: "2026-10-25T00:00:00Z", processed: false, workspaceId: null, linkedItemId: null, scheduledTaskId: null });

describe("Inbox candidate proposals", () => {
  it("organizes multiple lines without losing original spans, CRLF or explicit course labels", () => {
    const text = "  1. 【物理】实验报告 2026-11-01T18:00:00+08:00\r\n\r\n- 【英语】阅读练习，周五交";
    const candidates = proposeInboxCandidates(input(text));
    expect(candidates).toHaveLength(2);
    expect(candidates[0]).toMatchObject({ courseName: "物理", type: "deadline", startAt: null, endAt: "2026-11-01T18:00:00+08:00" });
    expect(candidates[1]).toMatchObject({ courseName: "英语", startAt: null, endAt: null });
    for (const candidate of candidates) {
      expect(text.slice(candidate.evidence.start, candidate.evidence.end)).toBe(candidate.evidence.text);
      if (candidate.timeEvidence) expect(text.slice(candidate.timeEvidence.start, candidate.timeEvidence.end)).toBe(candidate.timeEvidence.text);
      expect(candidate).not.toHaveProperty("scheduledTaskId");
    }
  });

  it("keeps ambiguous, relative and impossible dates unknown", () => {
    for (const text of ["明天交报告", "报告 2026-11-01T18:00:00Z 或 2026-11-02T18:00:00Z", "报告 2026-02-30T18:00:00Z"]) {
      expect(proposeInboxCandidates(input(text))[0]).toMatchObject({ startAt: null, endAt: null, timeEvidence: null });
    }
  });

  it("does not silently truncate long notices or title evidence", () => {
    expect(() => proposeInboxCandidates(input(Array.from({ length: 21 }, (_, i) => `第${i + 1}项`).join("\n")))).toThrow("超过20条");
    const long = "合成原文".repeat(100);
    const candidate = proposeInboxCandidates(input(long))[0]!;
    expect(candidate.title).toBe("通知");
    expect(candidate.evidence.text).toBe(long);
    expect(candidate.warnings.some(warning => warning.includes("编辑事项标题"))).toBe(true);
  });

  it("preserves existing record-level schedule links and lazily prepares unscheduled legacy records", () => {
    const before = record("【物理】实验报告");
    expect(inboxRecordCandidates(before)).toMatchObject([{ id: "candidate-1", courseName: "物理", scheduledTaskId: null }]);
    expect(before).not.toHaveProperty("candidates");
    expect(inboxRecordCandidates({ ...before, scheduledTaskId: "existing-task" })).toEqual([]);
    const saved = [{ ...proposeInboxCandidates(input(before.text))[0]!, id: "candidate-server", scheduledTaskId: "saved-task" }];
    expect(inboxRecordCandidates({ ...before, candidates: saved })).toEqual(saved);
  });

  it("accepts only create proposals from the exact current source text", () => {
    const result = envelope("原文", [intent(), intent({ id: "cancel", intent: "cancel" }), intent({ id: "update", intent: "update" })]);
    const candidates = inboxCandidatesFromAssistant(result, "原文");
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ title: "实验报告", evidence: { start: 0, end: 2, text: "原文" }, endAt: null });
    expect(() => inboxCandidatesFromAssistant(result, "新原文")).toThrow("原文已变化");
  });

  it("does not turn AI-inferred or confirmation-required dates into a proposed deadline", () => {
    const text = "周五交报告";
    const inferred = field<string | null>("2026-10-30T18:00:00+08:00", { start: 0, end: 2, text: "周五" });
    for (const deadlineAt of [inferred, { ...inferred, source: "inferred" as const }, { ...inferred, needsConfirmation: true }]) {
      const candidate = inboxCandidatesFromAssistant(envelope(text, [intent({ deadlineAt })]), text)[0]!;
      expect(candidate.endAt).toBeNull();
      expect(candidate.timeEvidence?.text).toBe("周五");
      expect(candidate.warnings.some(warning => warning.includes("待确认"))).toBe(true);
    }
  });

  it("proposes an explicit evidenced ISO date, keeping start unknown and event type separate", () => {
    const text = "截止 2026-11-01T18:00:00+08:00";
    const evidence = { start: 3, end: text.length, text: text.slice(3) };
    const time = field<string | null>("2026-11-01T10:00:00Z", evidence);
    const deadline = inboxCandidatesFromAssistant(envelope(text, [intent({ deadlineAt: time })]), text)[0]!;
    expect(deadline).toMatchObject({ type: "deadline", startAt: null, endAt: evidence.text, timeEvidence: evidence });
    expect(inboxCandidatesFromAssistant(envelope(text, [intent({ kind: "event", endAt: time })]), text)[0]?.type).toBe("fixed");
  });
});
