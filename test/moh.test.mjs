// ubik.moh(): routes, scopes, list defaults and paging, the file download, errors.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NotFoundError, PermissionDeniedError, UBIK, UBIKError } from "@ubik-io/ubik";
import {
  FakeAuthClient,
  FakeHttpClient,
  jsonResponse,
  response,
  UUID_PATTERN,
} from "./helpers.mjs";

async function readAll(stream) {
  return new TextDecoder().decode(await new Response(stream).arrayBuffer());
}

const ORG = "org-1";
const READ = [`login:${ORG}:rw`];
const WRITE = [`login:${ORG}:rw`, `moh:${ORG}:rw`];

function client(...handlers) {
  const httpClient = new FakeHttpClient(...handlers);
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, httpClient, host: "https://api.test" });
  return { ubik, httpClient, authClient };
}

function bodyOf(request) {
  return JSON.parse(request.body);
}

test("search sends GET /api/v1/moh/class/search?org_id=&q= and returns the answer as is", async () => {
  const answer = { data: [{ id: "m1", description: "Support line" }], total: 7 };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, answer));
  assert.deepEqual(await ubik.moh().search("Jazz & co"), answer);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(
    request.url,
    "https://api.test/api/v1/moh/class/search?org_id=org-1&q=Jazz%20%26%20co",
  );
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [READ]);
});

