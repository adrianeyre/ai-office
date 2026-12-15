import {
  unprovenReasonText,
  type Proof,
  type ProofResult,
} from "@ai-office/shared";

import type { Rebase } from "../git/publish.ts";
import { withoutProposals } from "../memory/memory.ts";
import type { HandoffSummary, VerdictRecord } from "./store.ts";

// Handoffs in the Review Loop (PRD FR-26, FR-27): each carries a short
// structured summary (what changed, what to check, known risks), never a
// transcript. The coder writes its own at the end of its run, in a
// `<handoff>` block; whatever it leaves out is filled in from its commits.
// The reviewers' is written from their verdicts. Entries proposed for the
// repository's memory, between `<memory>` markers in the block, and a
// Guideline it proposes, in a `<guideline>` block, are not part of the
// summary (`proposedMemory` and `proposedGuideline` read them).

/** The longest each part of a summary may be. */
export const maxHandoffPart = 2000;

const part = (text: string): string => {
  const trimmed = text.trim();
  return trimmed.length <= maxHandoffPart
    ? trimmed
    : `${trimmed.slice(0, maxHandoffPart - 1)}…`;
};

const labels = { changed: "changed", check: "check", risks: "risks" } as const;

/**
 * The parts of the last `<handoff>` block in an Agent's text, each from a
 * `Changed:`, `Check:` or `Risks:` line to the next, leaving out its
 * `<memory>` and `<guideline>` blocks.
 */
export function parseHandoff(text: string | null): Partial<HandoffSummary> {
  const blocks = [...(text ?? "").matchAll(/<handoff>([\s\S]*?)<\/handoff>/gi)];
  const last = blocks.at(-1)?.[1];
  const block = last === undefined ? undefined : withoutProposals(last);
  if (block === undefined) {
    return {};
  }
  const found: Partial<Record<keyof HandoffSummary, string>> = {};
  let current: keyof HandoffSummary | undefined;
  for (const line of block.split("\n")) {
    const start = /^\s*[-*]?\s*(changed|check|risks)\s*:\s*(.*)$/i.exec(line);
    if (start !== null) {
      current = labels[start[1]?.toLowerCase() as keyof typeof labels];
      found[current] = start[2] ?? "";
    } else if (current !== undefined) {
      found[current] = `${found[current] ?? ""}\n${line}`;
    }
  }
  return Object.fromEntries(
    Object.entries(found)
      .map(([key, value]) => [key, part(value)])
      .filter(([, value]) => value !== ""),
  ) as Partial<HandoffSummary>;
}

/** A blocking comment, with the reviewer who made it. */
export interface BlockingComment {
  readonly reviewer: string;
  readonly path: string;
  readonly line: number;
  readonly body: string;
  /** Its Proof, on a Floor that requires Proofs (FR-152). */
  readonly proof?: Proof;
  /** What its Proof showed, with its output, masked and cut. */
  readonly proofResult?: ProofResult;
}

/** The blocking comments of a round's verdicts, in order. */
export const blockingComments = (
  verdicts: readonly VerdictRecord[],
  nameOf: (agentId: string) => string,
): BlockingComment[] =>
  verdicts.flatMap(({ agentId, verdict }) =>
    verdict.comments
      .filter(({ severity }) => severity === "blocking")
      .map(({ path, line, body, proof, proofResult }) => ({
        reviewer: nameOf(agentId),
        path,
        line,
        body,
        ...(proof === undefined ? {} : { proof }),
        ...(proofResult === undefined ? {} : { proofResult }),
      })),
  );

/**
 * One blocking comment on one line; one on no line, or no file (the
 * Owner's, written on the pull request as a whole), says only where it
 * is, and whose.
 */
export const describeComment = (comment: BlockingComment): string =>
  comment.path === ""
    ? `From ${comment.reviewer}: ${comment.body}`
    : comment.line > 0
      ? `${comment.path} line ${String(comment.line)} (${comment.reviewer}): ${comment.body}`
      : `${comment.path} (${comment.reviewer}): ${comment.body}`;

/** A Proof in a line: what it ran or cites. */
export const describeProof = (proof: Proof): string =>
  proof.kind === "command"
    ? `the command \`${proof.command}\`, whose output shows "${proof.expected}"`
    : proof.kind === "test"
      ? `the test ${proof.path}, run with \`${proof.command}\`, whose output shows "${proof.expected}"`
      : proof.guideline !== undefined
        ? `the Guideline "${proof.guideline}": "${proof.quote}"`
        : `Acceptance Criterion ${proof.criterion ?? ""}: "${proof.quote}"`;

