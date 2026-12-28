import type { BriefOutputTotals } from "@ai-office/shared";

import { throughBrief } from "./prompt.ts";

// What Brief Output saved in one run (its PRD, FR-786), read from the lines
// each agent tool streams: Claude Code's, Codex's and opencode's. What a
// command prints is not trusted, so a figure it gives is taken within
// bounds, and only from the last line of a command run through `brief`.

export type BriefUses = Omit<BriefOutputTotals, "since">;

/**
 * About the most of one output an agent tool gives its Model, whatever a
 * command printed: Claude Code's limit. More than that was never at stake.
 */
export const mostGiven = 30_000;
/** About how many characters a token is. */
const charactersPerToken = 4;

/** One tool call an Agent made, or what came back from one. */
export interface Seen {
  /** What says which call an output is of, where they come apart. */
  readonly id?: string;
  /** The shell command it ran, if it ran one. */
  readonly command?: string;
  /** All it was asked, as text. */
  readonly asked?: string;
  readonly output?: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/** A tool result's text, whether a string or blocks of it. */
const resultText = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((block: unknown) =>
            isObject(block) ? (text(block["text"]) ?? "") : "",
          )
          .join("\n")
      : "";

const withDefined = (seen: {
  [Key in keyof Seen]: Seen[Key] | undefined;
}): Seen =>
  Object.fromEntries(
    Object.entries(seen).filter(([, value]) => value !== undefined),
  );

/** The tool calls and outputs in one line of an agent tool's stream. */
export function seenIn(line: string): Seen[] {
  if (!line.startsWith("{")) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  if (!isObject(parsed)) {
    return [];
  }
  // Codex: `item.completed` has the command and its output together.
  const item = parsed["item"];
  if (parsed["type"] === "item.completed" && isObject(item)) {
    return item["type"] === "command_execution"
      ? [
          withDefined({
            command: text(item["command"]),
            asked: text(item["command"]),
            output: text(item["aggregated_output"]) ?? "",
          }),
        ]
      : [];
  }
  // opencode: so has a finished `tool_use`.
  const part = parsed["part"];
  if (parsed["type"] === "tool_use" && isObject(part)) {
    const state = part["state"];
    const input = isObject(state) ? state["input"] : undefined;
    return isObject(state) && isObject(input)
      ? [
          withDefined({
            command: text(input["command"]),
            asked: JSON.stringify(input),
            output: text(state["output"]) ?? "",
          }),
        ]
      : [];
  }
  // Claude Code: the call in one line, and its result in a later one.
  const message = parsed["message"];
  const content = isObject(message) ? message["content"] : undefined;
  return Array.isArray(content)
    ? content.flatMap((block: unknown): Seen[] => {
        if (!isObject(block)) {
          return [];
        }
        const input = block["input"];
        if (block["type"] === "tool_use" && isObject(input)) {
          return [
            withDefined({
              id: text(block["id"]),
              command: text(input["command"]),
              asked: JSON.stringify(input),
            }),
          ];
        }
        return block["type"] === "tool_result"
          ? [
              withDefined({
                id: text(block["tool_use_id"]),
                output: resultText(block["content"]),
              }),
            ]
          : [];
      })
    : [];
}

/** `brief`'s last line (docker/brief/shorten.ts). */
const endNote =
  /\[brief: [\d,]{1,20} lines?, ([\d,]{1,20}) characters; [\d,]{1,20} lines?, ([\d,]{1,20}) characters shown\. The whole output is in (\/tmp\/brief-\w{6})\/output\.txt\]\s*$/;
const numberIn = (written: string | undefined): number =>
  Number((written ?? "").replaceAll(",", ""));

/**
 * What a command line runs, without a folder it moves to first or what is
 * done with its output.
 */
export const bareCommand = (line: string): string =>
  line
    // Codex's own shell around each.
    .replace(/^\S*sh -l?c (['"])([\s\S]*)\1$/, "$2")
    .trim()
    .replace(/^cd [^;&|\n]+(?:&&|;)\s*/, "")
    // The first pipe on, but not `||`.
    .replace(/(?<!\|)\|(?!\|)[\s\S]*$/, "")
    // Where its output goes. No repeat inside a repeat: Agents write these.
    .replaceAll(/\s\d?>{1,2}&?\s?[^\s>]+/g, "")
    .trim();

/** Without quotes, which each shell around a command writes its own way. */
const unquoted = (line: string): string => line.replaceAll(/['"\\]/g, "");

/** Watches one run for what Brief Output did in it. */
export function watchBrief(commands: readonly string[]) {
  const uses = { shortened: 0, tokensSaved: 0, opened: 0, runAgain: 0 };
  /** The commands of calls whose results are still to come, by id. */
  const waiting = new Map<string, string>();
  const folders = new Set<string>();
  /** The Floor's commands that have been run through `brief`. */
  const run = new Set<string>();
  return {
    /** Reads one line of the agent tool's stream. */
    read: (line: string): void => {
      for (const { id, command, asked, output } of seenIn(line)) {
        if (asked !== undefined) {
          if ([...folders].some((folder) => asked.includes(folder))) {
            uses.opened += 1;
          }
        }
        if (command !== undefined) {
          const bare = bareCommand(command);
          for (const each of commands) {
            if (bare === bareCommand(each) && run.has(each)) {
              uses.runAgain += 1;
            } else if (
              unquoted(command).includes(unquoted(throughBrief(each))) ||
              unquoted(command).includes(`brief ${unquoted(each)}`)
            ) {
              run.add(each);
            }
          }
          if (id !== undefined) {
            waiting.set(id, command);
          }
        }
        if (output === undefined) {
          continue;
        }
        const ran = command ?? (id === undefined ? "" : waiting.get(id)) ?? "";
        if (id !== undefined) {
          waiting.delete(id);
        }
        const note = /\bbrief\b/.test(ran) ? endNote.exec(output) : null;
        const folder = note?.[3];
        if (note === null || folder === undefined || folders.has(folder)) {
          continue;
        }
        folders.add(folder);
        const whole = Math.min(numberIn(note[1]), mostGiven);
        uses.shortened += 1;
        uses.tokensSaved += Math.max(
          0,
          Math.round((whole - numberIn(note[2])) / charactersPerToken),
        );
      }
    },
    uses: (): BriefUses => ({ ...uses }),
  };
}
