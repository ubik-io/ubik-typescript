// List calls: the list_query sent, pages, and for await.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fullListQuery, listPages } from "../dist/esm/internal/pages.js";

/** A list of n items served page by page; keeps the queries it got. */
function source(n) {
  const items = Array.from({ length: n }, (_, i) => `item-${i + 1}`);
  const queries = [];
  const fetchPage = async (query) => {
    queries.push(structuredClone(query));
    const { nb_per_page, page } = query.limit;
    return { data: items.slice((page - 1) * nb_per_page, page * nb_per_page), total: n };
  };
  return { fetchPage, queries };
}

test("missing parts take the web app's defaults; limit is always sent", () => {
  assert.deepEqual(fullListQuery(undefined), {
    filter: { operation_list: [] },
    sort: { field_name: "", is_ascending: true },
    limit: { nb_per_page: 100, page: 1 },
  });
  const filter = {
    operation_list: [{ field_name: "url", operator: "=", values: ["https://a.test"] }],
  };
  assert.deepEqual(fullListQuery({ filter }), {
    filter,
    sort: { field_name: "", is_ascending: true },
    limit: { nb_per_page: 100, page: 1 },
  });
});

test("a page has data and total, and knows if one follows", async () => {
  const { fetchPage } = source(5);
  const page = await listPages(fetchPage, { limit: { nb_per_page: 2, page: 1 } });
  assert.deepEqual(page.data, ["item-1", "item-2"]);
  assert.equal(page.total, 5);
  assert.equal(page.hasNextPage(), true);
});

test("getNextPage asks for the next page with the same filter and order, then null", async () => {
  const { fetchPage, queries } = source(5);
  const filter = { operation_list: [{ field_name: "url", operator: "!=", values: ["x"] }] };
  const sort = { field_name: "url", is_ascending: false };
  let page = await listPages(fetchPage, { filter, sort, limit: { nb_per_page: 2, page: 1 } });
  const seen = [...page.data];
  while (page.hasNextPage()) {
    page = await page.getNextPage();
    seen.push(...page.data);
  }
  assert.deepEqual(seen, ["item-1", "item-2", "item-3", "item-4", "item-5"]);
  assert.deepEqual(
    queries.map((q) => q.limit.page),
    [1, 2, 3],
  );
  for (const query of queries) {
    assert.deepEqual(query.filter, filter);
    assert.deepEqual(query.sort, sort);
  }
  assert.equal(await page.getNextPage(), null);
  assert.equal(queries.length, 3, "no request for a page that doesn't exist");
});

test("an exact last page has no next page", async () => {
  const { fetchPage } = source(4);
  const page = await listPages(fetchPage, { limit: { nb_per_page: 2, page: 2 } });
  assert.equal(page.hasNextPage(), false);
});

test("an empty page has no next page, even if total says more", async () => {
  const page = await listPages(async () => ({ data: [], total: 10 }), {
    limit: { nb_per_page: 2, page: 1 },
  });
  assert.equal(page.hasNextPage(), false);
});

test("data null is an empty page", async () => {
  const page = await listPages(async () => ({ data: null, total: 0 }), undefined);
  assert.deepEqual(page.data, []);
  assert.equal(page.hasNextPage(), false);
});

test("for await gives every item from the first page on, requesting pages as it goes", async () => {
  const { fetchPage, queries } = source(5);
  const items = [];
  for await (const item of listPages(fetchPage, { limit: { nb_per_page: 2, page: 1 } })) {
    items.push(item);
    if (item === "item-2") {
      assert.equal(queries.length, 1, "page 2 isn't requested before it is needed");
    }
  }
  assert.deepEqual(items, ["item-1", "item-2", "item-3", "item-4", "item-5"]);
  assert.equal(queries.length, 3);
});

test("for await over an empty list gives nothing", async () => {
  const items = [];
  for await (const item of listPages(async () => ({ data: [], total: 0 }), undefined)) {
    items.push(item);
  }
  assert.deepEqual(items, []);
});

test("a failed page rejects the promise and the loop", async () => {
  const failure = new Error("HTTP 500");
  await assert.rejects(
    listPages(() => Promise.reject(failure), undefined),
    (e) => e === failure,
  );
  let calls = 0;
  const fetchPage = async () => {
    calls++;
    if (calls === 2) {
      throw failure;
    }
    return { data: ["a"], total: 2 };
  };
  await assert.rejects(
    async () => {
      for await (const _ of listPages(fetchPage, { limit: { nb_per_page: 1, page: 1 } })) {
        // walk
      }
    },
    (e) => e === failure,
  );
});
