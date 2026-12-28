import { maxFoundTools } from "@ai-office/shared";

import type { McpOfferedTool } from "./calls.ts";

// Finding a tool by words (Tool search PRD, FR-773): plain code, no Model.
// The words asked for are matched with those in each tool's name, title and
// description, a tool of exactly that name first. A description is only
// looked in for the words asked for: whatever else it says of itself moves
// it nowhere.

/** Words that say nothing of what a tool does. */
const small = new Set(
  "a an and are as at be by can do for from have how i in into is it me my need of on or our please some that the then this to tool tools use want we what which will with you your".split(
    " ",
  ),
);

/** The most of a search, and of a description, that is read, in characters. */
const maxQuery = 1000;
const maxDescription = 20_000;

/** The words of `text`, in small letters: `createIssue` is two. */
export const wordsOf = (text: string): Set<string> =>
  new Set(
    text
      .replaceAll(/(\p{Ll}|\p{N})(\p{Lu})/gu, "$1 $2")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word !== ""),
  );

/** Whether two words are the same but for their ending: `issue`, `issues`. */
const alike = (asked: string, word: string): boolean => {
  const [short, long] =
    asked.length <= word.length ? [asked, word] : [word, asked];
  return (
    short === long ||
    (short.length >= 4 &&
      long.startsWith(short) &&
      long.length - short.length <= 3)
  );
};

const holds = (words: ReadonlySet<string>, asked: string): boolean =>
  words.has(asked) || [...words].some((word) => alike(asked, word));

/** The name its server gives a tool, without the server's own. */
const ownName = (name: string): string => name.slice(name.indexOf("__") + 2);

/**
 * The tools `query` finds, best first and at most `maxFoundTools`: one of
 * exactly that name, then those with the most of its words, then those with
 * more of them in the name.
 */
export function findTools(
  tools: readonly McpOfferedTool[],
  query: string,
): McpOfferedTool[] {
  const text = query.slice(0, maxQuery).trim().toLowerCase();
  const all = [...wordsOf(query.slice(0, maxQuery))];
  const told = all.filter((word) => !small.has(word));
  // Only small words were asked for: they are all there is to go by.
  const asked = told.length > 0 ? told : all;
  if (asked.length === 0) {
    return [];
  }
  return tools
    .map((tool) => {
      const name = wordsOf(tool.name);
      const description = wordsOf(
        `${tool.title ?? ""} ${tool.description.slice(0, maxDescription)}`,
      );
      const inName = asked.filter((word) => holds(name, word)).length;
      const matched = asked.filter(
        (word) => holds(name, word) || holds(description, word),
      ).length;
      return {
        tool,
        exact: [tool.name, ownName(tool.name), tool.title].some(
          (each) => each?.toLowerCase() === text,
        ),
        matched,
        inName,
      };
    })
    .filter(({ exact, matched }) => exact || matched > 0)
    .sort(
      (a, b) =>
        Number(b.exact) - Number(a.exact) ||
        b.matched - a.matched ||
        b.inName - a.inName ||
        a.tool.name.localeCompare(b.tool.name),
    )
    .slice(0, maxFoundTools)
    .map(({ tool }) => tool);
}
