import {
  maxCommandIssues,
  maxIssueNumber,
  type ManagerCommand,
} from "@ai-office/shared";

// The Manager chat's commands (PRD FR-24), read in plain code before
// anything reaches a model: "complete issues 1 to 5", "skip 4", "move 5
// up", "stop" (ADR 0012), "pause", "resume" and "status" (or "report",
// "status report": the Manager's status report, FR-23). Issue lists take ranges ("1 to 5", "1-5",
// "1 through 5") and lists ("1, 3 and 4", "1 3 4", "#1 & #3"). "complete"
// may end "in one PR" ("in one pull request", "as one PR", "in a single
// PR"): the Batch's issues then go in one pull request (ADR 0010). A message
// made only of a command's words and numbers is a command: read, it says
// what it understood; misspelt ("compleet issues 1 to 5"), or with a list
// it cannot read ("complete issues 5 to 1"), it is refused with a hint,
// and no model sees it. Anything else is a message for the Manager's
// Model.
//
// "release", alone or with the Floor's or its repository's name (Releases
// PRD, FR-309), asks for a release to be proposed; another repository's
// name is refused, saying what to type.
//
// A request in the Owner's own words is read here too, for what plain code
// holds it to (ADR 0012): the issue numbers it names (`typedIssues`), which
// the Manager may never drop, and whether it asks for one pull request
// (`asksForOnePullRequest`).

/** How the chat reads one of the Owner's messages. */
export type CommandReading =
  /** A command, and what was understood, in words. */
  | {
      readonly kind: "command";
      readonly command: ManagerCommand;
      readonly understood: string;
    }
  /** Shaped like a command, but not one it can carry out: what to type. */
  | { readonly kind: "refused"; readonly hint: string }
  /** Not a command: for the Manager's Model. */
  | { readonly kind: "message" };

const verbs = [
  "complete",
  "skip",
  "move",
  "stop",
  "pause",
  "resume",
  "status",
  "report",
] as const;
type Verb = (typeof verbs)[number];

/** Words a command may hold besides its verb and issue numbers. */
const commandWords = new Set([
  "issue",
  "issues",
  "to",
  "through",
  "thru",
  "and",
  "up",
  "down",
  "status",
  "report",
]);

/** Words a typo is corrected to: long enough to tell apart. */
const correctable = [...verbs, "issue", "issues", "through", "down"];

const rangeWords = new Set(["to", "through", "thru", "-"]);
const listSeparators = new Set([",", "and", "&"]);

const usage: Record<Verb, string> = {
  complete:
    'Say which issues, such as "complete issues 1 to 5" or "complete issues 1, 3 and 4"; end it "in one PR" to have them all in one pull request.',
  skip: 'Say which issues to skip, such as "skip 4" or "skip 4 and 6".',
  move: 'Say which issue and which way, such as "move 5 up" or "move 5 down".',
  stop: '"stop" calls off the Batch your latest request started, so it takes nothing after it: type "stop" on its own, or "skip 4" to drop one issue.',
  pause:
    '"pause" pauses the whole Floor, so it takes nothing after it: type "pause" on its own.',
  resume:
    '"resume" resumes the whole Floor, so it takes nothing after it: type "resume" on its own.',
  status:
    '"status" reports on the whole Floor, so it takes nothing after it: type "status" on its own.',
  report:
    '"report" reports on the whole Floor, so it takes nothing after it: type "report" on its own.',
};

interface Token {
  readonly text: string;
  readonly index: number;
}

const isVerb = (word: string): word is Verb =>
  (verbs as readonly string[]).includes(word);

const issueToken = /^#?\d+$/;
const wordToken = /^[a-z]+$/;

/** "in one PR" and its kin, ending a "complete" command (ADR 0010). */
const onePullRequestEnding =
  /\s+(?:in|as)\s+(?:one|a\s+single)\s+(?:pr|pull\s+request)$/;

/**
 * "in one PR", "as one pull request", "in a single PR" anywhere in the
 * Owner's words: a request that asks for one pull request (ADR 0010).
 */
const onePullRequestWords =
  /\b(?:in|as|into)\s+(?:one|a\s+single|a\s+single\s+one|just\s+one)\s+(?:pr|pull\s+request)\b/;

/** Where "in one PR" goes, for a command it does not end. */
const onePullRequestHint =
  '"in one PR" goes only with "complete", such as "complete issues 1 to 5 in one PR".';

/** Lower case, dashes as `-`, without trailing full stops or "please". */
function normalise(text: string): string {
  return text
    .toLowerCase()
    .replaceAll(/[‐-―−]/g, "-")
    .trim()
    .replace(/[.!]+$/, "")
    .trim()
    .replace(/^please\s+/, "")
    .replace(/[\s,]+please$/, "")
    .trim();
}

