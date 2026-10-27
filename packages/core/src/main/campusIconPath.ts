import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

type CampusPlatform = NodeJS.Platform;

export const resolveCampusIconPath = (options: {
  platform: CampusPlatform;
  isPackaged: boolean;
  appPath: string;
  resourcesPath: string;
  exists?: (path: string) => boolean;
}): string => {
  const extension = options.platform === "darwin" ? "png" : "ico";
  const filename = `icon.${extension}`;
  if (options.isPackaged) return join(options.resourcesPath, filename);

  const exists = options.exists ?? existsSync;
  let currentPath = options.appPath;
  while (true) {
    const candidate = join(currentPath, "build", filename);
    if (exists(candidate)) return candidate;
    const parentPath = dirname(currentPath);
    if (parentPath === currentPath) break;
    currentPath = parentPath;
  }
  throw new Error(`CampusOS ${options.platform} development icon is missing from the workspace.`);
};
