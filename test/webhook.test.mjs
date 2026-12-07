// WebhookVerifier: the published test vector, every refusal, the secret,
// cdrAddEvent; and the event shape against test/openapi/webhooks.yaml.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, mock, test } from "node:test";
import { cdrAddEvent, UBIKError, WebhookVerificationError, WebhookVerifier } from "@ubik-io/ubik";
import Ajv from "ajv";
import { parse } from "yaml";

const openapi = parse(readFileSync(new URL("openapi/webhooks.yaml", import.meta.url), "utf8"));
const vector = openapi["x-webhooks"]["cdr-add"].post["x-signature-test-vector"];
const SENT_AT = Number(vector["webhook-timestamp"]);

function headersOf(overrides = {}) {
  return {
    "webhook-id": vector["webhook-id"],
    "webhook-timestamp": vector["webhook-timestamp"],
    "webhook-signature": vector["webhook-signature"],
    ...overrides,
  };
}

/** A v1 signature made with node:crypto, independently of the library. */
function sign(secret, id, timestamp, body) {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

beforeEach(() => mock.timers.enable({ apis: ["Date"], now: SENT_AT * 1000 }));
afterEach(() => mock.timers.reset());

const verifier = () => WebhookVerifier.fromSecret(vector.secret);

async function refused(promise, message) {
  const error = await promise.then(
    () => assert.fail("verify should have refused"),
    (e) => e,
  );
  assert.ok(error instanceof WebhookVerificationError, String(error));
  assert.ok(error instanceof UBIKError);
  assert.equal(error.statusCode, 0);
  assert.equal(error.requestId, "");
  assert.match(error.message, message);
}

test("the file's test vector verifies, and the event comes back as sent", async () => {
  const event = await verifier().verify(vector.body, headersOf());
  assert.deepEqual(event, JSON.parse(vector.body));
});

test("the body as bytes (Express raw body, a Buffer) verifies too", async () => {
  await verifier().verify(Buffer.from(vector.body), headersOf());
  await verifier().verify(new TextEncoder().encode(vector.body), headersOf());
});

test("headers as fetch Headers, as Node's lower-case object, or in another case", async () => {
  await verifier().verify(vector.body, new Headers(headersOf()));
  const upper = Object.fromEntries(
    Object.entries(headersOf()).map(([k, v]) => [k.toUpperCase(), v]),
  );
  await verifier().verify(vector.body, upper);
  await verifier().verify(vector.body, headersOf({ "webhook-id": [vector["webhook-id"]] }));
});

test("a secret without whsec_ works; a bad or empty secret is refused at once", () => {
  WebhookVerifier.fromSecret(vector.secret.replace(/^whsec_/, ""));
  assert.throws(() => WebhookVerifier.fromSecret("whsec_not base64!"), /whsec_ then base64/);
  assert.throws(() => WebhookVerifier.fromSecret("whsec_"), /empty/);
  assert.throws(() => WebhookVerifier.fromSecret(""), /required/);
  assert.throws(() => WebhookVerifier.fromSecret(undefined), /required/);
});

test("while the secret changes: two signatures, one matching, in any order", async () => {
  const other = sign("whsec_b3RoZXItc2VjcmV0", vector["webhook-id"], SENT_AT, vector.body);
  for (const signatures of [
    `${other} ${vector["webhook-signature"]}`,
    `${vector["webhook-signature"]} ${other}`,
    `v2,abc not-a-signature v1,%%% ${vector["webhook-signature"]}`,
  ]) {
    await verifier().verify(vector.body, headersOf({ "webhook-signature": signatures }));
  }
});

test("each missing header is refused", async () => {
  for (const name of ["webhook-id", "webhook-timestamp", "webhook-signature"]) {
    const headers = headersOf();
    delete headers[name];
    await refused(verifier().verify(vector.body, headers), new RegExp(name));
    await refused(verifier().verify(vector.body, headersOf({ [name]: "" })), new RegExp(name));
  }
  await refused(
    verifier().verify(vector.body, headersOf({ "webhook-id": ["a", "b"] })),
    /webhook-id/,
  );
});

test("a timestamp that isn't Unix seconds is refused", async () => {
  for (const timestamp of ["12.5", "-1", "1794268805s", "1".repeat(19)]) {
    await refused(
      verifier().verify(vector.body, headersOf({ "webhook-timestamp": timestamp })),
      /Unix seconds/,
    );
  }
});

test("5 minutes from this clock is accepted, a second more is refused, both ways", async () => {
  for (const [offset, ok] of [
    [300, true],
    [-300, true],
    [301, false],
    [-301, false],
  ]) {
    mock.timers.setTime((SENT_AT + offset) * 1000);
    const promise = verifier().verify(vector.body, headersOf());
    if (ok) {
      await promise;
    } else {
      await refused(promise, /5 minutes/);
    }
  }
});

test("a wrong signature, another secret, or a changed body is refused", async () => {
  await refused(
    verifier().verify(vector.body, headersOf({ "webhook-signature": "v1,AAAA" })),
    /No signature matches/,
  );
  await refused(
    WebhookVerifier.fromSecret("whsec_b3RoZXItc2VjcmV0").verify(vector.body, headersOf()),
    /No signature matches/,
  );
  await refused(verifier().verify(`${vector.body} `, headersOf()), /No signature matches/);
  await refused(
    verifier().verify(vector.body, headersOf({ "webhook-id": "other-id" })),
    /No signature matches/,
  );
});

test("a signed body that isn't a JSON event is refused", async () => {
  for (const body of ["not json", "[]", "null", '{"id":"x"}', '{"type":"cdr-add"}']) {
    const signature = sign(vector.secret, vector["webhook-id"], SENT_AT, body);
    await refused(
      verifier().verify(body, headersOf({ "webhook-signature": signature })),
      /isn't a JSON event/,
    );
  }
});

test("a parsed body (an object) is refused: the raw body is needed", async () => {
  await refused(verifier().verify(JSON.parse(vector.body), headersOf()), /raw body/);
});

test("cdrAddEvent reads a cdr-add event, and gives undefined for another type", async () => {
  const event = await verifier().verify(vector.body, headersOf());
  assert.equal(cdrAddEvent(event), event);
  assert.equal(cdrAddEvent(event).data.id, JSON.parse(vector.body).data.id);
  assert.equal(cdrAddEvent({ ...event, type: "something-new" }), undefined);
});

test("contract: the file's event example matches CDRAddEvent, with WebhookEvent's fields", () => {
  const ajv = new Ajv({ strict: false, validateFormats: false });
  ajv.addSchema(openapi, "webhooks");
  const schema = openapi.components.schemas.CDRAddEvent;
  const check = ajv.getSchema("webhooks#/components/schemas/CDRAddEvent");
  for (const example of [
    openapi["x-webhooks"]["cdr-add"].post.requestBody.content["application/json"].example,
    JSON.parse(vector.body),
  ]) {
    assert.ok(check(example), ajv.errorsText(check.errors));
  }
  // WebhookEvent (src/webhook/events.ts, written by hand) has these fields.
  assert.deepEqual(schema.required.slice().sort(), [
    "api_version",
    "creation_timestamp_milli",
    "data",
    "id",
    "org_id",
    "type",
  ]);
  // The headers the verifier reads are the file's.
  const headers = Object.values(openapi.components.parameters)
    .filter((p) => p.in === "header" && p.name.startsWith("webhook-"))
    .map((p) => p.name)
    .sort();
  assert.deepEqual(headers, ["webhook-id", "webhook-signature", "webhook-timestamp"]);
});

test("bytes from another realm (vm, Jest) and a view inside a larger buffer verify", async () => {
  const { runInNewContext } = await import("node:vm");
  const foreign = runInNewContext("new Uint8Array(n)", { n: vector.body.length });
  foreign.set(new TextEncoder().encode(vector.body));
  assert.equal(foreign instanceof Uint8Array, false);
  await verifier().verify(foreign, headersOf());

  const padded = Buffer.from(`xxxx${vector.body}yyyy`);
  await verifier().verify(padded.subarray(4, 4 + vector.body.length), headersOf());
});

test("headers from any object with get(): another Headers class, a Map", async () => {
  class OtherHeaders {
    #values;
    constructor(values) {
      this.#values = new Map(Object.entries(values));
    }
    get(name) {
      return this.#values.get(name.toLowerCase()) ?? null;
    }
  }
  await verifier().verify(vector.body, new OtherHeaders(headersOf()));
  await verifier().verify(vector.body, new Map(Object.entries(headersOf())));
});

test("a repeated signature header, joined with ', ' by fetch, verifies in either order", async () => {
  for (const order of [
    ["v1,AAAA", vector["webhook-signature"]],
    [vector["webhook-signature"], "v1,AAAA"],
  ]) {
    const headers = new Headers(headersOf());
    headers.delete("webhook-signature");
    for (const value of order) headers.append("webhook-signature", value);
    assert.match(headers.get("webhook-signature"), /, /);
    await verifier().verify(vector.body, headers);
  }
});

test("a truncated or extended real signature is refused", async () => {
  const real = Buffer.from(vector["webhook-signature"].slice(3), "base64");
  for (const bytes of [real.subarray(0, 31), Buffer.concat([real, Buffer.from([0])])]) {
    await refused(
      verifier().verify(
        vector.body,
        headersOf({ "webhook-signature": `v1,${bytes.toString("base64")}` }),
      ),
      /No signature matches/,
    );
  }
});

test("what is parsed is what was signed, even if the caller's buffer changes meanwhile", async () => {
  const bytes = Buffer.from(vector.body);
  const promise = verifier().verify(bytes, headersOf());
  bytes.fill(0x20); // the caller reuses its buffer during the await
  const event = await promise;
  assert.deepEqual(event, JSON.parse(vector.body));
});

test("a body whose buffer was transferred is a WebhookVerificationError", async () => {
  const bytes = new TextEncoder().encode(vector.body);
  structuredClone(bytes.buffer, { transfer: [bytes.buffer] });
  await refused(verifier().verify(bytes, headersOf()), /can't be read|No signature matches/);
});