const tokenise = (text: string): Token[] =>
  [...text.matchAll(/#?\d+|[a-z]+|[,&-]|\S/g)].map((match) => ({
    text: match[0],
    index: match.index,
  }));

/** Whether every token could belong to a command. */
const commandShaped = (tokens: readonly string[]): boolean =>
  tokens.every(
    (token) =>
      issueToken.test(token) ||
      commandWords.has(token) ||
      listSeparators.has(token) ||
      token === "-",
  );

/** `#1, #2 and #3`. */
export function issueList(issues: readonly number[]): string {
  const named = issues.map((issue) => `#${String(issue)}`);
  return named.length <= 1
    ? named.join("")
    : `${named.slice(0, -1).join(", ")} and ${named.at(-1) ?? ""}`;
}

type Parsed =
  | { readonly kind: "issues"; readonly issues: number[] }
  | { readonly kind: "invalid"; readonly hint: string };

/** An issue number, or why it is not one. */
function issueNumber(token: string): number | string {
  const issue = Number(token.replace(/^#/, ""));
  if (issue === 0) {
    return "Issue numbers start at 1.";
  }
  if (!Number.isSafeInteger(issue) || issue > maxIssueNumber) {
    return `${token} is not an issue number.`;
  }
  return issue;
}

/** "1 to 5, 7 and #9": the issues, in the order given, each once. */
function parseIssues(tokens: readonly string[], verb: Verb): Parsed {
  const issues: number[] = [];
  const invalid = (hint: string): Parsed => ({ kind: "invalid", hint });
  let index = 0;
  const next = (): string | undefined => tokens[index];
  while (index < tokens.length) {
    const first = next() ?? "";
    if (!issueToken.test(first)) {
      return invalid(usage[verb]);
    }
    const from = issueNumber(first);
    if (typeof from === "string") {
      return invalid(from);
    }
    index += 1;
    let to = from;
    if (rangeWords.has(next() ?? "")) {
      index += 1;
      const last = next() ?? "";
      if (!issueToken.test(last)) {
        return invalid(usage[verb]);
      }
      const end = issueNumber(last);
      if (typeof end === "string") {
        return invalid(end);
      }
      if (end < from) {
        return invalid(
          `A range goes from the lower number to the higher, such as "${verb} issues ${String(end)} to ${String(from)}".`,
        );
      }
      if (end - from + 1 > maxCommandIssues) {
        return invalid(
          `One command can name at most ${String(maxCommandIssues)} issues; ${String(from)} to ${String(end)} is ${String(end - from + 1)}.`,
        );
      }
      index += 1;
      to = end;
    }
    for (let issue = from; issue <= to; issue += 1) {
      if (!issues.includes(issue)) {
        issues.push(issue);
      }
    }
    if (issues.length > maxCommandIssues) {
      return invalid(
        `One command can name at most ${String(maxCommandIssues)} issues.`,
      );
    }
    // Separators between items: ",", "and", "&", ", and", or none.
    while (listSeparators.has(next() ?? "")) {
      index += 1;
      if (index === tokens.length) {
        return invalid(usage[verb]);
      }
    }
  }
  return issues.length === 0
    ? invalid(usage[verb])
    : { kind: "issues", issues };
}

/** Reads `tokens` as a command, or says why the command is refused. */
function parse(tokens: readonly string[]): CommandReading {
  const [verb, ...rest] = tokens;
  if (verb === undefined || !isVerb(verb) || !commandShaped(rest)) {
    return { kind: "message" };
  }
  const refused = (hint: string): CommandReading => ({
    kind: "refused",
    hint,
  });
  const command = (command: ManagerCommand): CommandReading => ({
    kind: "command",
    command,
    understood: describeCommand(command),
  });
  const args =
    rest[0] === "issue" || rest[0] === "issues" ? rest.slice(1) : rest;
  switch (verb) {
    case "pause":
    case "resume":
    case "stop":
      return rest.length === 0 ? command({ kind: verb }) : refused(usage[verb]);
    // "status", "report" and "status report" are one command.
    case "status":
    case "report":
      return rest.length === 0 ||
        (verb === "status" && rest.length === 1 && rest[0] === "report")
        ? command({ kind: "report" })
        : refused(usage[verb]);
    case "complete":
    case "skip": {
      const parsed = parseIssues(args, verb);
      return parsed.kind === "invalid"
        ? refused(parsed.hint)
        : command({ kind: verb, issues: parsed.issues });
    }
    case "move": {
      const [issue, direction, ...extra] = args;
      if (
        issue === undefined ||
        !issueToken.test(issue) ||
        (direction !== "up" && direction !== "down") ||
        extra.length > 0
      ) {
        return refused(usage.move);
      }
      const number = issueNumber(issue);
      return typeof number === "string"
        ? refused(number)
        : command({ kind: "move", issue: number, direction });
    }
  }
}

/**
 * The edit distance between two words, counting a swap of neighbouring
 * letters as one edit (optimal string alignment).
 */
export function editDistance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) =>
      i === 0 ? j : j === 0 ? i : 0,
    ),
  );
  const at = (i: number, j: number): number => rows[i]?.[j] ?? 0;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(
        at(i - 1, j) + 1,
        at(i, j - 1) + 1,
        at(i - 1, j - 1) + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, at(i - 2, j - 2) + 1);
      }
      const row = rows[i];
      if (row !== undefined) {
        row[j] = best;
      }
    }
  }
  return at(a.length, b.length);
}

