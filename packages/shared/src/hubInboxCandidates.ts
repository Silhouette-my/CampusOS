import type { AiAssistantExtractionResult } from "./pluginCapabilities";
import type { CaptureInput, InboxRecord } from "./hubInbox";
import { previewCapture } from "./hubInbox";

export type CandidateEvidence = { start: number; end: number; text: string };
export type InboxCandidateFields = {
  title: string;
  courseName: string | null;
  type: "deadline" | "fixed";
  startAt: string | null;
  endAt: string | null;
};
export type InboxCandidateProposal = InboxCandidateFields & {
  evidence: CandidateEvidence;
  timeEvidence: CandidateEvidence | null;
  warnings: string[];
};
export type InboxCandidate = InboxCandidateProposal & { id: string; scheduledTaskId: string | null };
export type AdoptInboxCandidateInput = InboxCandidateFields & {
  id: string;
  candidateId: string;
  expectedAccountId: string;
  expectedRevision: number;
};

export const MAX_INBOX_CANDIDATES = 20;

/** A local, line-based organizing aid, not semantic extraction or a source assertion. */
export const proposeInboxCandidates = (input: CaptureInput): InboxCandidateProposal[] => {
  const lines = [...input.text.matchAll(/[^\r\n]+/g)].filter(match => match[0].trim());
  if (lines.length > MAX_INBOX_CANDIDATES) throw new Error("候选超过20条，请把本次通知缩小到20个非空段落以内。");
  return lines.map(match => {
    const text = match[0].trim();
    const start = match.index! + match[0].indexOf(text);
    const evidence = { start, end: start + text.length, text };
    const preview = previewCapture({ ...input, text });
    const course = text.match(/^\s*(?:[-*•]|\d+[.、)])?\s*【([^】]{1,100})】/);
    const label = text.replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, "").replace(/^【[^】]+】\s*/, "");
    const timeStart = preview.evidence ? text.indexOf(preview.evidence) : -1;
    return {
      title: label.length <= 300 ? label || input.title : input.title,
      courseName: course?.[1]?.trim() || null,
      type: "deadline" as const,
      startAt: null,
      endAt: preview.proposedDueAt,
      evidence,
      timeEvidence: timeStart < 0 ? null : { start: start + timeStart, end: start + timeStart + preview.evidence!.length, text: preview.evidence! },
      warnings: ["按原文段落整理，事项含义与时间用途需你核对。", ...preview.warnings,
        ...(label.length > 300 ? ["本段较长，暂用捕获标题；请编辑事项标题。"] : [])]
    };
  });
};

/** Old saved records have no candidates. Their original schedule link remains authoritative. */
export const inboxRecordCandidates = (record: InboxRecord): InboxCandidate[] => record.scheduledTaskId ? [] :
  record.candidates ?? proposeInboxCandidates(record).map((candidate, index) => ({ ...candidate, id: `candidate-${index + 1}`, scheduledTaskId: null }));

/** AI proposes creates only. Updates/cancellations must not become new local tasks. */
export const inboxCandidatesFromAssistant = (result: AiAssistantExtractionResult, sourceText: string): InboxCandidateProposal[] => {
  if (result.sourceText !== sourceText) throw new Error("原文已变化，请重新审核。");
  const creates = result.intents.filter(intent => intent.intent === "create");
  if (creates.length > MAX_INBOX_CANDIDATES) throw new Error("候选超过20条，请缩小本次审核范围。");
  const wholeText = { start: 0, end: sourceText.length, text: sourceText };
  const explicitTime = (field: AiAssistantExtractionResult["intents"][number]["deadlineAt"]): string | null => {
    if (!field.value || field.source !== "explicit" || field.needsConfirmation || !field.evidence) return null;
    const found = previewCapture({ title: "时间依据", text: field.evidence.text, source: "manual" }).proposedDueAt;
    return found && Date.parse(found) === Date.parse(field.value) ? found : null;
  };
  return creates.map(intent => {
    const time = intent.kind === "event" ? intent.endAt : intent.deadlineAt;
    const startAt = explicitTime(intent.startAt);
    const endAt = explicitTime(time);
    return {
      title: intent.title.value,
      courseName: intent.courseName.value,
      type: intent.kind === "event" ? "fixed" : "deadline",
      startAt,
      endAt,
      evidence: intent.title.evidence ?? wholeText,
      timeEvidence: time.evidence,
      warnings: [...intent.warnings, ...(intent.title.evidence ? [] : ["标题没有直接原文证据，请对照原文核对。"]),
        ...((time.value && !endAt) || (intent.startAt.value && !startAt) ? ["相对日期或未确认的时间保留待确认，不自动填入安排时间。"] : [])]
    };
  });
};
