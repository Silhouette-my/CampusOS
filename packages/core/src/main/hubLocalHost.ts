import { randomBytes, timingSafeEqual } from "node:crypto";
import { lstat, mkdir, chmod, writeFile, unlink, readFile, readdir } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { pageCampusData, pagedOperations, parsePageArgs } from "../../../../scripts/campus-pagination.ts";

export const hubHostOperations = ["tasks.list", "today", "inbox.list", "sources.list", "changes.list", "watch.read", "capture.preview", "capture.stage", "subscriptions.list", "subscriptions.preview", "calendar.export", "work.set", "changes.ack", "capture.confirm", "inbox.process", "workspace.set", "subscriptions.set", "subscriptions.ack", "subscriptions.revoke", "host.status", "host.stop"] as const;
export type HubHostOperation = typeof hubHostOperations[number];
export type HubLocalBusiness = {
  getAccountId: () => string | null | Promise<string | null>;
  execute: (accountId: string, operation: HubHostOperation, args: Record<string, unknown>) => Promise<unknown>;
};
const readOperations: readonly HubHostOperation[] = ["tasks.list", "today", "sources.list", "changes.list", "watch.read", "subscriptions.list", "subscriptions.preview", "calendar.export", "host.status"];
const validClientId = (id: string) => /^[a-z][a-z0-9-]{0,63}$/.test(id);
const maximumBytes = 64 * 1024;
async function removeCrashedHost(ownerPath: string, socketPath: string, directoryPath: string): Promise<void> {
  const credential = await lstat(ownerPath);
  if (!credential.isFile() || credential.isSymbolicLink() || credential.uid !== process.getuid?.() || (credential.mode & 0o077) !== 0) throw new Error("UNSAFE_RUNTIME_CREDENTIAL");
  const stored = JSON.parse(await readFile(ownerPath, "utf8")) as { version?: number; pid?: number };
  if (stored.version !== 1 || !Number.isInteger(stored.pid) || stored.pid! <= 0) throw new Error("HOST_OWNERSHIP_UNKNOWN");
  try { process.kill(stored.pid!, 0); throw new Error("HOST_ALREADY_RUNNING"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
  let socket;
  try { socket = await lstat(socketPath); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (socket && (!socket.isSocket() || socket.uid !== credential.uid)) throw new Error("UNSAFE_RUNTIME_SOCKET");
  if (socket) await new Promise<void>((resolve, reject) => {
    const probe = createConnection(socketPath);
    const timer = setTimeout(() => { probe.destroy(); reject(new Error("HOST_OWNERSHIP_UNKNOWN")); }, 1000);
    probe.once("connect", () => { clearTimeout(timer); probe.destroy(); reject(new Error("HOST_ALREADY_RUNNING")); });
    probe.once("error", (error: NodeJS.ErrnoException) => { clearTimeout(timer); probe.destroy(); if (error.code === "ECONNREFUSED" || error.code === "ENOENT") resolve(); else reject(error); });
  });
  const current = await lstat(ownerPath);
  if (current.ino !== credential.ino || current.dev !== credential.dev) throw new Error("HOST_OWNERSHIP_CHANGED");
  for (const name of await readdir(directoryPath)) {
    if (name !== "token" && !/^client-[a-z][a-z0-9-]{0,63}\.json$/.test(name)) continue;
    const path = join(directoryPath, name);
    const file = await lstat(path);
    if (!file.isFile() || file.isSymbolicLink() || file.uid !== credential.uid || (file.mode & 0o077) !== 0) throw new Error("UNSAFE_RUNTIME_CREDENTIAL");
    const record = JSON.parse(await readFile(path, "utf8")) as { version?: number; pid?: number };
    if (record.version !== 1 || record.pid !== stored.pid) throw new Error("HOST_OWNERSHIP_UNKNOWN");
    await unlink(path);
  }
  if (socket) await unlink(socketPath);
  await unlink(ownerPath);
}
export async function startHubLocalHost(options: { directory: string; business: HubLocalBusiness; enabled: boolean; capabilities?: readonly HubHostOperation[]; requiresDesktopHost?: boolean }) {
  if (!options.enabled) return null;
  if (process.platform === "win32") throw new Error("UNSUPPORTED_PLATFORM");
  await mkdir(options.directory, { recursive: true, mode: 0o700 });
  const directory = await lstat(options.directory);
  if (!directory.isDirectory() || directory.isSymbolicLink() || directory.uid !== process.getuid?.()) throw new Error("UNSAFE_RUNTIME_DIRECTORY");
  await chmod(options.directory, 0o700);
  const socketPath = join(options.directory, "host.sock");
  const tokenPath = join(options.directory, "token");
  const ownerPath = join(options.directory, "owner.json");
  const token = randomBytes(32).toString("hex");
  const initialAccountId = await options.business.getAccountId();
  // Exclusive creation prevents a second process from replacing a live host's credentials.
  const allowed = options.capabilities ?? readOperations;
  const credential = JSON.stringify({ version: 1, pid: process.pid, token, clientId: "local-cli", scopes: allowed });
  const ownership = JSON.stringify({ version: 1, pid: process.pid });
  try { await writeFile(ownerPath, ownership, { flag: "wx", mode: 0o600 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    await removeCrashedHost(ownerPath, socketPath, options.directory);
    await writeFile(ownerPath, ownership, { flag: "wx", mode: 0o600 });
  }
  try { await writeFile(tokenPath, credential, { flag: "wx", mode: 0o600 }); }
  catch (error) { await unlink(ownerPath); throw error; }
  const sockets = new Set<Socket>();
  const grants = new Map<string, { token: string; operations: readonly HubHostOperation[]; accountId: string | null }>([["local-cli", { token, operations: allowed, accountId: initialAccountId }]]);
  const credentialPaths = new Set([tokenPath]);
  let closing = false;
  let closePromise: Promise<void> | null = null;
  let mutationQueue = Promise.resolve();
  const serializeMutation = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = mutationQueue.then(operation, operation);
    mutationQueue = result.then(() => undefined, () => undefined);
    return result;
  };
  const unlinkIfPresent = async (path: string): Promise<void> => {
    try { await unlink(path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  };
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    socket.setTimeout(10_000, () => socket.destroy());
    let bytes = 0;
    let input = "";
    const decoder = new StringDecoder("utf8");
    let accountId: string | null = null;
    let processing = false;
    socket.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maximumBytes || processing) { socket.destroy(); return; }
      input += decoder.write(chunk);
      if (!input.includes("\n")) return;
      processing = true;
      void (async () => {
        let id: unknown = null;
        try {
          const parsed: unknown = JSON.parse(input.trim());
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("INVALID_REQUEST");
          const request = parsed as Record<string, unknown>;
          id = request.id;
          if (Object.keys(request).some((key) => !["version", "id", "clientId", "token", "operation", "args"].includes(key)) || request.version !== 1 || typeof id !== "string" || id.length === 0 || id.length > 128 || typeof request.clientId !== "string" || !validClientId(request.clientId) || typeof request.token !== "string" || !hubHostOperations.includes(request.operation as HubHostOperation) || !request.args || typeof request.args !== "object" || Array.isArray(request.args)) throw new Error("INVALID_REQUEST");
          const pageArgs = (pagedOperations as readonly string[]).includes(String(request.operation)) ? parsePageArgs(request.args as Record<string, unknown>) : null;
          const grant = grants.get(request.clientId);
          if (!grant) throw new Error("PERMISSION_DENIED");
          const credential = Buffer.from(request.token);
          const expected = Buffer.from(grant.token);
          if (credential.length !== expected.length || !timingSafeEqual(credential, expected)) throw new Error("PERMISSION_DENIED");
          const operation = request.operation as HubHostOperation;
          if (!grant.operations.includes(operation)) throw new Error("PERMISSION_DENIED");
          accountId = await options.business.getAccountId();
          if (closing || grants.get(request.clientId) !== grant) throw new Error("PERMISSION_DENIED");
          if (!accountId) throw new Error("AUTH_REQUIRED");
          if (grant.accountId !== accountId) throw new Error("PERMISSION_DENIED");
          const result = await options.business.execute(accountId, operation, pageArgs ? {} : request.args as Record<string, unknown>);
          const data = pageArgs ? pageCampusData(result, `${accountId}:${operation}`, pageArgs) : result;
          if (await options.business.getAccountId() !== accountId) throw new Error("ACCOUNT_CHANGED");
          if (closing || grants.get(request.clientId) !== grant) throw new Error("PERMISSION_DENIED");
          const response = JSON.stringify({ version: 1, id, data, requiresDesktopHost: options.requiresDesktopHost ?? true });
          if (Buffer.byteLength(response) > maximumBytes) throw new Error("RESPONSE_TOO_LARGE");
          socket.end(`${response}\n`);
        } catch (error) {
          const message = error instanceof Error ? error.message : "INTERNAL_ERROR";
          const code = /^[A-Z_]+$/.test(message) ? message : "INTERNAL_ERROR";
          socket.end(`${JSON.stringify({ version: 1, id, error: { code } })}\n`);
        }
      })();
    });
  });
  server.maxConnections = 16;
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(socketPath, resolve); });
    await chmod(socketPath, 0o600);
  } catch (error) {
    if (server.listening) {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close(cause => cause ? reject(cause) : resolve()));
    }
    await unlink(tokenPath);
    await unlink(ownerPath);
    throw error;
  }
  const clientPath = (id: string) => id === "local-cli" ? tokenPath : join(options.directory, `client-${id}.json`);
  return { requiresDesktopHost: options.requiresDesktopHost ?? true, socketPath,
    listClients: () => [...grants.entries()].map(([clientId, grant]) => ({ clientId, scopes: [...grant.operations] })),
    grantClient: (clientId: string, operations: readonly HubHostOperation[]) => serializeMutation(async () => {
      if (closing) throw new Error("HOST_CLOSED");
      if (!validClientId(clientId) || grants.has(clientId) || operations.some((operation) => !hubHostOperations.includes(operation))) throw new Error("INVALID_CLIENT_GRANT");
      const accountId = await options.business.getAccountId();
      if (closing) throw new Error("HOST_CLOSED");
      if (!accountId) throw new Error("AUTH_REQUIRED");
      const clientToken = randomBytes(32).toString("hex");
      const path = clientPath(clientId);
      await writeFile(path, JSON.stringify({ version: 1, pid: process.pid, token: clientToken, clientId, scopes: operations }), { flag: "wx", mode: 0o600 });
      credentialPaths.add(path);
      if (closing) {
        await unlinkIfPresent(path);
        credentialPaths.delete(path);
        throw new Error("HOST_CLOSED");
      }
      grants.set(clientId, { token: clientToken, operations: [...operations], accountId });
      return { clientId, scopes: [...operations] };
    }),
    revokeClient: (clientId: string) => {
      if (closing) return Promise.reject(new Error("HOST_CLOSED"));
      if (!validClientId(clientId)) return Promise.reject(new Error("INVALID_CLIENT_GRANT"));
      // Invalidate request authority synchronously, before waiting for a write
      // already in flight on a client socket to finish.
      grants.delete(clientId);
      return serializeMutation(async () => {
        // A grant may have been waiting for its credential write when this
        // revoke was requested, so check again after that earlier mutation.
        grants.delete(clientId);
        await unlinkIfPresent(clientPath(clientId));
        credentialPaths.delete(clientPath(clientId));
      });
    },
    close: () => {
      if (closePromise) return closePromise;
      closing = true;
      closePromise = serializeMutation(async () => {
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        grants.clear();
        const cleanupResults = await Promise.allSettled([...credentialPaths].map(unlinkIfPresent));
        credentialPaths.clear();
        await unlinkIfPresent(socketPath);
        await unlinkIfPresent(ownerPath);
        const cleanupFailure = cleanupResults.find((result): result is PromiseRejectedResult => result.status === "rejected");
        if (cleanupFailure) throw cleanupFailure.reason;
      });
      return closePromise;
    } };
}
