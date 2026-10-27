import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubHostPreferenceStore } from "./hubHostPreferenceStore";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
const fixture = async () => {
  const directory = await mkdtemp(join(tmpdir(), "campusos-hub-pref-"));
  directories.push(directory);
  return directory;
};

describe("Hub host preference store", () => {
  it("defaults to unset and stores a strict owner-only preference under settings", async () => {
    const directory = join(await fixture(), "settings");
    const store = createHubHostPreferenceStore(directory);
    expect(await store.read()).toBeNull();
    await store.write(true);
    expect(await store.read()).toBe(true);
    expect((await lstat(directory)).mode & 0o777).toBe(0o700);
    expect((await lstat(store.path)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(store.path, "utf8"))).toEqual({ version: 1, enabled: true });
    await store.write(false);
    expect(await store.read()).toBe(false);
  });

  it("rejects unsafe or malformed persisted values", async () => {
    const root = await fixture();
    const settings = join(root, "settings");
    await mkdir(settings, { mode: 0o700 });
    const store = createHubHostPreferenceStore(settings);
    await writeFile(store.path, JSON.stringify({ version: 1, enabled: true, extra: "ignored?" }), { mode: 0o600 });
    await expect(store.read()).rejects.toThrow();
    await writeFile(store.path, JSON.stringify({ version: 1, enabled: true }), { mode: 0o600 });
    await chmod(store.path, 0o644);
    await expect(store.read()).rejects.toThrow("UNSAFE_HUB_HOST_PREFERENCE");
  });

  it("does not follow a preference symlink", async () => {
    const root = await fixture();
    const settings = join(root, "settings");
    await mkdir(settings, { mode: 0o700 });
    const secret = join(root, "outside.json");
    await writeFile(secret, JSON.stringify({ version: 1, enabled: true }), { mode: 0o600 });
    const store = createHubHostPreferenceStore(settings);
    await symlink(secret, store.path);
    await expect(store.read()).rejects.toThrow();
  });
});
