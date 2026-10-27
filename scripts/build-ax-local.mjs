import { mkdtemp, mkdir, copyFile, chmod, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") throw new Error("AX_HELPER_REQUIRES_MACOS");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scratch = await mkdtemp(join(tmpdir(), "campusos-ax-build-"));
try {
  const env = { ...process.env, CLANG_MODULE_CACHE_PATH: join(scratch, "clang-cache"), SWIFT_MODULECACHE_PATH: join(scratch, "swift-cache") };
  const child = spawn("swift", ["build", "--disable-sandbox", "-c", "release", "--package-path", join(root, "packages/ax-helper"), "--scratch-path", scratch, "--product", "campusos-ax-helper"], { env, stdio: "inherit", shell: false });
  const code = await new Promise((accept, reject) => { child.once("error", reject); child.once("exit", value => accept(value)); });
  if (code !== 0) throw new Error("AX_HELPER_BUILD_FAILED");
  const arch = process.arch === "arm64" ? "arm64" : "x86_64";
  const destination = join(root, "dist/ax-helper/campusos-ax-helper");
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(join(scratch, `${arch}-apple-macosx/release/campusos-ax-helper`), destination);
  await chmod(destination, 0o755);
} finally { await rm(scratch, { recursive: true, force: true }); }
