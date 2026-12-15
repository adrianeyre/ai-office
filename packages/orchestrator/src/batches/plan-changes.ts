import {
  planChangesSchema,
  type PlanDraft,
  type PlanFiled,
  type PlanLeftOut,
  type PlanNewIssue,
} from "@ai-office/shared";

import { issueList } from "../manager/commands.ts";
import { fencedIn, pathsIn } from "../manager/request-fence.ts";
import { parseAnswer, type ParsedAnswer } from "../review/verdict.ts";
import type { EditedIssue } from "./plan.ts";
import type { PlanContent } from "./store.ts";

// A replan against the Owner's request for changes that splits, drops or
// adds issues (Steering work in flight PRD, FR-188, §5 scenario 6): "split
// #4, it's two changes". The Manager answers a draft Plan whose issues may
// be new ones it wrote, named `new-1`, `new-2`… (`planChangesSchema`).
// Plain code checks it before anything is filed: every issue of the Batch
// planned once unless the answer splits it (into two or more new issues)
// or drops it, every new issue planned once, and each new issue naming no
// file only the Owner may ask for unless the Owner's words do (ADR 0009's
// fence, `request-fence.ts`): the note, and for a split, the text of the
// issue split. Until filed, each new issue stands in the Plan as a
// placeholder number no GitHub issue has, so the draft is checked and
// completed as any other (`planFromDraft`); AI Office then files them as
// the Manager files a chat request's issues (ADR 0004), labelled
// `ai-office` with a note, and puts their numbers in the Plan.
//
// Nothing filed is worked before the Owner approves the version: the App
// opened the issues, so intake never takes them (only the Owner's own),
// and the Batch holds them, as it holds every issue of its latest Plan.
// It holds the issue split too, out of the Plan, until the version is
// approved; approving it takes that issue's `ai-office` label off, so it
// is not worked twice. A Batch never approved leaves the new issues open
// and unworked, as a Recurring Goal's run does (ADR 0018).

/** Where placeholder numbers start: past any GitHub issue's number. */
const placeholderBase = 2 ** 31;

/** A new issue the replan would file, with its placeholder number. */
export interface NewIssue extends PlanNewIssue {
  readonly placeholder: number;
}

/** A replan that changes the Batch's issues, checked, before filing. */
export interface PlanChangesRead {
  /** The draft, each new issue as its placeholder number. */
  readonly draft: PlanDraft;
  /** The issues it plans: the Batch's it keeps, then the new ones. */
  readonly issues: readonly EditedIssue[];
  /** The new issues to file, in the answer's order. */
  readonly newIssues: readonly NewIssue[];
  /** The Batch's issues it takes out. */
  readonly dropped: readonly number[];
}

/** One of the Batch's issues, with its text, as the replan reads it. */
export interface ChangedIssue extends EditedIssue {
  /** Its body as the Manager read it (redacted). */
  readonly body: string;
}

/** Each placeholder named as the answer named it, in a problem. */
const named = (problem: string, newIssues: readonly NewIssue[]): string =>
  newIssues.reduce(
    (text, { placeholder, id }) =>
      text.replaceAll(`#${String(placeholder)}`, id),
    problem,
  );

/**
 * Reads the Manager's replan when it may file issues: the draft with
 * placeholders, the issues it plans, those to file and those dropped; or
 * what is wrong, in sentences the Model can act on. At most `room` new
 * issues. `check` completes the
 * draft against the issues planned, as `requestedFromDraft` does.
 */
