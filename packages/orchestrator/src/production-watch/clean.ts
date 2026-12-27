import type { Redactor } from "@ai-office/shared";

import { plainLine } from "../security-alerts/group.ts";

// What an error's text is before AI Office keeps, logs or posts it
// (Production Watch PRD, FR-460, FR-461): secrets and personal data masked,
// on one line, cut, and with no backtick left. Anyone who can use the
// product can cause an error and choose part of its text, so what is posted
// is always shown as code (`quoted`), where GitHub makes nothing of a
// mention, a link, a tag or a comment, and which it cannot close.

/** The most read of one text: masking a huge one is not worth its cost. */
const maxRead = 10_000;

const masks: readonly (readonly [RegExp, string])[] = [
  // `?card=…&email=…`, whatever its values are, and a fragment's too.
  [/[?#](?=[^\s?#=&]{1,200}=)[^\s"'<>)\]}`]*/gu, "?[query removed]"],
  // An email address, percent-encoded or not.
  [
    /[\p{L}\p{N}._%+'-]{1,64}(?:@|%40)[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){0,8}/gu,
    "[email removed]",
  ],
  // A JWT or anything else in dotted parts of base64.
  [/\b[\w-]{12,}\.[\w-]{8,}\.[\w-]{6,}\b/gu, "[token removed]"],
  // An IPv6 address: eight groups, or fewer round one `::`.
  [
    /(?<![\p{L}\p{N}:])(?:(?:[\da-f]{1,4}:){7}[\da-f]{1,4}|(?=[\da-f:]*::)(?:[\da-f]{0,4}:){2,7}(?:[\da-f]{1,4}|(?:\d{1,3}\.){3}\d{1,3})?)(?:%\w+)?(?![\p{L}\p{N}:])/giu,
    "[address removed]",
  ],
  [/(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.]*\d)/gu, "[address removed]"],
  // A card number, or as many digits as one has, however they are grouped.
  [/(?<!\d)\d(?:[ .\-_/]?\d){11,18}(?!\d)/gu, "[number removed]"],
  // A UUID, a long run of hex, or one of letters and digits together.
  [
    /\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b|\b(?=[a-f]*\d)[\da-f]{16,}\b/giu,
    "[token removed]",
  ],
  [
    /(?<![\w+/=-])(?=[\w+/=-]*\d)(?=[\w+/=-]*[a-z])[\w+=-]{20,}(?![\w+=-])/giu,
    "[token removed]",
  ],
];

/** One text of an error, masked, on one line and cut to `limit`. */
export function cleanText(
  redactor: Redactor,
  text: string,
  limit: number,
): string {
  // Characters that look alike become the ones they look like, and those
  // that show nothing go, so neither hides an address from what follows.
  let clean = text
    .slice(0, maxRead)
    .normalize("NFKC")
    .replaceAll(/\p{Default_Ignorable_Code_Point}|\p{Cf}/gu, "");
  if (text.length > maxRead) {
    // What was cut through may no longer look like what it is.
    clean = clean.replace(/\S*$/u, "");
  }
  clean = redactor.redactText(clean);
  for (const [found, mask] of masks) {
    clean = clean.replaceAll(found, mask);
  }
  clean = plainLine(redactor, clean);
  return clean.length <= limit ? clean : `${clean.slice(0, limit - 1)}…`;
}

/** Text that is clean already, as code; `(nothing)` for none. */
export const quoted = (text: string): string =>
  text === "" ? "(nothing)" : `\`${text.replaceAll("`", "'")}\``;
