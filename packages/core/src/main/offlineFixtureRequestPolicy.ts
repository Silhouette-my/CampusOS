import { fileURLToPath } from "node:url";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { isFixtureLoopbackHost } from "../../scripts/offline-network-guard.mjs";
import { CAMPUSMOD_RENDERER_SCHEME } from "./campusmodRendererProtocolPolicy";

export const isOfflineFixtureRequestAllowed = (requestUrl: string, rendererRoot: string): boolean => {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return false;
  }

  if (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "ws:" || url.protocol === "wss:") {
    return isFixtureLoopbackHost(url.hostname);
  }
  // The registered local protocol still validates the installed package, grants,
  // and asset path. Passing it through does not allow network or arbitrary file IO.
  if (url.protocol === `${CAMPUSMOD_RENDERER_SCHEME}:`) return true;
  if (url.protocol !== "file:") return false;

  try {
    const root = resolve(rendererRoot);
    const requestPath = resolve(fileURLToPath(url));
    const relativePath = relative(root, requestPath);
    return relativePath === "" || (
      relativePath !== ".." &&
      !relativePath.startsWith(`..${sep}`) &&
      !isAbsolute(relativePath)
    );
  } catch {
    return false;
  }
};
