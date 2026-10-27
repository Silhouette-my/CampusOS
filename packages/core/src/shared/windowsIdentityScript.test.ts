import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const scriptPath = fileURLToPath(new URL("../../../../scripts/register-windows-identity.cjs", import.meta.url));

describe("Windows shortcut script", () => {
  it.each([false, true])("targets the correct application folder (packaged=%s)", async packaged => {
    const writeShortcutLink = vi.fn<(shortcut: string, mode: string, options: { args: string; target: string }) => boolean>(() => true);
    const root = path.join(path.dirname(scriptPath), "..");
    const app = { whenReady: async () => {}, getPath: () => "/synthetic/app-data", exit: vi.fn() };
    const shell = { writeShortcutLink, readShortcutLink: () => ({}) };
    const source = await readFile(scriptPath, "utf8");
    await runInNewContext(source, {
      __dirname: path.dirname(scriptPath),
      process: { platform: "win32", stderr: { write: vi.fn() }, stdout: { write: vi.fn() } },
      require: (name: string) => {
        if (name === "electron") return { app, shell };
        if (name === "node:path") return path;
        if (name === "node:fs") return {
          mkdirSync: vi.fn(),
          existsSync: (value: string) => value.endsWith("CampusOS.exe") ? packaged : !value.endsWith(".lnk")
        };
        throw new Error(`Unexpected module: ${name}`);
      }
    });
    expect(writeShortcutLink).toHaveBeenCalledOnce();
    const options = writeShortcutLink.mock.calls[0]![2];
    expect(options.args).toBe(packaged ? "" : `"${path.join(root, "packages", "core")}"`);
    expect(options.target).toBe(packaged ? path.join(root, "dist", "win-unpacked", "CampusOS.exe") : path.join(root, "packages", "core", "node_modules", "electron", "dist", "electron.exe"));
    expect(app.exit).toHaveBeenCalledWith(0);
  });
});
