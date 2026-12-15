// The request goldens of the contacts modules: test/requests/contacts/ holds
// one JSON file per request body shape the SDK can send
// (test/contact-request-shapes.mjs), as the SDK sends it: { method, path,
// body }. ringo-contact's handler test will feed these through its real
// entry path (requested 2026-12-15). This test fails when a body the SDK sends stops matching its
// golden, when a golden is missing, or when one no shape sends. After an
// intended change: UPDATE_GOLDENS=1 npm test, then
// npx --no-install biome format --write test/requests (the files are compared
// as JSON), review the diff, and tell ringo-contact.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { UBIK } from "@ubik-io/ubik";
import Ajv from "ajv";
import { parse } from "yaml";
import { ORG, shapes } from "./contact-request-shapes.mjs";
import { FakeAuthClient, FakeHttpClient, response } from "./helpers.mjs";

const DIR = new URL("requests/contacts/", import.meta.url);
const UPDATE = process.env.UPDATE_GOLDENS === "1";

const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
for (const file of ["contacts"]) {
  ajv.addSchema(
    parse(readFileSync(new URL(`openapi/${file}.yaml`, import.meta.url), "utf8")),
    file,
  );
}

/** The request the SDK sends for a shape, as a golden holds it. */
async function capture(call) {
  const httpClient = new FakeHttpClient(response(200, JSON.stringify({ data: [], total: 0 })));
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
  await call(ubik);
  assert.equal(httpClient.requests.length, 1);
  const [request] = httpClient.requests;
  const url = new URL(request.url);
  assert.equal(url.search, "", "a body route takes no query");
  return { method: request.method, path: url.pathname, body: JSON.parse(request.body) };
}

const text = (golden) => `${JSON.stringify(golden, null, 2)}\n`;

if (UPDATE) {
  rmSync(DIR, { recursive: true, force: true });
  mkdirSync(DIR, { recursive: true });
}

test("each shape has one golden name", () => {
  const names = shapes.map((s) => s.name);
  assert.equal(new Set(names).size, names.length);
});

for (const shape of shapes) {
  test(`${shape.name}: the SDK sends its golden, valid for ${shape.file} ${shape.schema}`, async () => {
    const golden = await capture(shape.call);
    const check = ajv.getSchema(`${shape.file}#/components/schemas/${shape.schema}`);
    assert.ok(check(golden.body), `${shape.schema}: ${ajv.errorsText(check.errors)}`);
    const file = new URL(`${shape.name}.json`, DIR);
    if (UPDATE) {
      writeFileSync(file, text(golden));
      return;
    }
    assert.deepEqual(golden, JSON.parse(readFileSync(file, "utf8")), `${shape.name}.json`);
  });
}

// Protects: ringo-contact refuses (400) a view added as a favorite, or whose
// favorite changes; only the view "favorite" has it true. A golden that asks
// for a second favorite view would be a shape the service refuses.
test("no shape asks for a second favorite view", async () => {
  for (const shape of shapes.filter((s) => /^contact-views-(add|update)-/.test(s.name))) {
    const { path, body } = await capture(shape.call);
    const favorite = body.update ? body.update.favorite?.value : body.favorite;
    if (favorite === undefined) continue;
    assert.equal(favorite, path.endsWith("/view/favorite"), shape.name);
  }
});

test("no golden without its shape", { skip: UPDATE }, () => {
  const files = readdirSync(DIR).sort();
  assert.deepEqual(files, shapes.map((s) => `${s.name}.json`).sort());
});
