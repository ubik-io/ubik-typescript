// The README's example that keeps a copy of the contacts, word for word:
// compiled here, and run by test/contact-copy.test.mjs, which checks the README has it.
import { type Contacts, NotFoundError, type UBIK } from "@ubik-io/ubik";

declare const contacts: ReturnType<UBIK["contacts"]>;

// README
// id → contact: keep it with its number, from one start to the next
const copy = new Map<string, Contacts.Contact>();
let seq = -1; // the copy's number; -1: no good copy

const readAll = async () => {
  for (let tries = 0; tries < 3; tries++) {
    const read: Contacts.Contact[] = [];
    const numbers = new Set<number>();
    let page: Contacts.PageWithSeq<Contacts.Contact> | null = await contacts.list();
    for (; page !== null; page = await page.getNextPage()) {
      read.push(...page.data);
      numbers.add(page.seq);
    }
    copy.clear();
    for (const contact of read) copy.set(contact.id, contact);
    // Pages with different numbers aren't one list: a contact can be missing. Read again.
    seq = numbers.size === 1 ? ([...numbers][0] ?? -1) : -1;
    if (seq !== -1) return;
  }
};

const readOne = async (notice: Contacts.ChangeNotice) => {
  if (notice.seq <= seq) return; // the copy already has it
  try {
    copy.set(notice.id, await contacts.get(notice.id));
  } catch (error) {
    if (!(error instanceof NotFoundError)) throw error;
    copy.delete(notice.id);
  }
  // Another number: a notice is missing or late. Keep yours: the next onSeq tells to read the list.
  if (notice.seq === seq + 1) seq = notice.seq;
};

// One read at a time, in the order the calls come: a late answer never replaces a newer one.
let reads: Promise<void> = Promise.resolve();
const next = (read: () => Promise<void>) => {
  reads = reads.then(read).catch(() => {
    seq = -1; // a read failed: the next onSeq reads the list (up to 10 minutes later)
  });
};

// onSeq doesn't come when the numbers can't be read: then read the list anyway.
let told = false;
let waiting: ReturnType<typeof setTimeout> | undefined;
const waitForSeq = () => {
  clearTimeout(waiting);
  waiting = setTimeout(() => next(readAll), 5_000);
};

const subscription = await contacts.subscribe({
  onSeq: ([list]) => {
    told = true;
    clearTimeout(waiting);
    next(async () => {
      if (list?.seq !== seq) await readAll();
    });
  },
  onUpdate: (notice) => next(() => readOne(notice)),
  onReconnect: waitForSeq,
});
if (!told) waitForSeq();
// README

subscription.close();
