#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const rootDirectory = resolve(scriptDirectory, "..");
const requireFromCore = createRequire(join(rootDirectory, "packages/core/package.json"));
const electronVite = requireFromCore.resolve("electron-vite");
const esbuildModule = requireFromCore.resolve("esbuild", { paths: [dirname(electronVite)] });
const { build } = await import(pathToFileURL(esbuildModule).href);
const tempDirectory = await mkdtemp(join(tmpdir(), "campusos-site-fixture-"));
try {
  const bundledEntry = join(tempDirectory, "campus-site-fixture.mjs");
  await build({
    entryPoints: [join(scriptDirectory, "campus-site-fixture.ts")],
    outfile: bundledEntry,
    bundle: true,
    format: "esm",
    platform: "node",
    target: ["node22"],
    define: {
      __CAMPUS_SITE_FIXTURE_DEFAULT__: JSON.stringify(join(scriptDirectory, "fixtures/campus-site-snapshots.json")),
      __CAMPUS_SITE_FIXTURE_RUNNER__: "true"
    },
    sourcemap: false
  });
  const result = spawnSync(process.execPath, [bundledEntry, ...process.argv.slice(2)], { stdio: "inherit" });
  if (result.error) {
    process.stderr.write(`${result.error.message}\n`);
    process.exitCode = 1;
  } else process.exitCode = result.status ?? 1;
} finally {
  await rm(tempDirectory, { recursive: true, force: true });
}
