import { ESLint } from "eslint";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const target = process.argv[2] ?? "packages/core";

const eslint = new ESLint({
  cwd: rootDir
});

const results = await eslint.lintFiles([`${target}/**/*.{ts,tsx}`]);
const formatter = await eslint.loadFormatter("stylish");
const output = formatter.format(results);

if (output) {
  process.stdout.write(output);
}

const hasErrors = results.some(
  (result) => result.errorCount > 0 || result.fatalErrorCount > 0
);

if (hasErrors) {
  process.exitCode = 1;
}