test("search: an empty q, or one of only spaces and control characters, is refused before any call", async () => {
  const { ubik, httpClient } = client();
  for (const q of ["", "   ", "\u0001\t", "\u0090 ", undefined]) {
    await assert.rejects(ubik.moh().search(q), /q is required/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("list without arguments: by description, 100 per page, org_id in the body", async () => {
  const { ubik, httpClient, authClient } = client(
    jsonResponse(200, { data: [{ id: "a" }], total: 1 }),
  );
  const page = await ubik.moh().list();
  assert.deepEqual(page.data, [{ id: "a" }]);
  assert.equal(page.total, 1);
  assert.equal(page.hasNextPage(), false);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/moh/class/list");
  assert.deepEqual(bodyOf(request), {
    org_id: ORG,
    list_query: {
      filter: { operation_list: [] },
      sort: { field_name: "", is_ascending: true },
      limit: { nb_per_page: 100, page: 1 },
    },
  });
  assert.deepEqual(authClient.calls, [READ]);
});

test("list: for await walks every page with the same filter and sort", async () => {
  const { ubik, httpClient } = client(
    jsonResponse(200, { data: [{ id: "a" }, { id: "b" }], total: 3 }),
    jsonResponse(200, { data: [{ id: "c" }], total: 3 }),
  );
  const filter = {
    operation_list: [{ field_name: "description", operator: "=", values: ["Support line"] }],
  };
  const sort = { field_name: "description", is_ascending: false };
  const ids = [];
  for await (const moh of ubik.moh().list({
    filter,
    sort,
    limit: { nb_per_page: 2, page: 1 },
  })) {
    ids.push(moh.id);
  }
  assert.deepEqual(ids, ["a", "b", "c"]);
  assert.deepEqual(
    httpClient.requests.map((r) => bodyOf(r).list_query),
    [1, 2].map((page) => ({ filter, sort, limit: { nb_per_page: 2, page } })),
  );
});

test("get sends GET /api/v1/moh/class/{id}?org_id= with the read scope", async () => {
  const moh = { id: "m/1", description: "Support line" };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, moh));
  assert.deepEqual(await ubik.moh().get("m/1"), moh);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/moh/class/m%2F1?org_id=org-1");
  assert.deepEqual(authClient.calls, [READ]);
});

test("get, update, remove, downloadSystemAudio: an empty, . or .. id is refused before any call", async () => {
  const { ubik, httpClient } = client();
  for (const id of ["", ".", ".."]) {
    await assert.rejects(ubik.moh().get(id), /id/);
    await assert.rejects(ubik.moh().update(id, {}), /id/);
    await assert.rejects(ubik.moh().remove(id), /id/);
    await assert.rejects(ubik.moh().downloadSystemAudio(id), /id/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("add sends POST /api/v1/moh/class with org_id and the write scopes; 201 returns the music on hold", async () => {
  const added = { id: "m1", description: "Support line", audio_file_list: [] };
  const { ubik, httpClient, authClient } = client(jsonResponse(201, added));
  assert.deepEqual(await ubik.moh().add({ description: "Support line" }), added);
  const [sent] = httpClient.requests;
  assert.equal(sent.method, "POST");
  assert.equal(sent.url, "https://api.test/api/v1/moh/class");
  assert.deepEqual(bodyOf(sent), { description: "Support line", org_id: ORG });
  assert.deepEqual(authClient.calls, [WRITE]);
});

test("add: org_id is always the client's, even if the caller passes one", async () => {
  const { ubik, httpClient } = client(jsonResponse(201, {}));
  await ubik.moh().add({ description: "x", org_id: "other-org" });
  assert.equal(bodyOf(httpClient.requests[0]).org_id, ORG);
});

test("update sends PATCH /api/v1/moh/class/{id} with { org_id, update } and the write scopes", async () => {
  const updated = { id: "m1", description: "Support line" };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, updated));
  const update = {
    audio_file_list: { value: [{ audio_file: { file_type: "SYSTEM", id: "JAZZ" }, order: 1 }] },
  };
  assert.deepEqual(await ubik.moh().update("m1", update), updated);
  const [request] = httpClient.requests;
  assert.equal(request.method, "PATCH");
  assert.equal(request.url, "https://api.test/api/v1/moh/class/m1");
  assert.deepEqual(bodyOf(request), { org_id: ORG, update });
  assert.deepEqual(authClient.calls, [WRITE]);
});

test("update: 400 (renaming the default one) is a UBIKError with the API's message", async () => {
  const { ubik } = client(response(400, "the default music on hold can't be renamed"));
  await assert.rejects(
    ubik.moh().update("default", { description: { value: "x" } }),
    (error) =>
      error instanceof UBIKError &&
      error.statusCode === 400 &&
      error.message === "the default music on hold can't be renamed",
  );
});

test("remove sends DELETE /api/v1/moh/class/{id}?org_id= with login and moh rw; null gives undefined", async () => {
  const { ubik, httpClient, authClient } = client(
    response(200, "null", { "content-type": "text/plain" }),
  );
  assert.equal(await ubik.moh().remove("m1"), undefined);
  const [request] = httpClient.requests;
  assert.equal(request.method, "DELETE");
  assert.equal(request.url, "https://api.test/api/v1/moh/class/m1?org_id=org-1");
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [WRITE]);
});

test("listSystemAudio sends GET /api/v1/moh/system-audio?org_id= and returns the array as is", async () => {
  const answer = [{ id: "JAZZ", url: "/api/v1/moh/system-audio/JAZZ" }];
  const { ubik, httpClient, authClient } = client(jsonResponse(200, answer));
  assert.deepEqual(await ubik.moh().listSystemAudio(), answer);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/moh/system-audio?org_id=org-1");
  assert.deepEqual(authClient.calls, [READ]);
});

test("downloadSystemAudio sends the token, waits up to 10 minutes, and gives the file as it comes", async () => {
  // The second part only comes once the first is read: the file isn't read whole first.
  let pulls = 0;
  const body = new ReadableStream(
    {
      pull(controller) {
        pulls++;
        controller.enqueue(new TextEncoder().encode(pulls === 1 ? "RIFF" : " bytes"));
        if (pulls === 2) {
          controller.close();
        }
      },
    },
    { highWaterMark: 0 },
  );
  const { ubik, httpClient, authClient } = client({
    status: 200,
    headers: { "content-type": "audio/wav" },
    body,
  });
  const stream = await ubik.moh().downloadSystemAudio("JAZZ");
  assert.equal(pulls, 0);
  assert.equal(await readAll(stream), "RIFF bytes");
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/moh/system-audio/JAZZ?org_id=org-1");
  assert.equal(request.headers.Authorization, "Bearer token-1");
  assert.equal(request.headers.Accept, "audio/wav");
  assert.match(request.headers["UBIK-Req-Id"], UUID_PATTERN);
  assert.equal(request.timeoutMs, 10 * 60_000);
  assert.deepEqual(authClient.calls, [READ]);
});

test("downloadSystemAudio: a refused token (401) is replaced once, with the same request id", async () => {
  const { ubik, httpClient, authClient } = client(
    response(401, "Invalid access token"),
    response(200, "RIFF", { "content-type": "audio/wav" }),
  );
  assert.equal(await readAll(await ubik.moh().downloadSystemAudio("JAZZ")), "RIFF");
  const [first, second] = httpClient.requests;
  assert.equal(second.headers.Authorization, "Bearer token-2");
  assert.equal(second.headers["UBIK-Req-Id"], first.headers["UBIK-Req-Id"]);
  assert.deepEqual(authClient.invalidated, [READ]);
});

test("downloadSystemAudio: an unknown id is a NotFoundError, 403 a PermissionDeniedError, 500 a UBIKError with the request id", async () => {
  const { ubik, httpClient } = client(
    response(404, ""),
    response(403, "no access"),
    response(500, ""),
  );
  await assert.rejects(ubik.moh().downloadSystemAudio("BLUES"), NotFoundError);
  await assert.rejects(ubik.moh().downloadSystemAudio("JAZZ"), PermissionDeniedError);
  await assert.rejects(
    ubik.moh().downloadSystemAudio("JAZZ"),
    (error) =>
      error instanceof UBIKError &&
      error.statusCode === 500 &&
      error.requestId === httpClient.requests[2].headers["UBIK-Req-Id"],
  );
});

test("errors: 404 is a NotFoundError, 403 a PermissionDeniedError", async () => {
  const { ubik } = client(
    response(404, ""),
    response(404, ""),
    response(404, ""),
    response(403, "no access"),
  );
  await assert.rejects(ubik.moh().get("m1"), NotFoundError);
  await assert.rejects(ubik.moh().update("m1", {}), NotFoundError);
  await assert.rejects(ubik.moh().remove("m1"), NotFoundError);
  await assert.rejects(ubik.moh().add({ description: "x" }), PermissionDeniedError);
});
