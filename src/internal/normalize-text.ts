/*
 * Copyright 2026 UBIK inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// Go's unicode.IsSpace, written as code points so no invisible character
// sits in this file.
const spaceCodePoints = [
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004,
  0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
];
const spaces = new Set(spaceCodePoints.map((c) => String.fromCodePoint(c)));

/** Go's unicode.IsControl: C0, DEL and C1. */
function isControl(c: string): boolean {
  const code = c.codePointAt(0) ?? 0;
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
}

/**
 * The search text as the API reads it: control characters removed, then
 * spaces at both ends (the services' NormalizeText: Go's unicode.IsControl,
 * then strings.TrimSpace). The SDK refuses a search the API would refuse as
 * empty, before any call; the text sent is still the caller's. JS trim()
 * differs: it also removes U+FEFF, which the API keeps.
 */
export function normalizeText(s: string): string {
  return trimSpaceOf(Array.from(s).filter((c) => !isControl(c)));
}

/**
 * Go's strings.TrimSpace: spaces at both ends removed, control characters
 * kept. For the services that trim a search without removing controls.
 */
export function trimSpace(s: string): string {
  return trimSpaceOf(Array.from(s));
}

function trimSpaceOf(chars: string[]): string {
  let start = 0;
  let end = chars.length;
  while (start < end && spaces.has(chars[start] as string)) {
    start++;
  }
  while (end > start && spaces.has(chars[end - 1] as string)) {
    end--;
  }
  return chars.slice(start, end).join("");
}
