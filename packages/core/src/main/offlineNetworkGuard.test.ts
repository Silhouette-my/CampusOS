import { spawnSync } from "node:child_process";
import dns from "node:dns";
import { Socket } from "node:net";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  installFixtureOfflineNetworkGuard,
  isFixtureLoopbackHost,
  isFixtureLoopbackUrl
} from "../../scripts/offline-network-guard.mjs";

describe("offline fixture network guard", () => {
  it("recognizes only loopback HTTP development origins", () => {
    expect(isFixtureLoopbackHost("localhost")).toBe(true);
    expect(isFixtureLoopbackHost("[::1]")).toBe(true);
    expect(isFixtureLoopbackHost("courses.zju.edu.cn")).toBe(false);
    expect(isFixtureLoopbackUrl("http://127.0.0.1:5173/src/main.tsx")).toBe(true);
    expect(isFixtureLoopbackUrl("https://courses.zju.edu.cn/")).toBe(false);
    expect(isFixtureLoopbackUrl("file:///etc/passwd")).toBe(false);
  });

  it("activates before the application entrypoint through NODE_OPTIONS", () => {
    const guardPath = fileURLToPath(new URL("../../scripts/offline-network-guard.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [
      "--input-type=module",
      "-e",
      "try { await fetch('https://courses.zju.edu.cn/'); process.exitCode = 1; } catch (error) { if (!String(error).includes('OFFLINE_FIXTURE_NETWORK_BLOCKED')) process.exitCode = 2; }"
    ], {
      encoding: "utf8",
      env: {
        ...process.env,
        CAMPUSOS_FIXTURE_OFFLINE: "1",
        NODE_OPTIONS: `--import=${pathToFileURL(guardPath).href}`
      }
    });

    expect(result.status, result.stderr).toBe(0);
  });

  it("blocks external fetch and socket access while allowing the local Vite origin", async () => {
    const originalConnect = Socket.prototype.connect;
    const originalFetch = globalThis.fetch;
    const localFetch = vi.fn(async () => new Response("offline fixture", { status: 200 }));
    Socket.prototype.connect = vi.fn(function (this: Socket) {
      return this;
    }) as typeof Socket.prototype.connect;
    globalThis.fetch = localFetch as unknown as typeof fetch;
    const restore = installFixtureOfflineNetworkGuard();
    try {
      await expect(fetch("https://courses.zju.edu.cn/")).rejects.toThrow("OFFLINE_FIXTURE_NETWORK_BLOCKED");
      expect(() => new Socket().connect({ host: "198.51.100.10", port: 443 })).toThrow("OFFLINE_FIXTURE_NETWORK_BLOCKED");
      await expect(dns.promises.resolve4("courses.zju.edu.cn")).rejects.toThrow("OFFLINE_FIXTURE_NETWORK_BLOCKED");
      await expect(dns.promises.lookup("courses.zju.edu.cn")).rejects.toThrow("OFFLINE_FIXTURE_NETWORK_BLOCKED");
      await expect(fetch("http://127.0.0.1:5173/")).resolves.toHaveProperty("status", 200);
      expect(localFetch).toHaveBeenCalledOnce();
    } finally {
      restore();
      Socket.prototype.connect = originalConnect;
      globalThis.fetch = originalFetch;
    }
  });
});
