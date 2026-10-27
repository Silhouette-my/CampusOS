import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import test from "node:test";

// The diagnostic does not consume CRC values; these minimal chunks exercise its
// supported decoder formats without depending on an image library or a GUI.
const chunk = (type, data) => {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length);
  header.write(type, 4);
  return Buffer.concat([header, data, Buffer.alloc(4)]);
};
const image = ({ interlace = 0, filter = 0, pixels = [128] } = {}) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[12] = interlace;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from([filter, ...pixels]))),
    chunk("IEND", Buffer.alloc(0))
  ]);
};

test("grayscale PNG diagnostics repeat the sample in all RGB channels", async () => {
  const directory = await mkdtemp(join(tmpdir(), "campusos-png-audit-"));
  try {
    const path = join(directory, "gray.png");
    await writeFile(path, image());
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./png-audit.mjs", import.meta.url)), path], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /samples: top=rgb\(128,128,128\) mid=rgb\(128,128,128\) leftNav=rgb\(128,128,128\)/);
    assert.doesNotMatch(result.stdout, /undefined|NaN/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

for (const [name, options, message] of [
  ["interlacing", { interlace: 1 }, /unsupported PNG compression, filter method or interlacing/],
  ["unknown filter", { filter: 5 }, /unsupported PNG row filter: 5/],
  ["truncated scanline", { pixels: [] }, /invalid PNG scanline length/]
]) {
  test(`rejects ${name} instead of reporting misleading colors`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "campusos-png-audit-"));
    try {
      const path = join(directory, "invalid.png");
      await writeFile(path, image(options));
      const result = spawnSync(process.execPath, [fileURLToPath(new URL("./png-audit.mjs", import.meta.url)), path], { encoding: "utf8" });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, message);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}
