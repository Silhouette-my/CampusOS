import { realpathSync } from "node:fs";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveOfflineFixtureUserDataPath } from "./fixtureUserDataPath";

const temporaryDirectories: string[] = [];
const createFixtureRoot = async (): Promise<string> => {
  const path = await mkdtemp(join(tmpdir(), "campusos-fixture-path-"));
  temporaryDirectories.push(path);
  return path;
};

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("offline fixture user data path", () => {
  it("requires an explicit, existing CampusOS directory below the temporary root", async () => {
    const root = await createFixtureRoot();
    const userData = join(root, "campusos-offline-fixture-test");
    const otherUserData = join(root, "campusos-other-fixture-test");
    await mkdir(userData);
    await mkdir(otherUserData);

    expect(resolveOfflineFixtureUserDataPath(userData, userData, root)).toBe(realpathSync(userData));
    expect(() => resolveOfflineFixtureUserDataPath(undefined, undefined, root)).toThrow("explicit");
    expect(() => resolveOfflineFixtureUserDataPath("relative/path", undefined, root)).toThrow("absolute");
    expect(() => resolveOfflineFixtureUserDataPath(userData, otherUserData, root)).toThrow("match");
    expect(() => resolveOfflineFixtureUserDataPath(root, root, root)).toThrow("below");
  });

  it("rejects a directory outside the temporary fixture root", async () => {
    const root = await createFixtureRoot();
    const elsewhere = join(tmpdir(), `not-campusos-${Date.now()}`);
    await mkdir(elsewhere);
    temporaryDirectories.push(elsewhere);
    expect(() => resolveOfflineFixtureUserDataPath(elsewhere, elsewhere, root)).toThrow("isolated");
  });
});
