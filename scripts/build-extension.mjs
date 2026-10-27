#!/usr/bin/env node
import { mkdir, readFile, writeFile, chmod } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const extensionOutput = resolve(option("--out-dir") ?? join(root, "out/campusos-extension"));
const hostOutput = resolve(option("--host-dir") ?? join(root, "out/campusos-native-host"));
const extensionId = option("--extension-id");
const requestedSites = options("--site-origin");

if (extensionId && !/^[a-p]{32}$/.test(extensionId)) {
  throw new Error("--extension-id must be an exact 32-character Chromium extension ID");
}
const allowedOriginsBySource = { zdbk: [], pta: [] };
for (const entry of requestedSites) {
  const separator = entry.indexOf("=");
  const source = entry.slice(0, separator);
  const origin = entry.slice(separator + 1);
  if (separator < 1 || !(source in allowedOriginsBySource)) {
    throw new Error("--site-origin must use zdbk=https://host or pta=https://host");
  }
  if (parseOrigin(origin) !== origin) throw new Error(`Site value must be an exact HTTPS origin: ${origin}`);
  if (allowedOriginsBySource[source].includes(origin)) throw new Error(`Duplicate site origin: ${entry}`);
  allowedOriginsBySource[source].push(origin);
}

const coreRequire = createRequire(join(root, "packages/core/package.json"));
const electronVitePath = coreRequire.resolve("electron-vite");
const esbuildPath = coreRequire.resolve("esbuild", { paths: [dirname(electronVitePath)] });
const { build } = await import(pathToFileURL(esbuildPath).href);
await mkdir(extensionOutput, { recursive: true });
await mkdir(hostOutput, { recursive: true });

await build({
  entryPoints: [join(root, "packages/browser-extension/src/worker.ts")],
  outfile: join(extensionOutput, "service-worker.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["chrome120"],
  sourcemap: false
});
await build({
  entryPoints: [join(root, "packages/browser-extension/src/popup.ts")],
  outfile: join(extensionOutput, "popup.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["chrome120"],
  sourcemap: false
});
await build({
  entryPoints: [join(root, "scripts/native-messaging/host.mjs")],
  outfile: join(hostOutput, "campusos-native-host.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
  target: ["node22"],
  banner: { js: "#!/usr/bin/env node" },
  sourcemap: false
});
await chmod(join(hostOutput, "campusos-native-host.mjs"), 0o755);

const extensionManifest = JSON.parse(await readFile(join(root, "packages/browser-extension/manifest.template.json"), "utf8"));
extensionManifest.optional_host_permissions = requestedSites
  .map((item) => `${item.slice(item.indexOf("=") + 1)}/*`)
  .filter((value, index, all) => all.indexOf(value) === index);
await writeFile(join(extensionOutput, "manifest.json"), `${JSON.stringify(extensionManifest, null, 2)}\n`, { mode: 0o600 });
await writeFile(join(extensionOutput, "popup.html"), await readFile(join(root, "packages/browser-extension/popup.html")), { mode: 0o600 });
await writeFile(join(hostOutput, "host-config.json"), `${JSON.stringify({ schemaVersion: 1, allowedOriginsBySource }, null, 2)}\n`, { mode: 0o600 });

if (extensionId) {
  const nativeManifest = {
    name: "com.harrylinner.campusos",
    description: "CampusOS preview and explicit staging Native Messaging bridge",
    path: join(hostOutput, "campusos-native-host.mjs"),
    type: "stdio",
    allowed_origins: [`chrome-extension://${extensionId}/`]
  };
  await writeFile(join(hostOutput, "com.harrylinner.campusos.json"), `${JSON.stringify(nativeManifest, null, 2)}\n`, { mode: 0o600 });
}

process.stdout.write(`${JSON.stringify({
  extensionDirectory: extensionOutput,
  nativeHostDirectory: hostOutput,
  extensionIdConfigured: Boolean(extensionId),
  siteOriginsConfigured: requestedSites.length,
  installed: false,
  hostRegistered: false
})}\n`);

function option(name) {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
  return value;
}

function options(name) {
  const values = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === name) {
      if (!args[index + 1] || args[index + 1].startsWith("--")) throw new Error(`${name} requires a value`);
      values.push(args[index + 1]);
      index += 1;
    }
  }
  return values;
}

function parseOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`Invalid HTTPS site origin: ${value}`); }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.pathname !== "/" || url.search || url.hash) {
    throw new Error(`Invalid HTTPS site origin: ${value}`);
  }
  return url.origin;
}
