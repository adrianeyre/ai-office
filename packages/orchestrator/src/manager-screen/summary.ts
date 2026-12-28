import { createHash } from "node:crypto";

import type { Issue } from "@ai-office/github";
import {
  issuesInWords,
  plainLine,
  upkeepTaskWords,
  type ChoiceBlocked,
  type Forecast,
  type MergePolicy,
  type StartAnswers,
  type StartSummary,
} from "@ai-office/shared";

import type { PlanLeftOut } from "@ai-office/shared";

import type { AgentRecord } from "../agents/store.ts";

// What will happen, in plain words, before **Start** (Manager Screen PRD,
// FR-486): written by plain code from the Owner's answers and what AI Office
// knows, never by a Model. An issue's title is only ever a title in the list
// of issues, as one plain line; no sentence here quotes one, so a title that
// imitates a summary changes nothing the summary says. The digest names
// everything the Owner approves by pressing **Start**, the text of each
// issue included, so what changed since they read it is never started.

const ownerMerges =
  "Its pull requests wait for you to merge them, whatever this Floor's Merge Policy.";

/** What ticked issues' summary is made from. */
export interface TickedIssues {
  readonly issues: readonly Issue[];
  readonly leftOut: readonly PlanLeftOut[];
  readonly forecast: Forecast | null;
  readonly mergePolicy: MergePolicy;
  /** Those of them the Manager wrote for a chat request (ADR 0034). */
  readonly written: readonly number[];
  /** The coder the Owner named for them, or why that Agent cannot be. */
  readonly coder?:
    | {
        readonly agent: Pick<AgentRecord, "id" | "name" | "role">;
        readonly warnings: readonly string[];
      }
    | { readonly refused: string }
    | undefined;
}

/** Whether the pull requests of ticked issues wait for the Owner (FR-488). */
export function mergingWords(
  { issues, mergePolicy, written }: TickedIssues,
  onePullRequest: boolean,
): string {
  const one = onePullRequest || issues.length === 1;
  const waits = one
    ? "The pull request waits for you to merge it"
    : "Each pull request waits for you to merge it";
  if (mergePolicy === "send_to_me") {
    return `${waits}, as this Floor's Merge Policy says.`;
  }
  if (written.length > 0) {
    return `${waits}, because the Manager wrote ${issuesInWords(written)}.`;
  }
  return `${
    one ? "The pull request is" : "Each pull request is"
  } merged once its reviews and checks pass, as this Floor's Merge Policy says. Anything the Floor holds for you still waits for you.`;
}

const digestOf = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** The summary of `answers`; `ticked` for **Work on existing issues**. */
export function startSummary(
  answers: StartAnswers,
  blocked: ChoiceBlocked | null,
  ticked?: TickedIssues,
): StartSummary {
  const base = {
    choice: answers.choice,
    issues: [],
    pullRequests: null,
    forecast: null,
    merging: null,
    leftOut: [],
    blocked,
  } satisfies Partial<StartSummary>;
  const summary = ((): Omit<StartSummary, "digest"> => {
    switch (answers.choice) {
      case "build":
        return {
          ...base,
          headline: `The Manager writes the issues for this and starts work on them, ${
            answers.onePullRequest
              ? "in one pull request"
              : "with a pull request for each part"
          }. If something is not clear, it asks you one question first.`,
          pullRequests: answers.onePullRequest ? 1 : null,
          merging: ownerMerges,
        };
      case "bug":
        return {
          ...base,
          headline:
            "The Manager writes an issue for this bug and starts work on the fix. If something is not clear, it asks you one question first.",
          merging: ownerMerges,
        };
      case "idea":
        return {
          ...base,
          headline: {
            prd: `The Manager asks you a few questions, each with an answer it recommends, and writes ${answers.large ? "the PRDs for the effort" : "a PRD"} from your answers. You can then have its issues drafted.`,
            spec: "The Manager asks you a few questions in three steps: what is needed, the design, then the tasks. You approve each before the next, and end with a Spec and its issues.",
            issues:
              answers.documents.length === 1
                ? "The Manager reads the document, asks you what is not clear, and drafts its issues for you to check. Nothing is filed until you say so."
                : "The Manager reads the documents, asks you what is not clear, and drafts their issues for you to check. Nothing is filed until you say so.",
            clearer:
              "The Manager asks you a few questions, each with an answer it recommends, until the idea is clear. No work starts.",
          }[answers.result],
        };
      case "upkeep":
        return {
          ...base,
          headline:
            answers.task === "release"
              ? upkeepTaskWords("release").line
              : `${upkeepTaskWords(answers.task).title}: ${lowerFirst(upkeepTaskWords(answers.task).line)} What it finds is filed as issues for you to look at. No work starts.`,
        };
      case "existing": {
        const { issues, leftOut, forecast } = ticked ?? {
          issues: [],
          leftOut: [],
          forecast: null,
        };
        const numbers = issues.map(({ number }) => number);
        const coder = ticked?.coder;
        const named =
          coder === undefined || "refused" in coder ? undefined : coder;
        const pullRequests = answers.onePullRequest ? 1 : numbers.length;
        return {
          ...base,
          headline:
            numbers.length === 0
              ? "None of these issues can be worked now."
              : `Work on ${issuesInWords(numbers)}, ${
                  numbers.length === 1
                    ? "in a pull request"
                    : answers.onePullRequest
                      ? "in one pull request"
                      : "with a pull request for each"
                }.${
                  named === undefined
                    ? ""
                    : numbers.length === 1
                      ? ` ${plainLine(named.agent.name, 80)} works on it, and it waits if ${plainLine(named.agent.name, 80)} is busy.`
                      : ` ${plainLine(named.agent.name, 80)} works on them, one at a time.`
                }`,
          issues: issues.map(({ number, title }) => ({
            issue: number,
            title: plainLine(title),
          })),
          pullRequests: Math.max(1, pullRequests),
          forecast,
          merging:
            ticked === undefined || numbers.length === 0
              ? null
              : mergingWords(ticked, answers.onePullRequest),
          leftOut: leftOut.map(({ issue, reason }) => ({ issue, reason })),
          ...(named === undefined
            ? {}
            : {
                agent: {
                  id: named.agent.id,
                  name: named.agent.name,
                  warnings: [...named.warnings],
                },
              }),
          blocked:
            blocked ??
            (coder !== undefined && "refused" in coder
              ? { reason: coder.refused, fix: null }
              : null) ??
            (numbers.length === 0
              ? {
                  reason:
                    "None of these issues can be worked now: tick others.",
                  fix: null,
                }
              : null),
        };
      }
    }
  })();
  return {
    ...summary,
    // The Forecast changes by itself, and approves nothing.
    digest: digestOf({
      answers,
      ...summary,
      forecast: null,
      texts: (ticked?.issues ?? []).map(({ number, title, body }) => [
        number,
        title,
        body,
      ]),
    }),
  };
}

const lowerFirst = (text: string): string =>
  `${text.slice(0, 1).toLowerCase()}${text.slice(1)}`;

/** The summary's sentences, as the approval records them. */
export const summaryInWords = (summary: StartSummary): string =>
  [
    summary.headline,
    summary.merging,
    ...(summary.leftOut.length === 0
      ? []
      : [
          `Left out: ${issuesInWords(summary.leftOut.map(({ issue }) => issue))}.`,
        ]),
  ]
    .filter((part) => part !== null)
    .join(" ")
    .slice(0, 1000);
