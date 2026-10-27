import { chmod, lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const preferenceSchema = z.strictObject({ version: z.literal(1), enabled: z.boolean() });
const maximumBytes = 1024;

export const createHubHostPreferenceStore = (directory: string) => {
  const path = join(directory, "hub-local-host.json");
  const read = async (): Promise<boolean | null> => {
    let handle;
    try { handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    let contents: Buffer;
    try {
      const metadata = await handle.stat();
      if (!metadata.isFile() || metadata.uid !== process.getuid?.() || (metadata.mode & 0o077) !== 0 || metadata.size > maximumBytes) {
        throw new Error("UNSAFE_HUB_HOST_PREFERENCE");
      }
      const buffer = Buffer.alloc(maximumBytes + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, 0);
      if (bytesRead > maximumBytes) throw new Error("INVALID_HUB_HOST_PREFERENCE");
      contents = buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
    if (contents.byteLength > maximumBytes) throw new Error("INVALID_HUB_HOST_PREFERENCE");
    const parsed: unknown = JSON.parse(contents.toString("utf8"));
    return preferenceSchema.parse(parsed).enabled;
  };
  const write = async (enabled: boolean): Promise<void> => {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const dirStat = await lstat(directory);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink() || dirStat.uid !== process.getuid?.()) throw new Error("UNSAFE_HUB_HOST_SETTINGS_DIRECTORY");
    await chmod(directory, 0o700);
    const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify({ version: 1, enabled }));
      await handle.sync();
    } catch (error) {
      await handle.close();
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
    await handle.close();
    await rename(temporary, path);
    await chmod(path, 0o600);
  };
  return { read, write, path };
};
