import { describe, expect, it } from "vitest";
import { resolveCampusIconPath } from "./campusIconPath";

describe("platform icon path resolution", () => {
  it("selects the PNG workspace icon for macOS development", () => {
    const candidates: string[] = [];
    const result = resolveCampusIconPath({
      platform: "darwin",
      isPackaged: false,
      appPath: "/repo/packages/core/out/main",
      resourcesPath: "/resources",
      exists: (path) => {
        candidates.push(path);
        return path === "/repo/build/icon.png";
      }
    });

    expect(result).toBe("/repo/build/icon.png");
    expect(candidates).toContain("/repo/packages/core/out/main/build/icon.png");
    expect(candidates).toContain("/repo/build/icon.png");
    expect(candidates).not.toContain("/repo/build/icon.ico");
  });

  it("keeps the Windows development and packaged resource paths", () => {
    expect(resolveCampusIconPath({
      platform: "win32",
      isPackaged: false,
      appPath: "/repo/packages/core/out/main",
      resourcesPath: "/resources",
      exists: (path) => path === "/repo/build/icon.ico"
    })).toBe("/repo/build/icon.ico");
    expect(resolveCampusIconPath({
      platform: "win32",
      isPackaged: true,
      appPath: "/repo",
      resourcesPath: "/resources",
      exists: () => false
    })).toBe("/resources/icon.ico");
  });

  it("uses the packaged PNG resource path on macOS", () => {
    expect(resolveCampusIconPath({
      platform: "darwin",
      isPackaged: true,
      appPath: "/repo",
      resourcesPath: "/resources",
      exists: () => false
    })).toBe("/resources/icon.png");
  });
});
