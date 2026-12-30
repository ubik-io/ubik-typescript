// The README's example that keeps a copy of the voicemail messages, word for word:
// compiled here, and run by test/voicemail-copy.test.mjs, which checks the README has it.
import { NotFoundError, type PersonalVoicemail } from "@ubik-io/ubik";

declare const voicemail: PersonalVoicemail;

// README
// The mailboxes and their numbers, as one text to compare.
const versionOf = ({ dst_extension_list, seq_list }: PersonalVoicemail.SeqList) =>
  JSON.stringify([
    dst_extension_list.map((m) => [m.id, m.number, m.description]),
    seq_list.map((s) => [s.dst_extension_id, s.seq]),
  ]);

// id → message: keep it with its version, from one start to the next
const copy = new Map<string, PersonalVoicemail.GetMeMessageResponse>();
let version = ""; // the copy's; "": no good copy

const readAll = async () => {
  for (let tries = 0; tries < 3; tries++) {
    const read: PersonalVoicemail.GetMeMessageResponse[] = [];
    const versions = new Set<string>();
    let page: PersonalVoicemail.PersonalVoicemailPage | null = await voicemail.list();
    for (; page !== null; page = await page.getNextPage()) {
      read.push(...page.data);
      versions.add(versionOf(page));
    }
    copy.clear();
    for (const message of read) copy.set(message.id, message);
    // Pages with different numbers aren't one list: a message can be missing. Read again.
    version = versions.size === 1 ? ([...versions][0] ?? "") : "";
    if (version !== "") return;
  }
};

// A notice has no number: the version stays, and the next onSeq reads the list once.
const readOne = async (notice: PersonalVoicemail.ChangeNotice) => {
  if (notice.resource_type !== "VOICEMAIL_MESSAGE") return readAll(); // your mailboxes changed
  try {
    const { transcription, ...message } = await voicemail.get(notice.id);
    copy.set(message.id, message);
  } catch (error) {
    if (!(error instanceof NotFoundError)) throw error;
    copy.delete(notice.id); // no longer in one of your mailboxes
  }
};

// One read at a time, in the order the calls come: a late answer never replaces a newer one.
let reads: Promise<void> = Promise.resolve();
const next = (read: () => Promise<void>) => {
  reads = reads.then(read).catch(() => {
    version = ""; // a read failed: the next onSeq reads the list (up to 10 minutes later)
  });
};

// onSeq doesn't come when the numbers can't be read: then read the list anyway.
let told = false;
let waiting: ReturnType<typeof setTimeout> | undefined;
const waitForSeq = () => {
  clearTimeout(waiting);
  waiting = setTimeout(() => next(readAll), 5_000);
};

const following = await voicemail.subscribe({
  onSeq: (list) => {
    told = true;
    clearTimeout(waiting);
    next(async () => {
      if (versionOf(list) !== version) await readAll();
    });
  },
  onUpdate: (notice) => next(() => readOne(notice)),
  onReconnect: waitForSeq,
});
if (!told) waitForSeq();
// README

following.close();
