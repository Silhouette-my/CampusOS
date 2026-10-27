import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({
  beforeStat: null as (() => Promise<void>) | null,
  beforeDownloadStat: null as (() => Promise<void>) | null,
  beforeRemovePartial: null as (() => Promise<void>) | null
}));
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, lstat: async (...args: Parameters<typeof actual.lstat>) => {
    const hook = hooks.beforeStat;
    hooks.beforeStat = null;
    if (hook) await hook();
    return actual.lstat(...args);
  }, stat: async (...args: Parameters<typeof actual.stat>) => {
    const hook = hooks.beforeDownloadStat;
    hooks.beforeDownloadStat = null;
    if (hook) await hook();
    return actual.stat(...args);
  }, rm: async (...args: Parameters<typeof actual.rm>) => {
    if (String(args[0]).endsWith(".part")) {
      const hook = hooks.beforeRemovePartial;
      hooks.beforeRemovePartial = null;
      if (hook) await hook();
    }
    return actual.rm(...args);
  } };
});
import { DownloadEngine } from "./downloadEngine";

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "campus-download-lifecycle-")); });
afterEach(async () => { hooks.beforeStat = null; hooks.beforeDownloadStat = null; hooks.beforeRemovePartial = null; await rm(root, { recursive: true, force: true }); });
const task = (url = "one", title = "lecture.pdf") => ({
  url: `https://synthetic.example/${url}`, title, courseName: "Course", sourceId: "learning-platform" as const, semester: "2026"
});
const options = () => ({ downloadRoot: root, persistencePath: join(root, "queue.json"), maxConcurrent: 2 });
const deferred = () => {
  let resolve!: () => void;
  return { promise: new Promise<void>(done => { resolve = done; }), resolve: () => resolve() };
};

describe("download file ownership lifecycle", () => {
  it("does not request a response after pause during restarted partial cleanup", async () => {
    const entered = deferred(); const release = deferred();
    const resolveResponse = vi.fn(async () => new Response("one"));
    const engine = new DownloadEngine({ ...options(), resolveResponse });
    const item = await engine.enqueue(task());
    await engine.waitForIdle();
    await rm(item.targetPath);
    hooks.beforeRemovePartial = async () => { entered.resolve(); await release.promise; };
    await engine.enqueue(task());
    await entered.promise;
    const paused = await engine.pause(item.id);
    release.resolve();
    await engine.waitForIdle();
    expect(paused).toBe(true);
    expect(resolveResponse).toHaveBeenCalledTimes(1);
    expect(item.status).toBe("paused");
  });

  it("does not request a response after pause during initial directory preparation", async () => {
    const entered = deferred(); const release = deferred();
    const resolveResponse = vi.fn(async () => new Response("one"));
    const engine = new DownloadEngine({ ...options(), resolveResponse });
    hooks.beforeDownloadStat = async () => { entered.resolve(); await release.promise; };
    const item = await engine.enqueue(task());
    await entered.promise;
    await engine.pause(item.id);
    release.resolve();
    await engine.waitForIdle();
    expect(resolveResponse).not.toHaveBeenCalled();
  });
  it("drains an already-started path reservation before clearAll takes its snapshot", async () => {
    const entered = deferred(); const release = deferred();
    hooks.beforeStat = async () => { entered.resolve(); await release.promise; };
    const engine = new DownloadEngine({ ...options(), resolveResponse: async () => new Response("new") });
    const enqueue = engine.enqueue(task());
    await entered.promise;
    let cleared = false;
    const clearing = engine.clearAll().then(count => { cleared = true; return count; });
    await new Promise(resolve => setImmediate(resolve));
    const clearedBeforeReservation = cleared;
    release.resolve();
    await enqueue;
    await clearing;
    await engine.waitForIdle();
    expect(clearedBeforeReservation).toBe(false);
    expect(engine.allTasks).toEqual([]);
    expect(engine.activeCount).toBe(0);
  });

  it("reenqueues a paused item only after its previous run exits without blocking another item", async () => {
    const entered = deferred(); const release = deferred();
    let attempts = 0;
    const engine = new DownloadEngine({ ...options(), resolveResponse: async ({ item }) => {
      if (item.url.endsWith("one") && ++attempts === 1) { entered.resolve(); await release.promise; }
      return new Response(item.url.endsWith("one") ? "one" : "two");
    } });
    const first = await engine.enqueue(task());
    await entered.promise;
    await engine.pause(first.id);
    await engine.enqueue(task());
    const second = await engine.enqueue(task("two", "independent.pdf"));
    await vi.waitFor(() => expect(second.status).toBe("ready"));
    const attemptsBeforeCleanup = attempts;
    release.resolve();
    await engine.waitForIdle();
    expect(attemptsBeforeCleanup).toBe(1);
    expect(attempts).toBe(2);
    expect(await readFile(first.targetPath, "utf8")).toBe("one");
    expect(await readFile(second.targetPath, "utf8")).toBe("two");
  });

  it("keeps a cancelled item's path reserved until its own run exits, while independent work continues", async () => {
    const entered = deferred(); const release = deferred();
    const engine = new DownloadEngine({ ...options(), resolveResponse: async ({ item }) => {
      if (item.url.endsWith("one")) { entered.resolve(); await release.promise; }
      return new Response("two");
    } });
    const first = await engine.enqueue(task());
    await entered.promise;
    let cancelled = false;
    const cancellation = engine.cancel(first.id).then(() => { cancelled = true; });
    const second = await engine.enqueue(task("two"));
    await vi.waitFor(() => expect(second.status).toBe("ready"));
    const cancelledBeforeCleanup = cancelled;
    release.resolve();
    await cancellation;
    await engine.waitForIdle();
    expect(cancelledBeforeCleanup).toBe(false);
    expect(second.targetPath).not.toBe(first.targetPath);
    expect(await readFile(second.targetPath, "utf8")).toBe("two");
  });

  it("cancels and releases the response when exclusive partial creation fails", async () => {
    let cancelled = false;
    const engine = new DownloadEngine({ ...options(), resolveResponse: async ({ item }) => {
      await mkdir(dirname(item.temporaryPath), { recursive: true });
      await writeFile(item.temporaryPath, "foreign");
      return new Response(new ReadableStream({ cancel() { cancelled = true; } }));
    } });
    const item = await engine.enqueue(task());
    await engine.waitForIdle();
    expect(item.status).toBe("failed");
    expect(cancelled).toBe(true);
    expect(await readFile(item.temporaryPath, "utf8")).toBe("foreign");
  });

  it("pauses the latest run when a completed item is downloaded again after its file disappears", async () => {
    const entered = deferred(); const release = deferred();
    let attempts = 0;
    const engine = new DownloadEngine({ ...options(), resolveResponse: async () => {
      if (++attempts === 2) { entered.resolve(); await release.promise; }
      return new Response("one");
    } });
    const item = await engine.enqueue(task());
    await engine.waitForIdle();
    await rm(item.targetPath);
    await engine.enqueue(task());
    await entered.promise;
    const paused = await engine.pause(item.id);
    release.resolve();
    await engine.waitForIdle();
    expect(paused).toBe(true);
    expect(item.status).toBe("paused");
    await engine.resume(item.id);
    await engine.waitForIdle();
    expect(await readFile(item.targetPath, "utf8")).toBe("one");
  });
});