export function readPlanChanges(
  text: string,
  batch: readonly ChangedIssue[],
  note: string,
  /** How many new issues the Batch has room for. */
  room: number,
  redact: (text: string) => string,
  check: (
    draft: PlanDraft,
    issues: readonly EditedIssue[],
  ) => ParsedAnswer<PlanContent>,
): ParsedAnswer<PlanChangesRead & { readonly plan: PlanContent }> {
  const parsed = parseAnswer(text, planChangesSchema);
  if (!parsed.ok) {
    return parsed;
  }
  const answer = parsed.value;
  const problems: string[] = [];
  const inBatch = new Map(batch.map((issue) => [issue.number, issue]));
  const all = issueList(batch.map(({ number }) => number));
  const ids = answer.newIssues.map(({ id }) => id);
  if (new Set(ids).size !== ids.length) {
    problems.push("Name each new issue once in newIssues.");
  }
  if (ids.length > room) {
    problems.push(
      room === 0
        ? "The Batch has no room for new issues: leave newIssues empty."
        : `File at most ${String(room)} new issues: the Batch has room for no more.`,
    );
  }
  const splits = new Map<number, string[]>();
  for (const issue of answer.newIssues) {
    if (issue.replaces === null) {
      continue;
    }
    if (!inBatch.has(issue.replaces)) {
      problems.push(
        `${issue.id} replaces #${String(issue.replaces)}, which is not in the Batch: split only ${all}.`,
      );
      continue;
    }
    splits.set(issue.replaces, [
      ...(splits.get(issue.replaces) ?? []),
      issue.id,
    ]);
  }
  for (const [split, parts] of splits) {
    if (parts.length < 2) {
      problems.push(
        `Split #${String(split)} into two or more new issues, or leave it as it is: only ${parts.join("")} replaces it.`,
      );
    }
  }
  const dropped = [...new Set(answer.dropped)];
  for (const issue of dropped) {
    if (!inBatch.has(issue)) {
      problems.push(
        `#${String(issue)} is in dropped but not in the Batch: drop only ${all}.`,
      );
    } else if (splits.has(issue)) {
      problems.push(
        `#${String(issue)} is both split and dropped: do one or the other.`,
      );
    }
  }
  for (const { issue } of answer.issues) {
    if (
      typeof issue === "number" &&
      (splits.has(issue) || dropped.includes(issue))
    ) {
      problems.push(
        `#${String(issue)} is ${splits.has(issue) ? "split" : "dropped"}, so do not plan it: plan ${splits.has(issue) ? "its new issues in its place" : "the rest"}.`,
      );
    }
  }
  const declared = new Set(ids);
  for (const ref of answer.issues.flatMap(({ issue, dependsOn }) => [
    issue,
    ...dependsOn,
  ])) {
    if (typeof ref === "string" && !declared.has(ref)) {
      problems.push(`${ref} is planned but not in newIssues: write it there.`);
    }
  }
  // Each new issue names no file only the Owner may ask for, unless the
  // Owner's words do: the note, and the text of the issue it splits.
  for (const issue of answer.newIssues) {
    const planned = answer.issues.find(({ issue: ref }) => ref === issue.id);
    const split =
      issue.replaces === null ? undefined : inBatch.get(issue.replaces);
    const fenced = fencedIn(
      [
        ...(planned?.files ?? []),
        ...pathsIn(
          [issue.title, issue.body, ...issue.acceptanceCriteria].join("\n"),
        ),
      ],
      [note, ...(split === undefined ? [] : [split.title, split.body])],
    );
    if (fenced.length > 0) {
      problems.push(
        `${issue.id} names ${fenced.map(({ path, because }) => `${path}, which ${because}`).join("; ")}: only the Owner may ask for that, and their words do not, so leave it out.`,
      );
    }
  }
  if (problems.length > 0) {
    return { ok: false, problem: [...new Set(problems)].join(" ") };
  }

  const newIssues: NewIssue[] = answer.newIssues.map((issue, index) => ({
    ...issue,
    title: redact(issue.title),
    body: redact(issue.body),
    acceptanceCriteria: issue.acceptanceCriteria.map(redact),
    placeholder: placeholderBase + index,
  }));
  const placeholderOf = new Map(
    newIssues.map(({ id, placeholder }) => [id, placeholder]),
  );
  const numberOf = (ref: number | string): number =>
    typeof ref === "number" ? ref : (placeholderOf.get(ref) ?? 0);
  const draft: PlanDraft = {
    summary: answer.summary,
    issues: answer.issues.map((planned) => ({
      ...planned,
      issue: numberOf(planned.issue),
      dependsOn: planned.dependsOn.map(numberOf),
    })),
  };
  const issues: EditedIssue[] = [
    ...batch
      .filter(({ number }) => !splits.has(number) && !dropped.includes(number))
      .map(({ number, title, annotation, roles }) => ({
        number,
        title,
        annotation,
        ...(roles === undefined ? {} : { roles }),
      })),
    ...newIssues.map(({ placeholder, title }) => ({
      number: placeholder,
      title,
      annotation: "",
    })),
  ];
  const checked = check(draft, issues);
  if (!checked.ok) {
    return { ok: false, problem: named(checked.problem, newIssues) };
  }
  return {
    ok: true,
    value: { draft, issues, newIssues, dropped, plan: checked.value },
  };
}

/** `plan` with each placeholder number replaced by its filed issue's. */
export function renumbered(
  plan: PlanContent,
  numbers: ReadonlyMap<number, number>,
): PlanContent {
  const real = (issue: number): number => numbers.get(issue) ?? issue;
  return {
    ...plan,
    items: plan.items.map((item) => ({
      ...item,
      issue: real(item.issue),
      dependsOn: item.dependsOn.map(real),
    })),
    overlaps: plan.overlaps.map(({ issues: [earlier, later], files }) => ({
      issues: [real(earlier), real(later)],
      files,
    })),
    parallel: plan.parallel.map((group) => group.map(real)),
  };
}

/**
 * The issues filed for requests for changes that a version still plans:
 * those of `previous` it keeps, then those filed for it. A new issue split
 * from one filed earlier counts as split from the issue that one was.
 */
