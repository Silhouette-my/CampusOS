import { describe, expect, it, vi } from "vitest";
import { CookieJar } from "./zjuAuthCookies";
import type { ZjuAuthRequestHost } from "./zjuAuthHost";
import type { ZjuAuthHttpResponse } from "./zjuAuthContracts";
import { ZjuGraduateApi } from "./zjuGraduateApi";
import { ZjuUndergraduateApi } from "./zjuUndergraduateApi";
import { ZjuQualityApi } from "./zjuQualityApi";
import { ZjuLearningApi } from "./zjuLearningApi";
import { ZjuZhiyunApi } from "./zjuZhiyunApi";

const credentials = { username: "synthetic-account", password: "synthetic-password" };
type Fixture = { clear: () => void; seed: () => void; request: () => Promise<unknown> };
const families: { name: string; create: (host: ZjuAuthRequestHost) => Fixture }[] = [
  { name: "graduate", create: host => {
    const api = new ZjuGraduateApi(host);
    return { clear: () => api.clear(), seed: () => api.setSession(credentials.username, "synthetic-token"), request: () => api.request(credentials, { operation: "grades" }) };
  } },
  { name: "undergraduate", create: host => {
    const api = new ZjuUndergraduateApi(host);
    return { clear: () => api.clear(), seed: () => api.setSession(credentials.username, new CookieJar()), request: () => api.request(credentials, { operation: "grades" }) };
  } },
  { name: "quality", create: host => {
    const api = new ZjuQualityApi(host);
    return { clear: () => api.clear(), seed: () => api.setSession(credentials.username, new CookieJar()), request: () => api.request(credentials, { operation: "summary" }) };
  } },
  { name: "learning", create: host => {
    const api = new ZjuLearningApi(host, async () => { throw new Error("download must not run"); });
    return { clear: () => api.clear(), seed: () => api.setSession(credentials.username, new CookieJar()), request: () => api.requestService(credentials, { operation: "todos" }) };
  } },
  { name: "zhiyun", create: host => {
    const api = new ZjuZhiyunApi(host);
    return { clear: () => api.clear(), seed: () => api.setSession(credentials.username, { cookies: new CookieJar(), token: "synthetic-token" }), request: () => api.requestService(credentials, { operation: "my-courses-day", day: "2026-10-23" }) };
  } }
];
const baseHost = (): ZjuAuthRequestHost => ({
  timeoutMs: 1000, now: () => new Date("2026-10-23T00:00:00Z"),
  authenticateCas: vi.fn(async () => ({ username: credentials.username, cookies: new CookieJar() })),
  request: vi.fn(async () => ({ status: 200, headers: {}, body: "{}" }))
});

describe.each(families)("$name session invalidation", ({ create }) => {
  it("rejects an old pending CAS result before establishing another service session", async () => {
    const host = baseHost();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    host.authenticateCas = vi.fn(async () => {
      await gate;
      return { username: credentials.username, cookies: new CookieJar() };
    });
    const api = create(host);
    const request = api.request();
    api.clear();
    release();
    await expect(request).rejects.toThrow("账号连接已变更");
    expect(host.request).not.toHaveBeenCalled();
  });

  it("does not return an old cached-session response after clear", async () => {
    const host = baseHost();
    let release!: (response: ZjuAuthHttpResponse) => void;
    host.request = vi.fn(() => new Promise<ZjuAuthHttpResponse>(resolve => { release = resolve; }));
    const api = create(host);
    api.seed();
    const request = api.request();
    await vi.waitFor(() => expect(host.request).toHaveBeenCalledOnce());
    api.clear();
    release({ status: 200, headers: {}, body: "PRIVATE_OLD_RESPONSE" });
    await expect(request).rejects.toThrow("账号连接已变更");
    expect(host.authenticateCas).not.toHaveBeenCalled();
  });
});

it("cancels a delayed learning download body after its session is cleared", async () => {
  const host = baseHost();
  let release!: (response: Response) => void;
  const transport = vi.fn(() => new Promise<Response>(resolve => { release = resolve; }));
  const api = new ZjuLearningApi(host, transport);
  api.setSession(credentials.username, new CookieJar());
  const download = api.requestDownload(credentials, { uploadId: "1", referenceId: "2", signal: new AbortController().signal });
  await vi.waitFor(() => expect(transport).toHaveBeenCalledOnce());
  api.clear();
  const cancel = vi.fn();
  release(new Response(new ReadableStream({ cancel }), { status: 200 }));
  await expect(download).rejects.toThrow("账号连接已变更");
  expect(cancel).toHaveBeenCalledOnce();
  expect(host.authenticateCas).not.toHaveBeenCalled();
});

it("does not delete a new learning session while cancelling an expired old download", async () => {
  const host = baseHost();
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const cancellationStarted = new Promise<void>(resolve => { started = resolve; });
  const transport = vi.fn(async () => transport.mock.calls.length === 1
    ? new Response(null, { status: 401 })
    : new Response(new ReadableStream({ cancel: () => { started(); return gate; } }), { status: 401 }));
  const api = new ZjuLearningApi(host, transport);
  api.setSession(credentials.username, new CookieJar());
  const download = api.requestDownload(credentials, { uploadId: "1", referenceId: "2", signal: new AbortController().signal });
  await cancellationStarted;
  api.clear();
  api.setSession(credentials.username, new CookieJar());
  release();
  await expect(download).rejects.toThrow("账号连接已变更");
  await expect(api.requestService(credentials, { operation: "todos" })).resolves.toMatchObject({ status: 200 });
  expect(host.authenticateCas).not.toHaveBeenCalled();
});
