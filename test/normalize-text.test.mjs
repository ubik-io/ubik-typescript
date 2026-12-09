// The search text as the API reads it, so the SDK refuses before any call
// exactly the searches the API would refuse as empty.
import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeText } from "../dist/esm/internal/normalize-text.js";

const c = (...codes) => String.fromCodePoint(...codes);

test("control characters are removed, then spaces at both ends, as the API does", () => {
  const cases = [
    ["", ""],
    ["  Réception  ", "Réception"],
    [c(0x01, 0x09), ""],
    [c(0x7f), ""],
    [c(0x85), ""], // a C1 control (and a space) for the API
    [c(0x90, 0x20), ""], // a C1 control the API removes
    [c(0xa0, 0x3000), ""], // spaces the API trims
    [`a${c(0x00)}b`, "ab"],
    [` ${c(0x01)} a`, "a"], // the control goes first, then the spaces around it
    [c(0xfeff), c(0xfeff)], // neither a control nor a space for the API: kept (JS trim() drops it)
    [c(0x200b), c(0x200b)], // likewise
    [c(0x1f600), c(0x1f600)], // outside the BMP: kept whole
  ];
  for (const [input, expected] of cases) {
    assert.equal(normalizeText(input), expected, JSON.stringify(input));
  }
});