export function stillFiled(
  previous: readonly PlanFiled[],
  filed: readonly PlanFiled[],
  planned: readonly number[],
): PlanFiled[] {
  const rootOf = (issue: number | null): number | null => {
    const earlier = previous.find((filed) => filed.issue === issue);
    return earlier === undefined ? issue : earlier.replaces;
  };
  return [
    ...previous.filter(({ issue }) => planned.includes(issue)),
    ...filed.map(({ issue, replaces }) => ({
      issue,
      replaces: rootOf(replaces),
    })),
  ];
}

/** The Batch's issues a version holds out of its Plan, split until approved. */
export const splitIssues = (filed: readonly PlanFiled[]): number[] => [
  ...new Set(
    filed.flatMap(({ replaces }) => (replaces === null ? [] : [replaces])),
  ),
];

/** What a version leaves out for the split and the dropped. */
export function changedLeftOut(
  leftOut: readonly PlanLeftOut[],
  splits: ReadonlyMap<number, readonly number[]>,
  dropped: readonly number[],
): PlanLeftOut[] {
  const changed = new Set([...splits.keys(), ...dropped]);
  return [
    ...leftOut.filter(({ issue }) => !changed.has(issue)),
    ...[...splits].map(([issue, into]) => ({
      issue,
      reason: `split into ${issueList(into)}, as you asked`,
    })),
    ...dropped.map((issue) => ({
      issue,
      reason: "you asked for it to be dropped from the Plan",
    })),
  ];
}

/** The context an issue filed for a request for changes opens with. */
export function changedIssueBody(input: {
  readonly manager: string;
  readonly batchId: number;
  readonly version: number;
  /** The Owner's note (redacted). */
  readonly note: string;
  /** The Batch's issue it is split from, if it is. */
  readonly splitFrom: number | null;
  readonly body: string;
  readonly acceptanceCriteria: readonly string[];
  /** The issues filed for it that it builds on. */
  readonly blockedBy: readonly number[];
}): string {
  return [
    "## Context",
    "",
    `Filed by ${input.manager}, the Floor's Manager, for the Owner's request for changes to version ${String(input.version)} of Batch ${String(input.batchId)}'s Plan${
      input.splitFrom === null
        ? ""
        : `, as one of the issues #${String(input.splitFrom)} is split into`
    }:`,
    "",
    ...input.note
      .trim()
      .split("\n")
      .map((line) => (line.trim() === "" ? ">" : `> ${line}`)),
    "",
    "## What to build",
    "",
    input.body.trim(),
    "",
    "## Acceptance criteria",
    "",
    ...input.acceptanceCriteria.map((criterion) => `- [ ] ${criterion}`),
    "",
    "## Blocked by",
    "",
    ...(input.blockedBy.length === 0
      ? ["None: it can start at once."]
      : input.blockedBy.map((number) => `- #${String(number)}`)),
    "",
  ].join("\n");
}

/** The note on an issue filed for a request for changes. */
export const changedIssueNote = (
  manager: string,
  batchId: number,
  version: number,
): string =>
  [
    "### Filed for the Owner's request for changes",
    "",
    `${manager}, the Floor's Manager, filed this issue as the Owner asked for changes to Batch ${String(batchId)}'s Plan. Version ${String(version)} plans it, and waits for the Owner's approval on the whiteboard: no work starts on it until then.`,
    "",
  ].join("\n");

/** The note on an issue split, as the version splitting it is made. */
export const splitNote = (
  manager: string,
  batchId: number,
  version: number,
  into: readonly number[],
): string =>
  [
    "### Split, as the Owner asked",
    "",
    `${manager}, the Floor's Manager, split this issue into ${issueList(into)}, as the Owner asked for changes to Batch ${String(batchId)}'s Plan. Version ${String(version)} plans them in its place, and waits for the Owner's approval. Until then this issue stays out of work. Once that version is approved, AI Office takes this issue's ai-office label off, so the work is not done twice.`,
    "",
  ].join("\n");

/** The note on an issue split, once the version splitting it is approved. */
export const splitApprovedNote = (
  batchId: number,
  version: number,
  into: readonly number[],
): string =>
  [
    "### Split: worked as its parts",
    "",
    `The Owner approved version ${String(version)} of Batch ${String(batchId)}'s Plan, which works ${issueList(into)} in this issue's place, so AI Office took its ai-office label off. Close it once they are done.`,
    "",
  ].join("\n");

/** The note on a filed issue a later version no longer plans. */
export const filedDroppedNote = (batchId: number, version: number): string =>
  [
    "### No longer in the Plan",
    "",
    `Version ${String(version)} of Batch ${String(batchId)}'s Plan no longer plans this issue, which was filed for an earlier request for changes. Nothing works it: close it, or remove its ai-office label and add it again yourself to have it worked.`,
    "",
  ].join("\n");