/**
 * A blocking comment's Proof and what it showed, for the coder fixing it
 * (FR-158): the command or citation, its output, and a Test Proof's test,
 * offered to add to the branch.
 */
export function proofLines(comment: BlockingComment): string[] {
  const { proof, proofResult } = comment;
  if (proof === undefined) {
    return [];
  }
  return [
    `Proof: ${describeProof(proof)}.`,
    ...(proofResult === undefined || proofResult.output.trim() === ""
      ? []
      : ["Its output:", proofResult.output.trim()]),
    ...(proof.kind === "test"
      ? [
          `The reviewer's test, which shows the failure: you may add it to the branch as ${proof.path}, so it passes once the fix is in.`,
          proof.content.trim(),
        ]
      : []),
  ];
}

const names = (list: readonly string[]): string =>
  list.length <= 1
    ? (list[0] ?? "")
    : `${list.slice(0, -1).join(", ")} and ${list.at(-1) ?? ""}`;

/** The coder's Handoff to the reviewers: its own words, or its commits'. */
export function coderHandoff(input: {
  /** The coder's last text, with its `<handoff>` block if it wrote one. */
  readonly text: string | null;
  /** The subjects of the commits it made. */
  readonly subjects: readonly string[];
  readonly issue: { readonly number: number; readonly title: string };
  /** The blocking comments it was asked to fix, on a later round. */
  readonly fixing: readonly BlockingComment[];
  /** What QA found failing, when it was fixing that instead. */
  readonly fixingQa?: string;
  /** What the designer asked to change, when it was making that instead. */
  readonly fixingDesign?: string;
  /** What rebasing it onto the default branch did, before review. */
  readonly rebase?: Rebase;
}): HandoffSummary {
  const own = parseHandoff(input.text);
  const { rebase } = input;
  const conflict =
    rebase?.outcome === "conflict"
      ? `It could not be rebased onto ${rebase.onto}, which has changed since the work began: ${rebase.files.join(", ")} conflict. It is reviewed as it is, and needs ${rebase.onto} merged in before it can merge.`
      : undefined;
  const commits = input.subjects.filter((subject) => subject !== "");
  return {
    changed:
      own.changed ??
      part(
        `${String(commits.length)} new ${commits.length === 1 ? "commit" : "commits"}${
          commits.length === 0 ? "." : `: ${commits.join("; ")}.`
        }`,
      ),
    check:
      own.check ??
      part(
        input.fixing.length > 0
          ? `That these blocking comments are fixed: ${input.fixing.map(describeComment).join("; ")}`
          : input.fixingQa !== undefined
            ? `That what QA found failing is fixed: ${input.fixingQa}`
            : input.fixingDesign !== undefined
              ? `That the design changes the designer asked for are made: ${input.fixingDesign}`
              : `That it does what #${String(input.issue.number)} asks: ${input.issue.title}`,
      ),
    risks:
      conflict === undefined
        ? (own.risks ?? "None reported.")
        : part(own.risks === undefined ? conflict : `${conflict} ${own.risks}`),
  };
}