/** The command word `word` is likely a typo of, if any. */
function correction(word: string): string | undefined {
  if (
    !wordToken.test(word) ||
    word.length < 3 ||
    isVerb(word) ||
    commandWords.has(word)
  ) {
    return undefined;
  }
  const allowed = word.length >= 6 ? 2 : 1;
  let best: { word: string; distance: number } | undefined;
  for (const candidate of correctable) {
    const distance = editDistance(word, candidate);
    if (
      distance <= allowed &&
      (best === undefined || distance < best.distance)
    ) {
      best = { word: candidate, distance };
    }
  }
  return best?.word;
}

/** What a command says it understood. */
export function describeCommand(command: ManagerCommand): string {
  const issues = (verb: string, list: readonly number[]): string =>
    list.length === 1
      ? `${verb} issue ${issueList(list)}`
      : `${verb} ${String(list.length)} issues: ${issueList(list)}`;
  switch (command.kind) {
    case "complete":
      return `Understood: ${issues("complete", command.issues)}${
        command.onePullRequest === true ? ", in one pull request" : ""
      }.`;
    case "skip":
      return `Understood: ${issues("skip", command.issues)}.`;
    case "move":
      return `Understood: move issue #${String(command.issue)} ${command.direction} one place.`;
    case "stop":
      return "Understood: stop the Batch your latest request started.";
    case "pause":
      return "Understood: pause this Floor's work.";
    case "resume":
      return "Understood: resume this Floor's work.";
    case "report":
      return "Understood: a status report on this Floor.";
    case "release":
      return "Understood: propose a release of this Floor's repository.";
  }
}

/**
 * Reads normalised text as a command: one ending "in one PR" is read
 * without it, and must then be "complete".
 */
function read(text: string): CommandReading {
  const words = (from: string) =>
    tokenise(from).map(({ text: token }) => token);
  const ending = onePullRequestEnding.exec(text);
  if (ending === null) {
    return parse(words(text));
  }
  const before = words(text.slice(0, ending.index));
  const reading = parse(before);
  if (reading.kind === "message") {
    return reading;
  }
  // "complete" with a list it cannot read says what is wrong with that.
  if (reading.kind === "refused" && before[0] === "complete") {
    return reading;
  }
  if (reading.kind === "command" && reading.command.kind === "complete") {
    const command: ManagerCommand = {
      ...reading.command,
      onePullRequest: true,
    };
    return { kind: "command", command, understood: describeCommand(command) };
  }
  return { kind: "refused", hint: onePullRequestHint };
}

/** What a command may call the Floor it is typed on. */
export interface CommandFloor {
  readonly name: string;
  /** `owner/name`. */
  readonly repository: string;
}

