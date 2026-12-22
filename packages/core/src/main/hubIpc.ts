import { shell } from "electron";
import { z } from "zod";
import type { HubProjection } from "@campusos/shared";
import type { HubAction } from "../shared/hubBridge";
import { registerTrustedIpcHandler } from "./trustedIpc";
import { hubProjection, loadHubState, mutateHubState, type HubStorage } from "./hubService";

const id = z.string().min(1).max(2048);
const actionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("work"), itemId: id, state: z.enum(["not_started", "in_progress", "done", "archived"]) }),
  z.strictObject({ kind: z.literal("work-batch"), itemIds: z.array(id).min(1).max(1000), state: z.enum(["archived", "not_started"]), expectedAccountId: id }),
  z.strictObject({ kind: z.literal("claim"), itemId: id, status: z.enum(["submitted", "not_submitted"]) }),
  z.strictObject({ kind: z.literal("postpone"), itemId: id, until: z.iso.datetime({ offset: true }) }),
  z.strictObject({ kind: z.literal("link"), leftId: id, rightId: id }),
  z.strictObject({ kind: z.literal("unlink"), leftId: id, rightId: id }),
  z.strictObject({ kind: z.literal("acknowledge"), changeIds: z.array(id).min(1).max(100) })
]);

export const createHubController = (options: {
  database: () => HubStorage;
  accountId: () => Promise<string | null>;
  now?: () => string;
  onChanged: (action: HubAction) => Promise<void>;
  openExternal?: (url: string) => Promise<void>;
}) => {
  const now = options.now ?? (() => new Date().toISOString());
  const requireAccount = async (): Promise<string> => {
    const accountId = await options.accountId();
    if (!accountId) throw new Error("PERMISSION_DENIED: 需要当前已验证账号。");
    return accountId;
  };
  return {
    load: async (): Promise<HubProjection | null> => {
      const accountId = await options.accountId();
      return accountId ? hubProjection(loadHubState(options.database(), accountId), now()) : null;
    },
    mutate: async (input: unknown): Promise<HubProjection> => {
      const action: HubAction = actionSchema.parse(input);
      const accountId = await requireAccount();
      const database = options.database();
      const state = database.transaction(() => {
        const updated = mutateHubState(loadHubState(database, accountId), action, now());
        database.saveHubJournal(accountId, updated, now());
        return updated;
      });
      await options.onChanged(action);
      if (await requireAccount() !== accountId) throw new Error("PERMISSION_DENIED: 账号已改变。");
      return hubProjection(state, now());
    },
    openSource: async (input: unknown): Promise<{ destination: "item" | "homepage" }> => {
      const itemId = id.parse(input);
      const accountId = await requireAccount();
      const item = loadHubState(options.database(), accountId).items.find(candidate => candidate.id === itemId);
      if (!item) throw new Error("Unknown Hub item");
      const sourceUrl = item.assignment.sourceUrl;
      const url = new URL(sourceUrl ?? "https://courses.zju.edu.cn/");
      if (url.protocol !== "https:" || url.hostname !== "courses.zju.edu.cn" || url.username || url.password || url.port) {
        throw new Error("PERMISSION_DENIED: 来源链接不在允许的学在浙大范围。");
      }
      if (!options.openExternal && process.env.CAMPUSOS_FIXTURE_OFFLINE === "1") throw new Error("OFFLINE_FIXTURE: 离线模式不打开外部来源。");
      await (options.openExternal ?? shell.openExternal)(url.href);
      return { destination: sourceUrl ? "item" : "homepage" };
    }
  };
};

export const registerHubHandlers = (options: Parameters<typeof createHubController>[0]): void => {
  const controller = createHubController(options);
  registerTrustedIpcHandler("campusos:hub:load", () => controller.load());
  registerTrustedIpcHandler("campusos:hub:mutate", (input: unknown) => controller.mutate(input));
  registerTrustedIpcHandler("campusos:hub:open-source", (input: unknown) => controller.openSource(input));
};
