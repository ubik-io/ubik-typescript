// The built package loads the same way from import and from require, and
// says the version package.json gives.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const require = createRequire(import.meta.url);

test("import loads the ES module build", async () => {
  const ubik = await import("@ubik-io/ubik");
  assert.equal(ubik.VERSION, pkg.version);
});

test("require loads the CommonJS build", () => {
  const ubik = require("@ubik-io/ubik");
  assert.equal(ubik.VERSION, pkg.version);
});

test("the package has no runtime dependency", () => {
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.peerDependencies, undefined);
  assert.equal(pkg.optionalDependencies, undefined);
});

test("the build imports no Node module, so it loads in browsers and bundlers", () => {
  const files = readdirSync(new URL("../dist", import.meta.url), { recursive: true }).filter(
    (name) => name.endsWith(".js"),
  );
  assert.ok(files.length >= 10, `found ${files.length} built files`);
  for (const name of files) {
    const code = readFileSync(new URL(`../dist/${name}`, import.meta.url), "utf8");
    assert.doesNotMatch(
      code,
      /from\s+["']node:|require\(["']node:|from\s+["'](fs|path|crypto|http)["']/,
      name,
    );
  }
});
