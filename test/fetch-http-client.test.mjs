// The default HttpClient, against a real local HTTP server.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { UBIK } from "@ubik-io/ubik";

let server;
let base;

before(async () => {
  server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (req.url === "/slow") {
        res.writeHead(200);
        res.write("partial");
        return; // never ends: the timeout must stop it
      }
      if (req.url === "/hang") {
        return; // never answers
      }
      res.writeHead(418, { "X-Echo": "yes", "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.closeAllConnections();
  server.close();
});

test("sends method, URL, headers and body; returns status, lower-case headers and the body stream", async () => {
  const client = UBIK.createFetchHttpClient();
  const response = await client.makeRequest({
    method: "PATCH",
    url: `${base}/echo?a=1`,
    headers: { "UBIK-Req-Id": "r-1", "Content-Type": "application/json" },
    body: '{"x":1}',
    timeoutMs: 5_000,
  });
  assert.equal(response.status, 418);
  assert.equal(response.headers["x-echo"], "yes");
  assert.ok(response.body instanceof ReadableStream);
  const echo = JSON.parse(await new Response(response.body).text());
  assert.equal(echo.method, "PATCH");
  assert.equal(echo.url, "/echo?a=1");
  assert.equal(echo.headers["ubik-req-id"], "r-1");
  assert.equal(echo.body, '{"x":1}');
});

test("sends bytes as they are", async () => {
  const response = await UBIK.createFetchHttpClient().makeRequest({
    method: "POST",
    url: `${base}/echo`,
    headers: {},
    body: new TextEncoder().encode("bytes"),
    timeoutMs: 5_000,
  });
  assert.equal(JSON.parse(await new Response(response.body).text()).body, "bytes");
});

test("rejects when no answer comes in time", async () => {
  const started = Date.now();
  await assert.rejects(
    UBIK.createFetchHttpClient().makeRequest({
      method: "GET",
      url: `${base}/hang`,
      headers: {},
      body: null,
      timeoutMs: 200,
    }),
    { name: "TimeoutError" },
  );
  assert.ok(Date.now() - started < 2_000);
});

test("the timeout also stops reading a body that never ends", async () => {
  const response = await UBIK.createFetchHttpClient().makeRequest({
    method: "GET",
    url: `${base}/slow`,
    headers: {},
    body: null,
    timeoutMs: 300,
  });
  await assert.rejects(new Response(response.body).text());
});

test("rejects when nothing listens", async () => {
  await assert.rejects(
    UBIK.createFetchHttpClient().makeRequest({
      method: "GET",
      url: "http://127.0.0.1:1/",
      headers: {},
      body: null,
      timeoutMs: 5_000,
    }),
  );
});

test("uses the fetch function it is given", async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    return new Response(null, { status: 204, headers: { "X-A": "b" } });
  };
  const response = await UBIK.createFetchHttpClient(fetchFn).makeRequest({
    method: "DELETE",
    url: "https://api.example.test/x",
    headers: { A: "1" },
    body: null,
    timeoutMs: 1_000,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.example.test/x");
  assert.equal(calls[0].init.method, "DELETE");
  assert.deepEqual(calls[0].init.headers, { A: "1" });
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  assert.equal(response.status, 204);
  assert.deepEqual(response.headers, { "x-a": "b" });
  assert.equal(await new Response(response.body).text(), "", "an empty body is an empty stream");
});
