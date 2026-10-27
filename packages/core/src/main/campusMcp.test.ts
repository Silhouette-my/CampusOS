import { PassThrough, Readable, Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { handleCampusMcp, readCampusMcpLines, runCampusMcp } from "../../../../scripts/campus-mcp.ts";
import * as sdk from "../../../../scripts/campus-sdk.ts";
const call = (args: unknown) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "campus_today", arguments: args } });
describe("bounded read-only MCP", () => {
  it("rejects null/array arguments, inherited tool names and extra parameters", async () => {
    expect(await handleCampusMcp(call(null), "")).toHaveProperty("error.code", -32602);
    expect(await handleCampusMcp(call([]), "")).toHaveProperty("error.code", -32602);
    expect(await handleCampusMcp({ ...call({}), params: { name: "constructor" } }, "")).toHaveProperty("error.code", -32602);
    expect(await handleCampusMcp({ ...call({}), params: { name: "campus_today", shell: "x" } }, "")).toHaveProperty("error.code", -32602);
  });
  it("reports unavailable and cancelled queries as errors, never empty data", async () => {
    const unavailable = await handleCampusMcp(call({}), "");
    expect(JSON.stringify(unavailable)).toContain("HOST_UNAVAILABLE");
    const controller = new AbortController(); controller.abort();
    const cancelled = await handleCampusMcp(call({}), "/tmp/not-a-host", controller.signal);
    expect(JSON.stringify(cancelled)).toContain("CANCELLED");
  });
  it("discards giant unterminated input before newline and recovers the next line", async () => {
    const output: (string | null)[] = [];
    const input = Readable.from([Buffer.alloc(2_000_000, 65), Buffer.from("\n{\"ok\":true}\n")]);
    for await (const line of readCampusMcpLines(input)) output.push(line);
    expect(output).toEqual([null, '{"ok":true}']);
  });
  it("limits concurrent requests to eight and preserves structured stdout", async () => {
    const input = new PassThrough(); let output = "";
    const releases: ((value: unknown) => void)[] = [];
    const request = vi.spyOn(sdk, "campusRequest").mockImplementation(() => new Promise((resolve) => releases.push(resolve)));
    const writer = new Writable({ write(chunk, _encoding, callback) { output += chunk.toString(); callback(); } });
    const running = runCampusMcp("", "local-cli", { input, output: writer });
    input.write(Array.from({ length: 30 }, (_, id) => JSON.stringify({ ...call({}), id })).join("\n") + "\n");
    await new Promise((resolve) => setImmediate(resolve));
    expect(request).toHaveBeenCalledTimes(8);
    expect(output.trim().split("\n")).toHaveLength(22);
    expect(output).toContain("BUSY");
    for (const release of releases) release({ coverage: "unknown", observedAt: null });
    input.end();
    await running;
    const responses = output.trim().split("\n").map((line) => JSON.parse(line) as { error?: { message?: string } });
    expect(responses).toHaveLength(30);
    expect(responses.every((response) => response && typeof response === "object")).toBe(true);
    request.mockRestore();
  });
});
