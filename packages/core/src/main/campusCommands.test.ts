import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  campusRequest: vi.fn(async () => { throw new Error("host transport must not be used by local fixture queries"); }),
  campusWatch: vi.fn(async function* () {}),
  CampusSdkError: class CampusSdkError extends Error { constructor(readonly code: string) { super(code); } }
}));
vi.mock("../../../../scripts/campus-sdk.ts", () => sdk);

import { runCampusCli } from "../../../../scripts/campus.ts";

const fixturePath = fileURLToPath(new URL("../../../../scripts/fixtures/campus-hub.json", import.meta.url));

afterEach(() => {
  vi.unstubAllEnvs();
  sdk.campusRequest.mockClear();
});

describe("Campus CLI help and offline fixture queries", () => {
  it("prints help without opening a host connection", async () => {
    const result = await runCampusCli(["help"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("CampusOS local tools");
    expect(sdk.campusRequest).not.toHaveBeenCalled();
  });

  it.each(["dingtalk", "wechat", "qq", "lark"])("explains manual recovery for unsupported %s AX capture without using the host", async app => {
    const result = await runCampusCli(["ax", "capture-visible", "--app", app]);
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      schemaVersion: 1,
      error: { code: "UNSUPPORTED_UI", fallback: "manual", message: expect.stringContaining("桌面 Inbox") }
    });
    expect(result.stderr).toContain("capture --stdin --preview");
    expect(result.stderr).toContain("单独获授 capture.preview");
    expect(sdk.campusRequest).not.toHaveBeenCalled();
  });

  it("runs a fixture-backed task query without desktop host access or ambient host flags", async () => {
    vi.stubEnv("CAMPUSOS_HOST_DIR", "");
    vi.stubEnv("CAMPUSOS_CLIENT_ID", "");
    const result = await runCampusCli(["tasks", "list", "--fixture", fixturePath, "--json"]);
    expect(result.exitCode).toBe(0);
    const envelope = JSON.parse(result.stdout) as { schemaVersion: number; data: { items: { assignment: { title: string } }[] }; warnings: string[] };
    expect(envelope.schemaVersion).toBe(1);
    expect(envelope.data.items).toEqual(expect.arrayContaining([expect.objectContaining({ assignment: expect.objectContaining({ title: "Lab report" }) })]));
    expect(envelope.warnings).toContain("合成 fixture；不是实时来源。");
    expect(sdk.campusRequest).not.toHaveBeenCalled();
  });

  it("rejects unknown query arguments and host credentials combined with a fixture", async () => {
    const unknown = await runCampusCli(["tasks", "list", "--fixture", fixturePath, "--ignore-scope"]);
    expect(unknown.exitCode).toBe(2);
    expect(JSON.parse(unknown.stdout)).toMatchObject({ error: { code: "INVALID_ARGUMENT" } });

    const mixed = await runCampusCli(["tasks", "list", "--fixture", fixturePath, "--host-dir", "/private/tmp/campus-host"]);
    expect(mixed.exitCode).toBe(2);
    expect(JSON.parse(mixed.stdout)).toMatchObject({ error: { code: "INVALID_ARGUMENT" } });
    expect(sdk.campusRequest).not.toHaveBeenCalled();
  });

  it("passes page arguments through the today alias without interpreting them as a subcommand", async () => {
    sdk.campusRequest.mockResolvedValueOnce({ data: {}, page: { nextCursor: null } } as never);
    const result = await runCampusCli(["today", "--page-size", "2", "--cursor", "opaque", "--host-dir", "/tmp/synthetic-host"]);
    expect(result.exitCode).toBe(0);
    expect(sdk.campusRequest).toHaveBeenCalledWith("today", { pageSize: 2, cursor: "opaque" }, expect.objectContaining({ directory: "/tmp/synthetic-host" }));
  });
});
