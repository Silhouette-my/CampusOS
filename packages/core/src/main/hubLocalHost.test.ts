import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { startHubLocalHost } from "./hubLocalHost";
import { campusRequest, campusWatch } from "../../../../scripts/campus-sdk.ts";
import { handleCampusMcp } from "../../../../scripts/campus-mcp.ts";
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function fixture(execute: (account: string) => Promise<unknown> = async (account) => ({ account }), getAccountId = () => "account-a") {
  const directory = await mkdtemp(join(tmpdir(), "campusos-rpc-test-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const host = await startHubLocalHost({ directory, enabled: true, business: { getAccountId, execute } });
  cleanups.push(() => host!.close());
  return directory;
}
describe("opt-in local desktop RPC", () => {
  it("rejects forged credentials and arbitrary operations before invoking business logic", async () => {
    let calls = 0;
    const directory = await fixture(async () => { calls++; return null; });
    const token = (JSON.parse(await readFile(join(directory, "token"), "utf8")) as { token: string }).token;
    const raw = (request: unknown) => new Promise<string>((resolve, reject) => {
      const socket = createConnection(join(directory, "host.sock")); let response = "";
      socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
      socket.on("data", (chunk) => { response += chunk.toString(); });
      socket.on("end", () => resolve(response)); socket.on("error", reject);
    });
    expect(await raw({ version: 1, id: "1", clientId: "local-cli", token: "0".repeat(64), operation: "today", args: {} })).toContain("PERMISSION_DENIED");
    expect(await raw({ version: 1, id: "2", clientId: "local-cli", token, operation: "run_shell", args: {} })).toContain("INVALID_REQUEST");
    expect(await raw({ version: 1, id: "3", clientId: "local-cli", token, operation: "today", args: {}, unexpected: true })).toContain("INVALID_REQUEST");
    expect(await raw({ version: 1, id: "4", clientId: "local-cli", token, operation: "today", args: { sql: "secret" } })).toContain("INVALID_REQUEST");
    expect(calls).toBe(0);
  });
  it("grants separate client capabilities and revokes without stopping other clients", async () => {
    const directory = await mkdtemp(join(tmpdir(), "campusos-rpc-grants-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const host = await startHubLocalHost({ directory, enabled: true, business: { getAccountId: async () => "a", execute: async () => "authorized" } });
    cleanups.push(() => host!.close());
    await expect(campusRequest("capture.preview", {}, { directory })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(await host!.grantClient("browser", ["capture.preview"])).toEqual({ clientId: "browser", scopes: ["capture.preview"] });
    expect(await campusRequest("capture.preview", {}, { directory, clientId: "browser" })).toBe("authorized");
    await expect(campusRequest("tasks.list", {}, { directory, clientId: "browser" })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(host!.grantClient("../evil", ["today"])).rejects.toThrow("INVALID_CLIENT_GRANT");
    await host!.revokeClient("browser");
    await expect(campusRequest("capture.preview", {}, { directory, clientId: "browser" })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(await campusRequest("today", {}, { directory })).toBe("authorized");
  });
  it("serializes concurrent grants so only one credential is created", async () => {
    const directory = await mkdtemp(join(tmpdir(), "campusos-rpc-concurrent-grant-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const host = await startHubLocalHost({ directory, enabled: true, business: { getAccountId: () => "a", execute: async () => null } });
    cleanups.push(() => host!.close());
    const grants = await Promise.allSettled([
      host!.grantClient("parallel", ["capture.preview"]),
      host!.grantClient("parallel", ["capture.stage"])
    ]);
    expect(grants.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(grants.filter(result => result.status === "rejected")).toHaveLength(1);
    expect(await readdir(directory)).toContain("client-parallel.json");
    expect(host!.listClients().filter(client => client.clientId === "parallel")).toHaveLength(1);
  });
  it("invalidates an in-flight authorized request as soon as revoke is called", async () => {
    const directory = await mkdtemp(join(tmpdir(), "campusos-rpc-revoke-inflight-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    let signalExecute!: () => void;
    let releaseExecute!: () => void;
    const executing = new Promise<void>(resolve => { signalExecute = resolve; });
    const gate = new Promise<void>(resolve => { releaseExecute = resolve; });
    const host = await startHubLocalHost({ directory, enabled: true, business: {
      getAccountId: () => "a",
      execute: async () => { signalExecute(); await gate; return "must not be returned"; }
    } });
    cleanups.push(() => host!.close());
    const pendingRequest = campusRequest("today", {}, { directory });
    await executing;
    const requestRejection = expect(pendingRequest).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    const revoking = host!.revokeClient("local-cli");
    releaseExecute();
    await revoking;
    await requestRejection;
    expect(await readdir(directory)).not.toContain("token");
  });
  it("close wins over a grant awaiting account lookup and removes all host artifacts", async () => {
    const directory = await mkdtemp(join(tmpdir(), "campusos-rpc-close-grant-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    let signalLookup!: () => void;
    let releaseLookup!: () => void;
    const lookupStarted = new Promise<void>(resolve => { signalLookup = resolve; });
    const lookupGate = new Promise<void>(resolve => { releaseLookup = resolve; });
    let accountLookups = 0;
    const host = await startHubLocalHost({ directory, enabled: true, business: {
      getAccountId: async () => {
        accountLookups++;
        if (accountLookups > 1) { signalLookup(); await lookupGate; }
        return "a";
      }, execute: async () => null
    } });
    const grant = host!.grantClient("late", ["capture.preview"]);
    await lookupStarted;
    const firstClose = host!.close();
    const secondClose = host!.close();
    expect(secondClose).toBe(firstClose);
    releaseLookup();
    await expect(grant).rejects.toThrow("HOST_CLOSED");
    await Promise.all([firstClose, secondClose]);
    expect(await readdir(directory)).toEqual([]);
    await expect(campusRequest("today", {}, { directory })).rejects.toMatchObject({ code: "HOST_UNAVAILABLE" });
  });
  it("revoke waits for and removes a client grant pending account lookup", async () => {
    const directory = await mkdtemp(join(tmpdir(), "campusos-rpc-revoke-grant-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    let signalLookup!: () => void;
    let releaseLookup!: () => void;
    const lookupStarted = new Promise<void>(resolve => { signalLookup = resolve; });
    const lookupGate = new Promise<void>(resolve => { releaseLookup = resolve; });
    let accountLookups = 0;
    const host = await startHubLocalHost({ directory, enabled: true, business: {
      getAccountId: async () => {
        accountLookups++;
        if (accountLookups > 1) { signalLookup(); await lookupGate; }
        return "a";
      }, execute: async () => null
    } });
    cleanups.push(() => host!.close());
    const grant = host!.grantClient("pending-revoke", ["capture.preview"]);
    await lookupStarted;
    const revoking = host!.revokeClient("pending-revoke");
    releaseLookup();
    await Promise.all([grant, revoking]);
    expect(host!.listClients().some(client => client.clientId === "pending-revoke")).toBe(false);
    expect(await readdir(directory)).not.toContain("client-pending-revoke.json");
  });
  it("requires explicit opt-in and uses owner-only credentials with one writer", async () => {
    expect(await startHubLocalHost({ directory: "/unused", enabled: false, business: { getAccountId: () => null, execute: async () => null } })).toBeNull();
    const directory = await fixture();
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    expect((await stat(join(directory, "token"))).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(join(directory, "token"), "utf8"))).toMatchObject({ version: 1, pid: process.pid, token: expect.stringMatching(/^[a-f0-9]{64}$/) });
    await expect(startHubLocalHost({ directory, enabled: true, business: { getAccountId: () => "b", execute: async () => null } })).rejects.toThrow();
    expect(await campusRequest("tasks.list", {}, { directory })).toEqual({ account: "account-a" });
    await expect(campusRequest("work.set", { id: "x", state: "done" }, { directory })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });
  it("recovers credentials and socket from a demonstrably exited host", async () => {
    const directory = await mkdtemp(join(tmpdir(), "campusos-rpc-crash-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const child = spawnSync(process.execPath, ["-e", "const fs=require('node:fs'); const net=require('node:net'); const p=require('node:path'); const d=process.argv[1]; fs.writeFileSync(p.join(d,'owner.json'),JSON.stringify({version:1,pid:process.pid}),{mode:0o600}); fs.writeFileSync(p.join(d,'client-browser.json'),JSON.stringify({version:1,pid:process.pid,token:'a'.repeat(64),clientId:'browser',scopes:['capture.preview']}),{mode:0o600}); net.createServer().listen(p.join(d,'host.sock'),()=>process.exit(0));", directory], { timeout: 3000 });
    expect(child.status).toBe(0);
    const host = await startHubLocalHost({ directory, enabled: true, business: { getAccountId: () => "a", execute: async () => "recovered" } });
    cleanups.push(() => host!.close());
    expect(await campusRequest("today", {}, { directory })).toBe("recovered");
    await host!.grantClient("browser", ["capture.preview"]);
    expect(await campusRequest("capture.preview", {}, { directory, clientId: "browser" })).toBe("recovered");
    await host!.revokeClient("local-cli");
    expect(JSON.parse(await readFile(join(directory, "owner.json"), "utf8"))).toMatchObject({ pid: process.pid });
  });
  it("honors cancellation while credential filesystem reads are pending", async () => {
    let calls = 0;
    const directory = await fixture(async () => { calls++; return null; });
    const controller = new AbortController();
    const request = campusRequest("today", {}, { directory, signal: controller.signal });
    controller.abort();
    await expect(request).rejects.toMatchObject({ code: "CANCELLED" });
    expect(calls).toBe(0);
  });
  it("discards results when accounts change during a request", async () => {
    let account = "a";
    const directory = await fixture(async () => { account = "b"; return "private a"; }, () => account);
    await expect(campusRequest("tasks.list", {}, { directory })).rejects.toMatchObject({ code: "ACCOUNT_CHANGED" });
  });
  it("binds grants to the account selected at issuance across separate requests", async () => {
    const directory = await mkdtemp(join(tmpdir(), "campusos-rpc-account-grant-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    let account = "a"; const seen: string[] = [];
    const host = await startHubLocalHost({ directory, enabled: true, business: { getAccountId: async () => account, execute: async (id) => { seen.push(id); return id; } } });
    cleanups.push(() => host!.close());
    expect(await campusRequest("today", {}, { directory })).toBe("a");
    account = "b";
    await expect(campusRequest("today", {}, { directory })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(seen).toEqual(["a"]);
    await host!.revokeClient("local-cli");
    await host!.grantClient("local-cli", ["today"]);
    expect(await campusRequest("today", {}, { directory })).toBe("b");
    expect(seen).toEqual(["a", "b"]);
  });
  it("returns stable unavailable, timeout and cancellation errors without stopping host", async () => {
    await expect(campusRequest("today", {}, { directory: "" })).rejects.toMatchObject({ code: "HOST_UNAVAILABLE" });
    const directory = await fixture(() => new Promise(() => {}));
    await expect(campusRequest("today", {}, { directory, timeoutMs: 10 })).rejects.toMatchObject({ code: "TIMEOUT" });
    const controller = new AbortController(); controller.abort();
    await expect(campusRequest("today", {}, { directory, signal: controller.signal })).rejects.toMatchObject({ code: "CANCELLED" });
  });
  it("watch exits on cancellation and MCP rejects arbitrary tools and arguments", async () => {
    const directory = await fixture(async () => ({ events: [{ account: "account-a" }], nextCursor: 1, gap: false }));
    const controller = new AbortController();
    for await (const data of campusWatch({ after: 0 }, { directory, signal: controller.signal })) { expect(data).toEqual({ account: "account-a" }); controller.abort(); }
    expect(await handleCampusMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "run_shell" } }, directory)).toHaveProperty("error");
    expect(await handleCampusMcp({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "campus_tasks", arguments: { sql: "secret" } } }, directory)).toHaveProperty("error");
    expect(await handleCampusMcp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "campus_tasks" } }, directory)).toHaveProperty("result.content");
  });
  it("advances watch cursor between polls rather than repeating a persisted page", async () => {
    const directory = await mkdtemp(join(tmpdir(), "campusos-rpc-watch-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const seen: unknown[] = [];
    const host = await startHubLocalHost({ directory, enabled: true, business: { getAccountId: () => "a", execute: async (_account, _operation, args) => { seen.push(args.after); return { events: [{ cursor: Number(args.after) + 1 }], nextCursor: Number(args.after) + 1, gap: false }; } } });
    cleanups.push(() => host!.close());
    const controller = new AbortController(); const events: unknown[] = [];
    for await (const event of campusWatch({ after: 0 }, { directory, signal: controller.signal, intervalMs: 1 })) { events.push(event); if (events.length === 2) controller.abort(); }
    expect(seen).toEqual([0, 1]); expect(events).toEqual([{ cursor: 1 }, { cursor: 2 }]);
  });
});
