import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ servers: [] as Server[] }));
vi.mock("node:net", async importOriginal => {
  const original = await importOriginal<typeof import("node:net")>();
  return {
    ...original,
    createServer: (...args: Parameters<typeof original.createServer>) => {
      const server = original.createServer(...args);
      state.servers.push(server);
      return server;
    }
  };
});
vi.mock("node:fs/promises", async importOriginal => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...original,
    chmod: async (...args: Parameters<typeof original.chmod>) => {
      if (String(args[0]).endsWith("host.sock")) throw new Error("SYNTHETIC_SOCKET_CHMOD_FAILED");
      return original.chmod(...args);
    }
  };
});

import { startHubLocalHost } from "./hubLocalHost";

const directories: string[] = [];
afterEach(async () => {
  for (const server of state.servers.splice(0)) {
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

describe("Hub host failed startup cleanup", () => {
  it("closes its listening server if socket permission setup fails", async () => {
    const directory = await mkdtemp(join(tmpdir(), "campusos-rpc-startup-cleanup-"));
    directories.push(directory);
    await expect(startHubLocalHost({
      directory, enabled: true,
      business: { getAccountId: () => "synthetic-account", execute: async () => null }
    })).rejects.toThrow("SYNTHETIC_SOCKET_CHMOD_FAILED");
    expect(state.servers[0]?.listening).toBe(false);
    expect(await readdir(directory)).toEqual([]);
  });
});
