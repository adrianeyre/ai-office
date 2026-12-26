import { z } from "zod";

// Office Search (Office search PRD, FR-355 to FR-364): what the Owner asks,
// what comes back, and how words are matched, on the server and in tests.

export const searchKinds = [
  "issue",
  "chat",
  "plan",
  "notice",
  "guideline",
  "setting",
] as const;
export type SearchKind = (typeof searchKinds)[number];

/** Each kind as the Owner reads it, for one and for several. */
export const searchKindNames: Record<
  SearchKind,
  { readonly one: string; readonly several: string }
> = {
  issue: { one: "Issue", several: "Issues" },
  chat: { one: "Chat", several: "Chats" },
  plan: { one: "Plan", several: "Plans" },
  notice: { one: "Notice", several: "Notices" },
  guideline: { one: "Guideline", several: "Guidelines" },
  setting: { one: "Setting", several: "Settings" },
};

/** The most results shown (FR-357). */
export const maxSearchResults = 50;
export const maxSearchLength = 200;
/** Words past this many are left out: more only slow the search. */
const maxSearchWords = 12;

/** `POST /api/search`: a POST, so what is searched for is in no log. */
export const officeSearchRequestSchema = z.strictObject({
  text: z.string().max(maxSearchLength, {
    error: `Search for at most ${String(maxSearchLength)} characters.`,
  }),
  kind: z.enum(searchKinds).optional(),
  floorId: z.string().min(1).optional(),
  includeArchived: z.boolean().optional(),
});
export type OfficeSearchRequest = z.infer<typeof officeSearchRequestSchema>;

const searchedFloorSchema = z.object({
  id: z.string(),
  name: z.string(),
  archived: z.boolean(),
});

export const searchResultSchema = z.object({
  /** Unique among the results. */
  key: z.string(),
  kind: z.enum(searchKinds),
  /** Its Floor; null for the whole Office's. */
  floor: searchedFloorSchema.nullable(),
  title: z.string(),
  /** The text around the first word found, plain. */
  extract: z.string(),
  /** When it was written or last changed; null for a setting. */
  at: z.string().nullable(),
  /** Where it opens: a page of AI Office's, or an issue on GitHub. */
  href: z.string(),
});
export type SearchResult = z.infer<typeof searchResultSchema>;

export const searchResultsSchema = z.object({
  results: z.array(searchResultSchema).max(maxSearchResults),
  /** Whether there are more than these. */
  more: z.boolean(),
  /** The Floors searched, to narrow by: archived ones when asked for. */
  floors: z.array(searchedFloorSchema),
});
export type SearchResults = z.infer<typeof searchResultsSchema>;

/** The two places chats are kept, as a found message's address has them. */
export const foundChats = ["manager", "direct"] as const;
export type FoundChat = (typeof foundChats)[number];

/** `GET /api/search/messages/:chat/:id`: a message, with those around it. */
export const foundConversationSchema = z.object({
  floorId: z.string().nullable(),
  agentId: z.string().nullable(),
  messages: z.array(
    z.object({
      id: z.number().int().positive(),
      byOwner: z.boolean(),
      text: z.string(),
      at: z.string(),
    }),
  ),
});
export type FoundConversation = z.infer<typeof foundConversationSchema>;

/**
 * A text's words, as they are indexed and looked for (FR-356): runs of
 * letters and digits, without case. Everything else only separates them.
 */
export const wordsOf = (text: string): string[] =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];

/** The words of a search. */
export const searchWordsOf = (text: string): string[] =>
  [...new Set(wordsOf(text))].slice(0, maxSearchWords);

/** Whether every word is in the text, as a word or the start of one. */
export const matchesWords = (
  text: string,
  words: readonly string[],
): boolean => {
  const has = wordsOf(text);
  return words.every((word) => has.some((each) => each.startsWith(word)));
};

const before = 60;
const extractLength = 220;

/** The text around the first of the words found in it, on one line. */
export function extractOf(text: string, words: readonly string[]): string {
  const line = text.replaceAll(/\s+/g, " ").trim();
  let at = -1;
  for (const { index, 0: found } of line.matchAll(/[\p{L}\p{N}\p{M}]+/gu)) {
    const [word = ""] = wordsOf(found);
    if (words.some((each) => word.startsWith(each))) {
      at = index;
      break;
    }
  }
  const from = at <= before ? 0 : line.indexOf(" ", at - before) + 1;
  const cut = line.slice(from, from + extractLength);
  return `${from > 0 ? "… " : ""}${cut.trimEnd()}${from + extractLength < line.length ? " …" : ""}`;
}
