import type { CaptureInput, CapturePreview, HubInboxState } from "../../../shared/src/hubInbox";
import type { AdoptInboxCandidateInput, InboxCandidateProposal } from "../../../shared/src/hubInboxCandidates";
import type { TodoHubBridge } from "./hubTodoHubBridge";

export type InboxAction =
  | { kind: "confirm"; input: CaptureInput; expectedAccountId?: string; candidates?: InboxCandidateProposal[] }
  | ({ kind: "candidate-edit" } & AdoptInboxCandidateInput)
  | { kind: "process"; id: string; processed: boolean }
  | { kind: "workspace"; name: string; workspaceKind: "course" | "project" }
  | { kind: "workspace-rename"; workspaceId: string; name: string; expectedRevision: number; expectedAccountId: string }
  | { kind: "workspace-delete"; workspaceId: string; expectedRevision: number; expectedAccountId: string }
  | { kind: "cleanup-processed"; workspaceId: string | null; expectedRevision: number; expectedAccountId: string }
  | { kind: "assign"; id: string; workspaceId: string | null; linkedItemId: string | null }
  | { kind: "workspace-items"; workspaceId: string; itemIds: string[] }
  | { kind: "delete"; id: string }
  | { kind: "clear"; expectedRevision: number };
export interface HubInboxBridge {
  todoHub?: TodoHubBridge;
  pending: () => Promise<{ id: string; accountId: string; title: string; expiresAt: string } | null>;
  reviewPending: (input: { id: string; expectedAccountId: string }) => Promise<CapturePreview>;
  discardPending: (input: { id: string; expectedAccountId: string }) => Promise<void>;
  onPendingChanged: (listener: () => void) => () => void;
  load: () => Promise<HubInboxState>;
  preview: (input: CaptureInput) => Promise<CapturePreview>;
  mutate: (action: InboxAction) => Promise<HubInboxState>;
  schedule: (input: { id: string; expectedRevision: number; title: string; startAt: string; endAt: string }) => Promise<HubInboxState>;
  adoptCandidate: (input: AdoptInboxCandidateInput) => Promise<HubInboxState>;
  importFile: () => Promise<CapturePreview | null>;
  cachedNews: () => Promise<{ id: string; title: string; summary: string | null; url: string }[]>;
}
