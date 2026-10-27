export type CaptureInput = { text: string; title: string; source: "manual" | "news"; sourceRef?: string };
export type CapturePreview = CaptureInput & { proposedDueAt: string | null; evidence: string | null; warnings: string[] };
export type InboxRecord = CapturePreview & { id: string; capturedAt: string; processed: boolean; workspaceId: string | null; linkedItemId: string | null; scheduledTaskId: string | null; candidates?: import("./hubInboxCandidates").InboxCandidate[]; origin?: import("./hubTodoHub").TodoHubOrigin };
export type HubWorkspace = { id: string; name: string; kind: "course" | "project"; itemIds: string[] };
export type HubInboxState = { version: 1; accountId: string; revision: number; records: InboxRecord[]; workspaces: HubWorkspace[] };

/** Only explicit, fully qualified ISO timestamps are proposed. Input remains untrusted text. */
export const previewCapture = (input: CaptureInput): CapturePreview => {
  const matches = input.text.match(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})\b/g) ?? [];
  const valid = [...new Set(matches.filter(value => {
    const date = new Date(`${value.slice(0, 10)}T00:00:00Z`);
    return Number.isFinite(Date.parse(value)) && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value.slice(0, 10);
  }))];
  return { ...input, proposedDueAt: valid.length === 1 ? valid[0]! : null,
    evidence: valid.length === 1 ? valid[0]! : null,
    warnings: valid.length === 1 ? ["时间来自原文，保存日程前仍需确认用途。"] : ["时间含义未知或存在歧义；不会猜测截止时间。"] };
};

export const createInbox = (accountId: string): HubInboxState => ({ version: 1, accountId, revision: 0, records: [], workspaces: [] });
