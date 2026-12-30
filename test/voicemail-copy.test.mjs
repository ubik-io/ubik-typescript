// The README's example that keeps a copy of the voicemail messages, run against a
// service in memory: late, lost, repeated and disordered notices, failed reads,
// renamed mailboxes, renewals and openings without onSeq. After the last healthy
// onSeq the copy is the service's list, and an unchanged list is read once.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import typescript from "typescript";

const file = readFileSync(new URL("types/voicemail-copy.ts", import.meta.url), "utf8");
const example = file.split("// README\n")[1];

class NotFoundError extends Error {}
const AsyncFunction = (async () => {}).constructor;
const { outputText } = typescript.transpileModule(example.replace("5_000", "30"), {
  compilerOptions: { target: "ES2022", module: "ESNext" },
});
const start = new AsyncFunction(
  "voicemail",
  "NotFoundError",
  `${outputText}\nreturn { copy, version: () => version, versionOf, idle: () => reads };`,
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
  const mailboxes = [
    { id: "e1", number: 0, description: "" },
    { id: "e2", number: 202, description: "Sales" },
  ];
  const numbers = { e1: 0, e2: 0 };
  let ids = 0;
  let options;
  const late = () => sleep(rnd(4));
  const fail = () => {
    if (failures.on && rnd(8) === 0) throw new Error("503");
  };
  const seq = () => ({
    dst_extension_list: mailboxes.map((m) => ({ ...m })),
    seq_list: mailboxes.map((m) => ({
      resource_type: "VOICEMAIL_MESSAGE",
      org_id: "org-1",
      dst_extension_id: m.id,
      seq: numbers[m.id],
    })),
  });
  const page = async (n) => {
    await late();
    fail();
    const all = [...db.values()].reverse();
    const answer = { data: all.slice(n * 3, n * 3 + 3), total: all.length, ...seq() };
    await late();
    answer.getNextPage = async () => ((n + 1) * 3 < all.length ? page(n + 1) : null);
    return answer;
  };
  const voicemail = {
    list: () => {
      calls.list++;
      return page(0);
    },
    get: async (id) => {
      calls.get++;
      await late();
      fail();
      const message = db.get(id);
      await late();
      if (message === undefined) throw new NotFoundError();
      return { ...message, transcription: { text: "" } };
    },
    subscribe: async (given) => {
      options = given;
      return { close() {} };
    },
  };
  /** A message arrives or changes: its mailbox's number goes up. */
  const change = () => {
    const isNew = db.size === 0 || rnd(2) === 0;
    const id = isNew ? `m${ids++}` : [...db.keys()][rnd(db.size)];
    const mailbox = db.get(id)?.mailbox ?? mailboxes[rnd(2)].id;
    db.set(id, { id, mailbox, version: (db.get(id)?.version ?? 0) + 1 });
    numbers[mailbox]++;
    return { resource_type: "VOICEMAIL_MESSAGE", id };
  };
  /** A mailbox is renamed: no number moves. */
  const rename = () => {
    mailboxes[1].description += "x";
    return { resource_type: "DST_EXTENSION_LIST", id: "" };
  };
  return { db, calls, voicemail, change, rename, seq, options: () => options };
}

const sorted = (messages) => [...messages].sort((a, b) => (a.id < b.id ? -1 : 1));

test("the example compiled in test/types/voicemail-copy.ts is the README's", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.ok(example.includes("const readAll"));
  assert.ok(readme.includes(`\`\`\`ts\n${example}\`\`\`\n`));
});

test("nothing changed: the list is read once, whatever the number of openings; a notice reads its message, and the next onSeq the list once", async () => {
  const s = service(random(1), { on: false });
  for (let i = 0; i < 7; i++) s.change();
  const app = await start(s.voicemail, NotFoundError);
  const options = s.options();
  for (let i = 0; i < 5; i++) {
    options.onSeq(s.seq());
    await app.idle();
  }
  await sleep(60); // past the wait for onSeq
  assert.deepEqual(s.calls, { list: 1, get: 0 });
  options.onUpdate(s.change());
  await app.idle();
  assert.deepEqual(s.calls, { list: 1, get: 1 });
  assert.deepEqual(sorted(app.copy.values()), sorted(s.db.values()));
  for (let i = 0; i < 3; i++) {
    options.onSeq(s.seq());
    await app.idle();
  }
  assert.deepEqual(s.calls, { list: 2, get: 1 });
});

test("a mailbox renamed while the app was closed moves no number: the list is read again", async () => {
  const s = service(random(3), { on: false });
  s.change();
  const app = await start(s.voicemail, NotFoundError);
  s.options().onSeq(s.seq());
  await app.idle();
  s.rename();
  s.options().onSeq(s.seq());
  await app.idle();
  assert.equal(s.calls.list, 2);
});

test("a message arrives between two pages and its notice is lost: the pages' numbers differ, so the list is read again", async () => {
  const s = service(random(5), { on: false });
  while (s.db.size < 7) s.change();
  const { list } = s.voicemail;
  s.voicemail.list = async () => {
    const first = await list();
    if (s.calls.list === 1) {
      const { getNextPage } = first;
      first.getNextPage = () => {
        for (const size = s.db.size; s.db.size === size; ) s.change();
        return getNextPage();
      };
    }
    return first;
  };
  const app = await start(s.voicemail, NotFoundError);
  s.options().onSeq(s.seq());
  await app.idle();
  s.options().onSeq(s.seq());
  await app.idle();
  assert.equal(s.calls.list, 2);
  assert.deepEqual(sorted(app.copy.values()), sorted(s.db.values()));
});

test("a message that is no longer yours leaves the copy", async () => {
  const s = service(random(4), { on: false });
  const { id } = s.change();
  const app = await start(s.voicemail, NotFoundError);
  s.options().onSeq(s.seq());
  await app.idle();
  assert.equal(app.copy.size, 1);
  s.db.delete(id);
  s.options().onUpdate({ resource_type: "VOICEMAIL_MESSAGE", id });
  await app.idle();
  assert.equal(app.copy.size, 0);
});

test("when onSeq never comes, the list is read after the wait", async () => {
  const s = service(random(2), { on: false });
  s.change();
  const app = await start(s.voicemail, NotFoundError);
  await sleep(60);
  await app.idle();
  assert.equal(s.calls.list, 1);
  assert.equal(app.copy.size, 1);
});

test("whatever the order, the copy with the service's version is the service's list", async () => {
  const runs = Array.from({ length: 400 }, async (_, seed) => {
    const rnd = random(seed + 10);
    const failures = { on: true };
    const s = service(rnd, failures);
    for (let i = 0; i < 7; i++) s.change();
    const app = await start(s.voicemail, NotFoundError);
    const options = s.options();
    const onSeq = () => options.onSeq(s.seq());
    if (rnd(4) !== 0) onSeq();
    for (let i = 0; i < 40; i++) {
      const what = rnd(12);
      const notice = rnd(10) === 0 ? s.rename() : s.change();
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
    const isCurrent = () => app.version() === app.versionOf(s.seq());
    const isSame = () =>
      JSON.stringify(sorted(app.copy.values())) === JSON.stringify(sorted(s.db.values()));
    assert.ok(!isCurrent() || isSame(), `seed ${seed}: an old copy under the service's version`);
    failures.on = false;
    onSeq();
    await app.idle();
    assert.ok(isCurrent(), `seed ${seed}`);
    assert.ok(isSame(), `seed ${seed}: an old copy after onSeq`);
  });
  await Promise.all(runs);
});
