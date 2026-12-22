import type { HubInboxState } from "../../../shared/src/hubInbox";
import type { TodoHubItem } from "../../../shared/src/hubTodoHub";

export type TodoHubPaths = { executablePath: string; databasePath: string };
export type TodoHubConnectionState = {
  accountId: string;
  connection: TodoHubPaths | null;
  suggestedPaths: TodoHubPaths;
  /** Only filesystem metadata is checked; the candidate database is not opened. */
  suggestedAvailable?: boolean;
};
export type TodoHubPreviewRow = TodoHubItem & {
  imported: boolean;
  recordId: string | null;
  changedSinceImport: boolean;
  canImport: boolean;
  blockedReason: string | null;
};
export type TodoHubPreview = {
  id: string;
  accountId: string;
  databasePath: string;
  generatedAt: string;
  expiresAt: string;
  rows: TodoHubPreviewRow[];
};
export interface TodoHubBridge {
  load: () => Promise<TodoHubConnectionState>;
  configure: (input: TodoHubPaths & { expectedAccountId: string }) => Promise<TodoHubConnectionState>;
  preview: (input: { expectedAccountId: string }) => Promise<TodoHubPreview>;
  importSelected: (input: { expectedAccountId: string; previewId: string; keys: string[] }) => Promise<{ state: HubInboxState; imported: number; skipped: number }>;
  disconnect: (input: { expectedAccountId: string }) => Promise<TodoHubConnectionState>;
}
