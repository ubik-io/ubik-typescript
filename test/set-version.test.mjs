// scripts/set-version.js, run on a copy of package.json and src/version.ts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/set-version.js", import.meta.url));

function copy() {
  const dir = mkdtempSync(join(tmpdir(), "set-version-"));
  mkdirSync(join(dir, "src"));
  copyFileSync(new URL("../package.json", import.meta.url), join(dir, "package.json"));
  copyFileSync(new URL("../src/version.ts", import.meta.url), join(dir, "src/version.ts"));
  return dir;
}

function run(dir, version) {
  return spawnSync(process.execPath, [script, version, dir], { encoding: "utf8" });
}

test("sets the version in package.json and VERSION, and changes nothing else", () => {
  const dir = copy();
  const before = {
    pkg: readFileSync(join(dir, "package.json"), "utf8"),
    source: readFileSync(join(dir, "src/version.ts"), "utf8"),
  };
  const result = run(dir, "1.20.3");
  assert.equal(result.status, 0, result.stderr);
  const pkg = readFileSync(join(dir, "package.json"), "utf8");
  const source = readFileSync(join(dir, "src/version.ts"), "utf8");
  assert.equal(JSON.parse(pkg).version, "1.20.3");
  assert.deepEqual(
    { ...JSON.parse(pkg), version: undefined },
    { ...JSON.parse(before.pkg), version: undefined },
  );
  assert.match(source, /^export const VERSION = "1\.20\.3";$/m);
  assert.equal(
    source.replace(/"1\.20\.3"/, '"x"'),
    before.source.replace(/export const VERSION = "[^"]*"/, 'export const VERSION = "x"'),
  );
});

test("refuses anything but X.Y.Z, and writes nothing", () => {
  for (const version of ["", "v1.2.3", "1.2", "1.2.3-beta.1", "01.2.3", "1.2.3\n"]) {
    const dir = copy();
    const before = readFileSync(join(dir, "package.json"), "utf8");
    const result = run(dir, version);
    assert.equal(result.status, 1, `${JSON.stringify(version)}: ${result.stdout}`);
    assert.match(result.stderr, /must be X\.Y\.Z/);
    assert.equal(readFileSync(join(dir, "package.json"), "utf8"), before);
  }
});

test("a file without its version line is refused, and neither file is written", () => {
  for (const [file, message] of [
    ["package.json", /package\.json has no version line/],
    ["src/version.ts", /src\/version\.ts has no VERSION line/],
  ]) {
    const dir = copy();
    writeFileSync(
      join(dir, file),
      readFileSync(join(dir, file), "utf8").replace(/version|VERSION/g, "x"),
    );
    const before = ["package.json", "src/version.ts"].map((f) =>
      readFileSync(join(dir, f), "utf8"),
    );
    const result = run(dir, "1.2.3");
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.deepEqual(
      ["package.json", "src/version.ts"].map((f) => readFileSync(join(dir, f), "utf8")),
      before,
    );
  }
});
