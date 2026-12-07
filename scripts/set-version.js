// Sets this library's version: node scripts/set-version.js 1.2.3
// Writes it in package.json and in src/version.ts (VERSION, sent in the
// User-Agent). Run by the release workflow with the tag's version.
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL(`${process.argv[3] ?? ".."}/`, import.meta.url);
const version = process.argv[2] ?? "";
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
  console.error(`The version must be X.Y.Z, such as 1.2.3: got "${version}"`);
  process.exit(1);
}

const packageFile = new URL("package.json", root);
const pkg = readFileSync(packageFile, "utf8");
const line = /^ {2}"version": "[^"]*",$/m;
if (!line.test(pkg)) {
  console.error("package.json has no version line");
  process.exit(1);
}

const versionFile = new URL("src/version.ts", root);
const source = readFileSync(versionFile, "utf8");
const constant = /^export const VERSION = "[^"]*";$/m;
if (!constant.test(source)) {
  console.error("src/version.ts has no VERSION line");
  process.exit(1);
}
// Both files are checked before either is written.
writeFileSync(packageFile, pkg.replace(line, `  "version": "${version}",`));
writeFileSync(versionFile, source.replace(constant, `export const VERSION = "${version}";`));
console.log(`Version ${version}`);
