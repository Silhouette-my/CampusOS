/** TodoHub's cached rule result is source evidence, never a confirmed CampusOS task. */
export type TodoHubMedia = { kind: string; fileName: string | null; localPath: string | null };
export type TodoHubOrigin = {
  provider: "todohub";
  databasePath: string;
  key: string;
  source: string;
  chatId: string;
  chatName: string;
  chatType: string;
  messageId: string;
  sender: string;
  messageAt: string;
  rawDeadline: string | null;
  score: number;
  reasons: string[];
  needsConfirm: boolean;
  llmUsed: boolean;
  upstreamStatus: "open" | "done" | "ignored";
  upstreamUpdatedAt: string;
  media: TodoHubMedia | null;
};

export type TodoHubItem = Omit<TodoHubOrigin, "provider" | "databasePath" | "upstreamStatus" | "upstreamUpdatedAt"> & {
  summary: string;
  excerpt: string;
  status: "open" | "done" | "ignored";
  createdAt: string;
  updatedAt: string;
};
