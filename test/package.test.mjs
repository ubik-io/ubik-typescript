// The built package loads the same way from import and from require, and
// says the version package.json gives.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const require = createRequire(import.meta.url);

test("import loads the ES module build", async () => {
  const ubik = await import("ubik");
  assert.equal(ubik.VERSION, pkg.version);
});

test("require loads the CommonJS build", () => {
  const ubik = require("ubik");
  assert.equal(ubik.VERSION, pkg.version);
});

test("the package has no runtime dependency", () => {
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.peerDependencies, undefined);
  assert.equal(pkg.optionalDependencies, undefined);
});