/** The reviewers' Handoff back to the coder, after a round with blocking comments. */
export function reviewersHandoff(input: {
  /** The rounds so far that count toward the Round Cap. */
  readonly round: number;
  readonly roundCap: number;
  readonly verdicts: readonly VerdictRecord[];
  readonly nameOf: (agentId: string) => string;
  /**
   * Whether the round was the Owner's (Steering work in flight PRD,
   * FR-185), which counts toward no Round Cap.
   */
  readonly ownerRound?: boolean;
}): HandoffSummary {
  const { round, roundCap, verdicts, nameOf } = input;
  const by = (kind: "approve" | "changes_requested") =>
    verdicts
      .filter(({ verdict }) => verdict.verdict === kind)
      .map(({ agentId }) => nameOf(agentId));
  const approvers = by("approve");
  const blocking = blockingComments(verdicts, nameOf);
  const nits = verdicts.reduce(
    (count, { verdict }) =>
      count +
      verdict.comments.filter(({ severity }) => severity === "nit").length,
    0,
  );
  const left = roundCap - round;
  return {
    changed: part(
      `${
        input.ownerRound === true
          ? `The Owner's round, which counts toward no Round Cap (after round ${String(round)} of ${String(roundCap)})`
          : `Round ${String(round)} of ${String(roundCap)}`
      }: ${names(by("changes_requested"))} requested changes${
        approvers.length === 0 ? "" : `; ${names(approvers)} approved`
      }.`,
    ),
    check: part(
      `Fix ${blocking.length === 1 ? "this blocking comment" : `these ${String(blocking.length)} blocking comments`}, and only ${blocking.length === 1 ? "it" : "them"}: ${blocking
        .map((comment) =>
          comment.proof === undefined
            ? describeComment(comment)
            : `${describeComment(comment)} (Proof: ${describeProof(comment.proof)}${comment.proof.kind === "test" ? "; its test is offered to add" : ""})`,
        )
        .join("; ")}`,
    ),
    risks: part(
      `${nits === 0 ? "No nits were made." : `${String(nits)} ${nits === 1 ? "nit was" : "nits were"} left aside.`} ${
        left === 1
          ? "One round is left: if it still has blocking comments, the pull request goes to the Owner."
          : `${String(left)} rounds are left before the pull request goes to the Owner.`
      }`,
    ),
  };
}

/** The reviewers' Handoff on to the next stage, once every one approved. */
export function approvalHandoff(input: {
  readonly round: number;
  readonly verdicts: readonly VerdictRecord[];
  readonly nameOf: (agentId: string) => string;
  /** The coder's Handoff that the reviewers approved. */
  readonly coder: HandoffSummary | undefined;
}): HandoffSummary {
  const nits = input.verdicts.flatMap(({ agentId, verdict }) =>
    verdict.comments.map(({ path, line, body, unproven }): BlockingComment => ({
      path,
      line,
      // An Unproven comment says so, and why (FR-156).
      body:
        unproven === undefined
          ? body
          : `${body} (Unproven: ${unprovenReasonText[unproven]})`,
      reviewer: input.nameOf(agentId),
    })),
  );
  return {
    changed: part(
      `Approved by ${names(input.verdicts.map(({ agentId }) => input.nameOf(agentId)))} in round ${String(input.round)} of the Review Loop.${
        input.coder === undefined ? "" : ` ${input.coder.changed}`
      }`,
    ),
    check: part(
      input.coder?.check ?? "That the change does what its issue asks.",
    ),
    risks: part(
      `${input.coder?.risks ?? "None reported."}${
        nits.length === 0
          ? ""
          : ` Nits left aside: ${nits.map(describeComment).join("; ")}`
      }`,
    ),
  };
}

/** What the coder said in its Premise Round (FR-162). */
export interface Premise {
  /** What it believes about the blocking comments. */
  readonly premise: string;
  /** The command it ran to test that directly. */
  readonly command: string;
  /** What the command printed. */
  readonly output: string;
}

/** The most of a premise kept, and of its command. */
const maxPremise = 1000;
const maxPremiseCommand = 2000;

/**
 * The last `<premise>` block in the coder's text, from its `Premise:`,
 * `Command:` and `Output:` lines (each running to the next); undefined
 * when there is none, or it states no premise.
 */
export function parsePremise(text: string | null): Premise | undefined {
  const blocks = [...(text ?? "").matchAll(/<premise>([\s\S]*?)<\/premise>/gi)];
  const last = blocks.at(-1)?.[1];
  if (last === undefined) {
    return undefined;
  }
  const found: Partial<Record<"premise" | "command" | "output", string>> = {};
  let current: keyof typeof found | undefined;
  for (const line of last.split("\n")) {
    const start = /^\s*[-*]?\s*(premise|command|output)\s*:\s*(.*)$/i.exec(
      line,
    );
    if (start !== null) {
      current = start[1]?.toLowerCase() as keyof typeof found;
      found[current] = start[2] ?? "";
    } else if (current !== undefined) {
      found[current] = `${found[current] ?? ""}\n${line}`;
    }
  }
  const premise = (found.premise ?? "").trim();
  if (premise === "") {
    return undefined;
  }
  return {
    premise: premise.slice(0, maxPremise),
    command: (found.command ?? "")
      .trim()
      .replace(/^`+|`+$/g, "")
      .slice(0, maxPremiseCommand),
    output: (found.output ?? "").trim().replace(/^```\w*\n?|\n?```$/g, ""),
  };
}
