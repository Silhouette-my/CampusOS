import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  handler: null as ((input: unknown) => Promise<unknown>) | null,
  showSaveDialog: vi.fn(async () => ({ canceled: true }))
}));
vi.mock("electron", () => ({ dialog: { showSaveDialog: state.showSaveDialog } }));
vi.mock("./trustedIpc", () => ({ registerTrustedIpcHandler: (_channel: string, handler: (input: unknown) => Promise<unknown>) => { state.handler = handler; } }));
import { registerExportHandlers } from "./exportIpc";

beforeEach(() => { vi.clearAllMocks(); registerExportHandlers(); });
describe("export content size boundaries", () => {
  it("allows a PNG above the Markdown limit within its own 20 MB limit", async () => {
    const content = `data:image/png;base64,${Buffer.alloc(8 * 1024 * 1024).toString("base64")}`;
    await expect(state.handler!({ kind: "png", suggestedName: "image.png", content })).resolves.toEqual({ canceled: true, path: null });
    expect(state.showSaveDialog).toHaveBeenCalledOnce();
  });
  it("rejects oversized PNG and Markdown inputs before showing a dialog", async () => {
    await expect(state.handler!({ kind: "png", suggestedName: "image.png", content: "A".repeat(Math.ceil(20 * 1024 * 1024 / 3) * 4 + 23) })).rejects.toThrow("导出参数无效");
    await expect(state.handler!({ kind: "markdown", suggestedName: "note.md", content: "A".repeat(10 * 1024 * 1024 + 1) })).rejects.toThrow("导出参数无效");
    expect(state.showSaveDialog).not.toHaveBeenCalled();
  });
});
