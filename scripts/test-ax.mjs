import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";

const scratch = await mkdtemp(join(tmpdir(), "campusos-ax-tests-"));
try {
  const env = {
    ...process.env,
    CLANG_MODULE_CACHE_PATH: join(scratch, "clang-module-cache"),
    SWIFT_MODULECACHE_PATH: join(scratch, "swift-module-cache"),
  };
  const child = spawn("swift", ["test", "--disable-sandbox", "--package-path", "packages/ax-helper", "--scratch-path", scratch], {
    stdio: "inherit",
    shell: false,
    env,
  });
  process.exitCode = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", code => resolve(code ?? 1)); });
  if (process.exitCode === 0) {
    const build = spawn("swift", ["build", "--disable-sandbox", "--package-path", "packages/ax-helper", "--scratch-path", scratch, "--product", "campusos-ax-helper"], { stdio: "inherit", shell: false, env });
    process.exitCode = await new Promise((resolve, reject) => { build.once("error", reject); build.once("exit", code => resolve(code ?? 1)); });
  }
  if (process.exitCode === 0) {
    const architecture = process.arch === "arm64" ? "arm64" : "x86_64";
    const helper = join(scratch, `${architecture}-apple-macosx`, "debug", "campusos-ax-helper");
    const request = spawn(helper, [], { stdio: ["pipe", "pipe", "inherit"], shell: false, env });
    const lines = [];
    request.stdout.setEncoding("utf8");
    request.stdout.on("data", chunk => lines.push(chunk));
    request.stdin.end([
      JSON.stringify({ protocolVersion: 1, command: "status" }),
      JSON.stringify({ protocolVersion: 1, command: "capture-visible", app: "dingtalk", scope: { conversationTitle: "synthetic-title", maximumMessages: 30 } }),
    ].join("\n") + "\n");
    const code = await new Promise((resolve, reject) => { request.once("error", reject); request.once("exit", exitCode => resolve(exitCode ?? 1)); });
    assert.equal(code, 0, "AX helper smoke process must exit successfully");
    const responses = lines.join("").trim().split("\n").map(line => JSON.parse(line));
    assert.equal(responses.length, 2);
    assert.equal(responses[0].permission, "not_requested");
    assert.equal(responses[1].code, "PROFILE_UNVERIFIED");
    assert.equal(responses[1].conversationTitle, "synthetic-title");
    assert.equal(responses[1].coverage, "unavailable");
  }
} finally { await rm(scratch, { recursive: true, force: true }); }
