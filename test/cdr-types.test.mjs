// The CDR types as an app sees them: test/types/cdr.ts compiles against the
// built package, and its @ts-expect-error lines do fail.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { test } from "node:test";

test("an app using the CDR types compiles, and what must fail does", () => {
  const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
  const project = new URL("types/tsconfig.json", import.meta.url).pathname;
  try {
    execFileSync(process.execPath, [tsc, "-p", project], { encoding: "utf8" });
  } catch (error) {
    assert.fail(`tsc failed:\n${error.stdout}${error.stderr}`);
  }
});
