import { telegramTextLimit } from "../telegram-api.ts";

// What may be sent outside AI Office of what a Manager writes (Telegram
// PRD, FR-716): words, and no code. Code blocks, diffs and the contents of
// files are taken out here, by plain code, whatever the Manager was told or
// a repository's text talked it into. What is left out is always in AI
// Office, which every message links to.

/** What stands where something was taken out. */
export const leftOut = "[code left out: see AI Office]";

/** A line that can only be code, a diff or a numbered listing of a file. */
const codeLine = (line: string): boolean => {
  const text = line.trim();
  return (
    // A listing: `12 | const x`, `12: const x` is prose, `12\tconst x`.
    /^\d+\s*[|│\t]/.test(text) ||
    // Statements and blocks.
    /[;{}]$/.test(text) ||
    /^[})\]]+[;,)]*$/.test(text) ||
    /^(import|export|const|let|var|function|class|interface|type|enum|return|def|async|await|public|private|protected|static|package|using|namespace|func|fn|impl|struct|#include|#!|@\w+\().*[=({:;>)]\s*$/.test(
      text,
    ) ||
    /^(import|from)\s+\S+.*\b(from|import)\b/.test(text) ||
    // `KEY=value`, as in an environment file.
    /^(export\s+)?[A-Z][A-Z0-9_]{2,}=\S*$/.test(text) ||
    // Markup.
    /^<\/?[A-Za-z][^>]*>/.test(text) ||
    // A comment.
    /^(\/\/|\/\*|\*\/)/.test(text)
  );
};

/** A line only a diff has. */
const diffStart = (line: string): boolean =>
  /^(diff --git |index [0-9a-f]{6,}\.\.|--- (a\/|\/dev\/null)|\+\+\+ (b\/|\/dev\/null)|@@ .*@@)/.test(
    line,
  );

/**
 * `text` with its code blocks, diffs and file contents taken out, and
 * whether anything was. What is unsure is taken out: a code block nobody
 * closed goes to the end.
 */
export function withoutContents(text: string): {
  readonly text: string;
  readonly removed: boolean;
} {
  let removed = false;
  const out = (): string => {
    removed = true;
    return `\n${leftOut}\n`;
  };
  // Blocks fenced with three or more ` or ~, or HTML's own.
  const unfenced = text
    .replaceAll("\r\n", "\n")
    .replace(
      /^[ \t>*+-]*(`{3,}|~{3,})[^\n]*(?:\n[\s\S]*?(?:^[ \t>]*\1[`~]*[ \t]*$|(?![\s\S]))|$)/gm,
      out,
    )
    .replace(/```[\s\S]*?(?:```|$)/g, out)
    .replace(/<(pre|code)\b[\s\S]*?(?:<\/\1>|$)/gi, out)
    // Code within a line is a name or two, or it is contents.
    .replace(/(`+)([^`\n]+)\1/g, (whole, _ticks, code: string) =>
      code.length <= 60 ? whole : out().trim(),
    );
  const lines = unfenced.split("\n");
  const kept: string[] = [];
  const leave = () => {
    removed = true;
    if (kept.at(-1) !== leftOut) {
      kept.push(leftOut);
    }
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    // A diff goes to the first line that is no part of one.
    if (diffStart(line)) {
      while (
        index + 1 < lines.length &&
        (/^[ +\-@\\]/.test(lines[index + 1] ?? "") ||
          diffStart(lines[index + 1] ?? ""))
      ) {
        index += 1;
      }
      leave();
      continue;
    }
    // An indented block after a blank line, as Markdown has code.
    const indented = (at: string | undefined) =>
      at !== undefined && /^( {4,}|\t)\S/.test(at);
    if (
      indented(line) &&
      !/^\s*([-*+]|\d+[.)])\s/.test(line) &&
      (kept.length === 0 || (kept.at(-1) ?? "").trim() === "")
    ) {
      while (indented(lines[index + 1])) {
        index += 1;
      }
      leave();
      continue;
    }
    // Two lines or more in a row of nothing but code, fenced by nobody.
    if (codeLine(line)) {
      let end = index;
      let code = 1;
      while (end + 1 < lines.length) {
        const next = lines[end + 1] ?? "";
        if (codeLine(next)) {
          code += 1;
        } else if (!(next.trim() === "" || /^\s{2,}\S/.test(next))) {
          break;
        }
        end += 1;
      }
      if (code >= 2) {
        index = end;
        leave();
        continue;
      }
    }
    kept.push(line);
  }
  return {
    text: kept
      .filter((line, index) => line !== leftOut || kept[index - 1] !== leftOut)
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    removed,
  };
}

/** `text` in pieces of at most `size`, at a blank line, a line or a word. */
export function pieces(text: string, size: number): string[] {
  const found: string[] = [];
  let rest = text.trim();
  while (rest.length > size) {
    const head = rest.slice(0, size);
    const at =
      [
        head.lastIndexOf("\n\n"),
        head.lastIndexOf("\n"),
        head.lastIndexOf(" "),
      ].find((place) => place > size / 2) ?? size;
    // Never between the halves of one character.
    const cut = /[\uD800-\uDBFF]$/.test(rest.slice(0, at)) ? at - 1 : at;
    found.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  return rest === "" ? found : [...found, rest];
}

/** The most messages one answer is sent as; the rest is in AI Office. */
const mostParts = 5;

/**
 * An answer as Telegram is sent it: its Floor's name first in every message
 * (FR-715), without contents, split to fit, with `link` last (FR-716).
 */
export function outsideParts(
  floorName: string | null,
  text: string,
  link: string | null,
  size: number = telegramTextLimit,
): string[] {
  const heading = floorName === null ? "" : `${floorName}\n`;
  const footing = link === null ? "" : `\n\nAI Office: ${link}`;
  const room = size - heading.length - footing.length;
  const all = pieces(withoutContents(text).text, room);
  const sent =
    all.length <= mostParts
      ? all
      : [
          ...all.slice(0, mostParts - 1),
          "The rest is in AI Office, as it is too long to send here.",
        ];
  return (sent.length === 0 ? [""] : sent).map(
    (part, index) =>
      `${heading}${part}${index === Math.max(0, sent.length - 1) ? footing : ""}`,
  );
}
