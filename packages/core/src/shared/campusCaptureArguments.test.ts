import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ readFile: vi.fn(), request: vi.fn() }));
vi.mock("node:fs/promises", () => ({
  stat: vi.fn(async () => ({ size: 4 })),
  readFile: state.readFile,
  writeFile: vi.fn()
}));
vi.mock("../../../../scripts/campus-sdk.ts", () => ({
  campusRequest: state.request,
  campusQuery: vi.fn(),
  CampusSdkError: class extends Error { code = "SYNTHETIC_ERROR"; }
}));
import { runExtendedCampusCli } from "../../../../scripts/campus-commands.ts";

beforeEach(() => {
  state.readFile.mockReset().mockResolvedValue(Buffer.from("text"));
  state.request.mockReset().mockResolvedValue({ preview: true });
});

describe("capture option values", () => {
  it.each([
    ["--file", "--confirm"],
    ["--file", "source.txt", "--title", "--preview"]
  ])("rejects a missing option value before reading or sending data: %j", async (...args) => {
    const result = await runExtendedCampusCli(["capture", ...args], vi.fn());
    expect(result?.exitCode).toBe(2);
    expect(state.readFile).not.toHaveBeenCalled();
    expect(state.request).not.toHaveBeenCalled();
  });

  it("still reads an explicitly supplied path and title", async () => {
    const result = await runExtendedCampusCli(["capture", "--file", "source.txt", "--title", "Course", "--preview"], vi.fn());
    expect(result?.exitCode).toBe(0);
    expect(state.readFile).toHaveBeenCalledWith("source.txt");
    expect(state.request).toHaveBeenCalledWith("capture.preview", { source: "manual", title: "Course", text: "text" }, expect.any(Object));
  });
});
