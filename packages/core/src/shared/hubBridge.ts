import type { HubProjection, HubWorkState } from "@campusos/shared";

export type HubAction =
  | { kind: "work"; itemId: string; state: HubWorkState }
  | { kind: "work-batch"; itemIds: string[]; state: "archived" | "not_started"; expectedAccountId: string }
  | { kind: "claim"; itemId: string; status: "submitted" | "not_submitted" }
  | { kind: "postpone"; itemId: string; until: string }
  | { kind: "link" | "unlink"; leftId: string; rightId: string }
  | { kind: "acknowledge"; changeIds: string[] };

export interface HubBridge {
  load: () => Promise<HubProjection | null>;
  mutate: (action: HubAction) => Promise<HubProjection>;
  openSource: (itemId: string) => Promise<{ destination: "item" | "homepage" }>;
  /** Reuses workspace.sync, with its existing authenticated source boundary. */
  verify: () => Promise<void>;
}
