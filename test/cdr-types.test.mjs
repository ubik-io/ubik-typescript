// The API types as an app sees them: test/types/*.ts (CDRs, extensions, virtual receptionists, music on hold, phone numbers, phones, phone system users, organization, users, faxes, billing, files and audio files, contacts, voicemail, call conversations, personal CDRs)
// compile against the built package, and their @ts-expect-error lines do fail.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { test } from "node:test";

test("an app using the CDR, extension, virtual receptionist, music on hold, phone number, phone, phone system user, org, user, fax, billing, file, audio file, contact, voicemail, call conversation and personal CDR types compiles, and what must fail does", () => {
  const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
  const project = new URL("types/tsconfig.json", import.meta.url).pathname;
  try {
    execFileSync(process.execPath, [tsc, "-p", project], { encoding: "utf8" });
  } catch (error) {
    assert.fail(`tsc failed:\n${error.stdout}${error.stderr}`);
  }
});
