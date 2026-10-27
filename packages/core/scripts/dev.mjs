import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const cli = join(dirname(require.resolve("electron-vite")), "cli.mjs");
// Account changes must restart Electron and its Vite server together. electron-vite
// exits when its Electron child exits, so app.relaunch alone loses the renderer URL.
let stopping = false;
let child;
let launchArgs = process.argv.slice(2);
const offlineFixture = launchArgs.includes("--offline-fixture");
launchArgs = launchArgs.filter((argument) => argument !== "--offline-fixture");
const fixtureUserData = offlineFixture
  ? await mkdtemp(join(tmpdir(), "campusos-dev-"))
  : null;
const childEnv = { ...process.env };
if (offlineFixture) {
  // Do not inherit arbitrary Node preload hooks into the isolated fixture run.
  childEnv.NODE_OPTIONS = `--import=${pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "offline-network-guard.mjs")).href}`;
  childEnv.CAMPUSOS_E2E_FIXTURE = "1";
  childEnv.CAMPUSOS_FIXTURE_OFFLINE = "1";
  childEnv.CAMPUSOS_FIXTURE_USER_DATA = fixtureUserData;
  launchArgs = ["--", ...launchArgs, `--user-data-dir=${fixtureUserData}`];
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { stopping = true; child?.kill(); });
try {
  while (!stopping) {
    const code = await new Promise((resolve, reject) => {
      child = spawn(process.execPath, [cli, "dev", ...launchArgs], {
        stdio: "inherit",
        windowsHide: true,
        env: childEnv
      });
      child.once("error", reject);
      child.once("exit", code => resolve(code ?? 1));
    });
    if (code !== 75) { process.exitCode = code; break; }
    launchArgs = launchArgs.filter(argument => argument !== "--hidden");
  }
} finally {
  if (fixtureUserData) await rm(fixtureUserData, { recursive: true, force: true });
}
