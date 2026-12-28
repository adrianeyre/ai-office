// The fixed rules of Brief Output (its PRD, FR-780 to FR-782; ADR 0045):
// what is kept of a long output, and what is said of the rest. No Model has
// a part in it, and no test framework has rules of its own.
//
// It never prints part of a word, or of a private key: AI Office's redactor
// knows a credential by its whole shape, so half of one would pass it.

/** Output of at most this is printed as it is; a Brief Output fits it too. */
export const mostLines = 200;
export const mostCharacters = 16_000;
const firstLines = 20;
const lastLines = 80;
/** The lines shown either side of an error, a failure or a warning. */
const around = 3;
/** The most shown of one line, by why it is shown. */
const width = { found: 500, around: 200 } as const;
/** What the first and last lines may take, which leaves room for the rest. */
const mostForEnds = 8_000;
const widthsForEnds = [500, 200, 120, 80] as const;

/** One line as it is shown: it may stand for several. */
interface Line {
  readonly text: string;
  /** The lines of the whole output it stands for. */
  readonly count: number;
}

const number = (value: number): string => value.toLocaleString("en-GB");
const lines = (count: number): string =>
  `${number(count)} ${count === 1 ? "line" : "lines"}`;

/* eslint-disable no-control-regex -- terminal codes are control characters */
const terminalCodes =
  /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[PX^_][^\u001b]*\u001b\\|(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]?|\u001b[ -/]*[0-~]?/g;
