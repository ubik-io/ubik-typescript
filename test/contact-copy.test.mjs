// The README's example that keeps a copy of the contacts, run against a service
// in memory: late, lost, repeated and disordered notices, failed reads, renewals
// and openings without onSeq. After the last healthy onSeq the copy is the
// service's list, and while everything works nothing is read twice.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import typescript from "typescript";

const file = readFileSync(new URL("types/contact-copy.ts", import.meta.url), "utf8");
const example = file.split("// README\n")[1];

class NotFoundError extends Error {}
const AsyncFunction = (async () => {}).constructor;
const { outputText } = typescript.transpileModule(example.replace("5_000", "30"), {
  compilerOptions: { target: "ES2022", module: "ESNext" },
});
const start = new AsyncFunction(
  "contacts",
  "NotFoundError",
  `${outputText}\nreturn { copy, seq: () => seq, idle: () => reads };`,
);

/** The same numbers at each run, so a failure can be run again. */
function random(seed) {
  let state = seed;
  return (max) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % max;
  };
}

function service(rnd, failures) {
  const db = new Map();
  const calls = { list: 0, get: 0 };
  let seq = 0;
  let ids = 0;
  const late = () => sleep(rnd(4));
  const fail = () => {
    if (failures.on && rnd(8) === 0) throw new Error("503");
  };
  const page = async (n) => {
    await late();
    fail();
    const all = [...db.values()];
    const answer = { data: all.slice(n * 3, n * 3 + 3), total: all.length, seq };
    await late();
    answer.getNextPage = async () => ((n + 1) * 3 < all.length ? page(n + 1) : null);
    return answer;
  };
  const contacts = {
    list: () => {
      calls.list++;
      return page(0);
    },
    get: async (id) => {
      calls.get++;
      await late();
      fail();
      const contact = db.get(id);
      await late();
      if (contact === undefined) throw new NotFoundError();
      return contact;
    },
    subscribe: async (options) => {
      service.options = options;
      return { close() {} };
    },
  };
  const change = () => {
    const kind = db.size === 0 ? 0 : rnd(3);
    const id = kind === 0 ? `c${ids++}` : [...db.keys()][rnd(db.size)];
    if (kind === 1) db.delete(id);
    else db.set(id, { id, version: (db.get(id)?.version ?? 0) + 1 });
    seq++;
    return { id, seq };
  };
  return { db, calls, contacts, change, seq: () => seq };
}

const sorted = (contacts) => [...contacts].sort((a, b) => (a.id < b.id ? -1 : 1));

test("the example compiled in test/types/contact-copy.ts is the README's", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.ok(example.includes("const readAll"));
  assert.ok(readme.includes(`\`\`\`ts\n${example}\`\`\`\n`));
});

test("while every notice comes in order, the list is read once", async () => {
  const s = service(random(1), { on: false });
  for (let i = 0; i < 7; i++) s.change();
  const app = await start(s.contacts, NotFoundError);
  const { options } = service;
  options.onSeq([{ seq: s.seq() }]);
  await app.idle();
  for (let i = 0; i < 20; i++) {
    const notice = s.change();
    options.onUpdate(notice);
    options.onUpdate(notice); // a renewal delivers twice
    options.onSeq([{ seq: s.seq() }]);
    await app.idle();
  }
  await sleep(60); // past the wait for onSeq
  assert.equal(s.calls.list, 1);
  assert.equal(s.calls.get, 20);
  assert.deepEqual(sorted(app.copy.values()), sorted(s.db.values()));
});

test("when onSeq never comes, the list is read after the wait", async () => {
  const s = service(random(2), { on: false });
  s.change();
  const app = await start(s.contacts, NotFoundError);
  await sleep(60);
  await app.idle();
  assert.equal(s.calls.list, 1);
  assert.equal(app.copy.size, 1);
});

test("whatever the order, the copy with the service's number is the service's list", async () => {
  const runs = Array.from({ length: 400 }, async (_, seed) => {
    const rnd = random(seed + 10);
    const failures = { on: true };
    const s = service(rnd, failures);
    for (let i = 0; i < 7; i++) s.change();
    const starting = start(s.contacts, NotFoundError);
    const { options } = service;
    const onSeq = () => options.onSeq([{ seq: s.seq() }]);
    const app = await starting;
    if (rnd(4) !== 0) onSeq();
    for (let i = 0; i < 40; i++) {
      const what = rnd(12);
      const notice = s.change();
      if (what < 8) sleep(rnd(6)).then(() => options.onUpdate(notice));
      if (what < 2) sleep(rnd(9)).then(() => options.onUpdate(notice));
      if (what === 9) onSeq();
      if (what === 10) options.onReconnect();
      if (what === 11) {
        onSeq();
        options.onReconnect();
      }
      await sleep(rnd(4));
    }
    await sleep(60); // every late notice and wait is over
    await app.idle();
    const wrong = () => {
      const same =
        JSON.stringify(sorted(app.copy.values())) === JSON.stringify(sorted(s.db.values()));
      return app.seq() === s.seq() && !same;
    };
    assert.ok(!wrong(), `seed ${seed}: an old copy under the service's number`);
    failures.on = false;
    onSeq();
    await app.idle();
    assert.equal(app.seq(), s.seq(), `seed ${seed}`);
    assert.ok(!wrong(), `seed ${seed}: an old copy after onSeq`);
  });
  await Promise.all(runs);
});