/** `"web-shop"` or `` `web-shop` `` without its quotes. */
const unquote = (text: string): string =>
  /^(["'`“‘])(.+)["'`”’]$/.exec(text)?.[2]?.trim() ?? text;

/** `web-shop` or `adrianeyre/web-shop`: one word, as a repository's name is. */
const repositoryShaped = /^[\w.-]+(?:\/[\w.-]+)?$/;

/**
 * "release", or "release" and the Floor's name or its repository's, with
 * or without its owner (FR-309); undefined for a message that is neither
 * that nor "release" and one other word, which is taken for another
 * repository's name.
 */
function readRelease(
  normalised: string,
  floor: CommandFloor | undefined,
): CommandReading | undefined {
  const [, verb = "", rest = ""] =
    /^([a-z]+)(?:\s+(.+))?$/.exec(normalised) ?? [];
  // One letter wrong, missing, extra or swapped is a typo.
  if (editDistance(verb, "release") > 1) {
    return undefined;
  }
  const named = unquote(rest);
  const repository = floor?.repository.toLowerCase() ?? "";
  const known =
    named === "" ||
    [
      floor === undefined ? "" : normalise(floor.name),
      repository,
      repository.split("/")[1] ?? "",
    ].includes(named);
  if (known) {
    const command: ManagerCommand = { kind: "release" };
    return verb === "release"
      ? { kind: "command", command, understood: describeCommand(command) }
      : {
          kind: "refused",
          hint: 'I did not understand that. Did you mean "release"?',
        };
  }
  return verb === "release" && repositoryShaped.test(named)
    ? {
        kind: "refused",
        hint: `${
          floor === undefined
            ? "A release is of this Floor's repository"
            : `This Floor releases ${floor.repository} only`
        }: type "release" on its own, or ask on the Floor of the repository you mean.`,
      }
    : undefined;
}

/**
 * Reads one of the Owner's messages, typed on `floor`: a command, a
 * refused one, or neither.
 */
export function readManagerCommand(
  text: string,
  floor?: CommandFloor,
): CommandReading {
  const normalised = normalise(text);
  const release = readRelease(normalised, floor);
  if (release !== undefined) {
    return release;
  }
  const tokens = tokenise(normalised);
  const reading = read(normalised);
  if (reading.kind !== "message") {
    return reading;
  }
  // A typo: corrected, would it be a command?
  let corrected = "";
  let from = 0;
  let changed = false;
  for (const token of tokens) {
    const fixed = correction(token.text);
    corrected += normalised.slice(from, token.index) + (fixed ?? token.text);
    from = token.index + token.text.length;
    changed ||= fixed !== undefined;
  }
  corrected += normalised.slice(from);
  if (!changed) {
    return reading;
  }
  const guess = read(corrected);
  switch (guess.kind) {
    case "message":
      return reading;
    case "command":
      return {
        kind: "refused",
        hint: `I did not understand that. Did you mean "${corrected}"?`,
      };
    case "refused":
      return {
        kind: "refused",
        hint: `I did not understand that. Did you mean "${corrected}"? ${guess.hint}`,
      };
  }
}

/**
 * Whether the Owner's words ask for one pull request, as "complete … in one
 * PR" does: "in one PR", "as one pull request", "in a single PR" (ADR
 * 0010, ADR 0012).
 */
export const asksForOnePullRequest = (text: string): boolean => {
  const normalised = normalise(text);
  const asked = onePullRequestWords.exec(normalised);
  return (
    asked !== null && !refusedJustBefore.test(normalised.slice(0, asked.index))
  );
};

/**
 * "don't put them", "not", "rather than": words that, a few words before
 * "in one PR", turn it into a refusal of one pull request. With no Plan to
 * approve, reading "don't put them in one PR" as asking for one would
 * quietly put every issue on one branch, one after another.
 */
const refusedJustBefore =
  /\b(?:not|don['’]?t|dont|never|no|without|rather\s+than|instead\s+of)\b(?:\s+\S+){0,4}\s*$/;

/** Words that make the numbers after them issue numbers. */
const issueWords = new Set(["issue", "issues"]);
/** Words that make the number after them a pull request's. */
const pullRequestWords = new Set(["pr", "request"]);

/**
 * The issue numbers the Owner typed in their own words, in the order
 * typed, each once (ADR 0012): `#12`, and numbers after "issue" or
 * "issues", with the ranges and lists commands take ("issues 1 to 10",
 * "issues 1-10", "issues 1 through 10", "issues 1, 3 and 4", "#1 & #3"), or the issues of
 * a "complete" command.
 * A bare number with neither, such as "30 seconds", is not one; nor is a
 * number after "PR" or "pull request". A range or list that cannot be read is left out, for
 * the Manager's reading to stand.
 */
export function typedIssues(text: string): number[] {
  // "complete 1 to 5", word for word as the command reads it.
  const reading = readManagerCommand(text);
  if (reading.kind === "command" && reading.command.kind === "complete") {
    return [...reading.command.issues];
  }
  const tokens = tokenise(normalise(text)).map(({ text: token }) => token);
  const found: number[] = [];
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index] ?? "";
    const before = tokens[index - 1] ?? "";
    const named =
      token.startsWith("#") ||
      (issueWords.has(before) && issueToken.test(token));
    if (!issueToken.test(token) || !named || pullRequestWords.has(before)) {
      index += 1;
      continue;
    }
    // The longest run of numbers, ranges and separators from here.
    let end = index;
    while (
      end < tokens.length &&
      (issueToken.test(tokens[end] ?? "") ||
        rangeWords.has(tokens[end] ?? "") ||
        listSeparators.has(tokens[end] ?? ""))
    ) {
      end += 1;
    }
    let run = tokens.slice(index, end);
    while (run.length > 0 && !issueToken.test(run.at(-1) ?? "")) {
      run = run.slice(0, -1);
    }
    const parsed = parseIssues(run, "complete");
    if (parsed.kind === "issues") {
      for (const issue of parsed.issues) {
        if (!found.includes(issue)) {
          found.push(issue);
        }
      }
    }
    index = Math.max(end, index + 1);
  }
  return found;
}