const otherControls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
/* eslint-enable no-control-regex */
/** What reorders or hides text on a screen. */
const hidden = /[\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/** A line without colours, and as its last redrawing left it. */
function clean(line: string): string {
  const plain = line.replace(terminalCodes, "");
  const redrawn = plain
    .split("\r")
    .filter((part) => part.trim() !== "")
    .at(-1);
  return (redrawn ?? "").replace(otherControls, "").replace(hidden, "");
}

const keyBegins = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const keyEnds = /-----END [A-Z0-9 ]*PRIVATE KEY-----/;
/** The most lines a private key is looked for the end of. */
const longestKey = 200;

/** How many lines from `at` are a private key's; 0 when none begins there. */
function keyLines(all: readonly string[], at: number): number {
  if (!keyBegins.test(all[at] ?? "")) {
    return 0;
  }
  for (let end = at; end < Math.min(all.length, at + longestKey); end += 1) {
    if (keyEnds.test(all[end] ?? "")) {
      return end - at + 1;
    }
  }
  // Never ended: what looks like its body goes with it.
  let end = at + 1;
  while (/^\W*[A-Za-z0-9+/=]{16,}\W*$/.test(all[end] ?? "")) {
    end += 1;
  }
  return end - at;
}

/** The output's lines, cleaned, with each repeated in a row given once. */
function linesOf(output: string): Line[] {
  const all = output
    .replace(/\r?\n$/, "")
    .split("\n")
    .map(clean);
  const found: Line[] = [];
  for (let at = 0; at < all.length;) {
    const ofKey = keyLines(all, at);
    if (ofKey > 0) {
      found.push({ text: "[brief: a private key, left out]", count: ofKey });
      at += ofKey;
      continue;
    }
    const text = all[at] ?? "";
    let count = 1;
    while (at + count < all.length && all[at + count] === text) {
      count += 1;
    }
    found.push({ text, count });
    at += count;
  }
  return found;
}

const failure =
  /(?:error|exception)s?\b|\bfail(?:s|ed|ing|ures?)?\b|\bfatal\b|\bpanic\b|\btraceback\b|\bnot ok\b|\bERR[!_]|\bcannot find\b|\bundefined reference\b|\bsegmentation fault\b|\bkilled\b|\bunhandled\b|^\s*[✗✘×✖✕❌●]|^E\s{2,}\S/i;
const warning = /\bwarn(?:ings?)?\b|\bdeprecated\b|^\s*⚠/i;
/** A test that passed may be named after an error. */
const passed = /^\s*(?:[✓√✔]|ok\b|PASS\b|--- PASS\b)|\bPASSED\b/;
/** "0 errors", "failed: 0". */
const none =
  /\b(?:0|no) (?:errors?|exceptions?|failures?|failed|failing|warnings?)\b|\b(?:errors?|failures?|failed|warnings?)\s*[:=]\s*0\b/gi;

/** Where `pattern` is in a line that speaks of something going wrong. */
function foundAt(pattern: RegExp, text: string): number {
  if (passed.test(text)) {
    return -1;
  }
  return text
    .replace(none, (nothing) => " ".repeat(nothing.length))
    .search(pattern);
}

/**
 * At most about `most` characters of a line, with what is at `at` among
 * them. It is cut only between words, and what follows a cut loses its
 * first two: `Bearer <token>` without its `Bearer` is not known for one.
 */
export function cut(text: string, most: number, at = 0): string {
  if (text.length <= most) {
    return text;
  }
  let start = Math.max(
    0,
    Math.min(at - Math.floor(most / 3), text.length - most),
  );
  let end = Math.min(text.length, start + most);
  if (start > 0) {
    const words = /^\S*\s+\S+\s+(?:\S+\s+)?/.exec(text.slice(start, end));
    start = words === null ? end : start + words[0].length;
  }
  if (end < text.length) {
    const space = text.slice(start, end + 1).search(/\s\S*$/);
    end = space === -1 ? start : start + space;
  }
  const left = (count: number) =>
    count === 0 ? "" : `[brief: ${number(count)} characters left out]`;
  return start >= end
    ? left(text.length)
    : [left(start), text.slice(start, end), left(text.length - end)]
        .filter((part) => part !== "")
        .join(" ");
}

/** Room taken by a note of a gap, or of a repeated line. */
const noteLength = 60;

/**
 * The Brief Output of `output`, whose whole is in `file`; undefined when it
 * is short enough to be printed as it is.
 */
export function shorten(output: string, file: string): string | undefined {
  const total = output.replace(/\r?\n$/, "").split("\n").length;
  if (total <= mostLines && output.length <= mostCharacters) {
    return undefined;
  }
  const all = linesOf(output);
  const failures: number[] = [];
  const warnings: number[] = [];
  const places = new Map<number, number>();
  for (const [index, { text }] of all.entries()) {
    const failed = foundAt(failure, text);
    const warned = failed === -1 ? foundAt(warning, text) : -1;
    if (failed !== -1) {
      failures.push(index);
      places.set(index, failed);
    } else if (warned !== -1) {
      warnings.push(index);
      places.set(index, warned);
    }
  }
  const shownAs = (index: number, most: number): string => {
    const line = all[index];
    if (line === undefined) {
      return "";
    }
    const text = cut(line.text, most, places.get(index));
    return line.count === 1 || text.startsWith("[brief: a private key")
      ? text
      : `${text} [brief: ${number(line.count)} times]`.trimStart();
  };

  /** Each line shown, by its place, as it is shown. */
  const shown = new Map<number, string>();
  const ends = [...all.keys()].filter(
    (index) => index < firstLines || index >= all.length - lastLines,
  );
  for (const most of widthsForEnds) {
    for (const index of ends) {
      shown.set(index, shownAs(index, most));
    }
    const taken = [...shown.values()].reduce(
      (sum, text) => sum + text.length + 1,
      0,
    );
    if (taken <= mostForEnds) {
      break;
    }
  }

  // Room for the notes on the gaps beside each, and for the end's.
  let characters =
    [...shown.values()].reduce((sum, text) => sum + text.length + 1, 0) +
    noteLength * 5 +
    file.length;
  let count = shown.size + 2;
  /** Shows these lines if they fit, all or none. */
  const add = (wanted: ReadonlyMap<number, number>): boolean => {
    const added = new Map<number, string>();
    let more = noteLength;
    for (const [index, most] of wanted) {
      const text = shownAs(index, most);
      const before = shown.get(index);
      if (before === undefined || before.length < text.length) {
        added.set(index, text);
        more +=
          text.length + 1 - (before === undefined ? 0 : before.length + 1);
      }
    }
    if (added.size === 0) {
      return true;
    }
    const newLines = [...added.keys()].filter((index) => !shown.has(index));
    const newCount = newLines.length === 0 ? 0 : newLines.length + 1;
    if (count + newCount > mostLines || characters + more > mostCharacters) {
      return false;
    }
    count += newCount;
    characters += more;
    for (const [index, text] of added) {
      shown.set(index, text);
    }
    return true;
  };
  // Errors before warnings, and earlier before later.
  for (const index of [...failures, ...warnings]) {
    const near = new Map<number, number>();
    for (let at = index - around; at <= index + around; at += 1) {
      if (at >= 0 && at < all.length) {
        near.set(at, places.has(at) ? width.found : width.around);
      }
    }
    if (!add(near)) {
      add(new Map([[index, width.found]]));
    }
  }

  const printed: string[] = [];
  let shownLines = 0;
  let gap = 0;
  const closeGap = () => {
    if (gap > 0) {
      printed.push(`[brief: ${lines(gap)} left out]`);
      gap = 0;
    }
  };
  for (const [index, { count: stands }] of all.entries()) {
    const text = shown.get(index);
    if (text === undefined) {
      gap += stands;
    } else {
      closeGap();
      printed.push(text);
      shownLines += 1;
    }
  }
  closeGap();
  const body = printed.join("\n");
  return `${body}\n${endNote({
    lines: total,
    characters: output.length,
    shownLines,
    shownCharacters: body.length,
    file,
  })}\n`;
}

/**
 * The last line of a Brief Output. AI Office reads it in the Agent's stream,
 * to say what was saved (`briefUses` in the orchestrator).
 */
const endNote = (of: {
  lines: number;
  characters: number;
  shownLines: number;
  shownCharacters: number;
  file: string;
}): string =>
  `[brief: ${number(of.lines)} lines, ${number(of.characters)} characters; ${number(of.shownLines)} lines, ${number(of.shownCharacters)} characters shown. The whole output is in ${of.file}]`;
