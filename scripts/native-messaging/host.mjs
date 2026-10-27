import { campusRequest, CampusSdkError } from "../campus-sdk.ts";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBridgeHandler } from "./bridge.mjs";
import { createFrameReader, encodeFrame } from "./framing.mjs";

const hostDirectory = process.env.CAMPUSOS_HOST_DIR ?? "";
const hostRoot = dirname(fileURLToPath(import.meta.url));
let allowedOriginsBySource = {};
try {
  const configuration = JSON.parse(await readFile(join(hostRoot, "host-config.json"), "utf8"));
  if (configuration.schemaVersion === 1 && typeof configuration.allowedOriginsBySource === "object") {
    allowedOriginsBySource = configuration.allowedOriginsBySource;
  }
} catch {
  // Missing or invalid host configuration leaves every source unauthorized.
}

const handle = createBridgeHandler({
  isOriginAuthorized: async (source, origin) => {
    const allowed = allowedOriginsBySource[source];
    return Array.isArray(allowed) && allowed.includes(origin);
  },
  async acceptCapture(capture) {
    return campusRequest("capture.preview", bridgeArgs(capture), { directory: hostDirectory, clientId: "browser-extension", timeoutMs: 5000 });
  },
  async acceptStage(capture) {
    return campusRequest("capture.stage", bridgeArgs(capture), { directory: hostDirectory, clientId: "browser-extension", timeoutMs: 5000 });
  }
});

function bridgeArgs(capture) {
  return {
      source: capture.source,
      page: { origin: capture.page.origin, path: capture.page.pathname },
      observedAt: capture.observedAt,
      selection: capture.records[0].text,
      ...(capture.siteSnapshot === undefined ? {} : { siteSnapshot: capture.siteSnapshot })
  };
}

try {
  const readFrame = createFrameReader(process.stdin);
  const incoming = await readFrame();
  const response = await handle(incoming);
  process.stdout.write(encodeFrame(response));
} catch (error) {
  const code = error instanceof CampusSdkError ? error.code : error instanceof Error ? error.message : "INTERNAL_ERROR";
  const response = { schemaVersion: 1, ok: false, code: /^[A-Z_]+$/.test(code) ? code : "INVALID_MESSAGE" };
  try { process.stdout.write(encodeFrame(response)); } catch { process.exitCode = 1; }
}
