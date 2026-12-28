import { z } from "zod";

import { sweepNameSchema } from "./sweeps.ts";
import { sweepSkillNames, type SweepName } from "./built-in-skills.ts";
import { forecastSchema } from "./forecast.ts";
import {
  draftGrillingIssuesText,
  fileGrillingIssuesText,
  grillWithDocsSkillName,
  grillingSkillName,
  specSkillName,
  toTicketsSkillName,
  wayfinderSkillName,
} from "./grilling.ts";
import { maxCommandIssues, maxIssueNumber } from "./manager-chat.ts";
import { noticeSchema, type NoticeKind } from "./notices.ts";
import { newProductSchema } from "./new-products.ts";

// The Manager Screen (its PRD, FR-477 to FR-505): what needs the Owner, the
// Starting Choices with their guided forms, and the Next Steps on the
// Manager's messages. Each choice's words and what it sends the Manager are
// here, in plain code, so the server, the orchestrator and the web app say
// and do the same thing. Nothing a Model or an issue's author writes ever
// becomes a button, a Next Step or a line of a summary.

/** The Starting Choices, in the order they are offered (FR-484, FR-534). */
export const startingChoices = [
  "build",
  "existing",
  "idea",
  "bug",
  "progress",
  "upkeep",
  "product",
] as const;
export type StartingChoice = (typeof startingChoices)[number];

/** Each choice in plain words, as every layout shows it (FR-501). */
export const startingChoiceLabels: Readonly<
  Record<StartingChoice, { readonly title: string; readonly line: string }>
> = {
  build: {
    title: "Build something new",
    line: "Describe it, and the Agents write it.",
  },
  existing: {
    title: "Work on existing issues",
    line: "Tick the issues to have done.",
  },
  idea: {
    title: "Think an idea through",
    line: "Answer a few questions and get a plan in writing.",
  },
  bug: {
    title: "Fix a bug",
    line: "Say what goes wrong, or paste the error.",
  },
  progress: {
    title: "Check on progress",
    line: "See what is running, blocked and finished.",
  },
  upkeep: {
    title: "Look after the code",
    line: "Check the code for problems, or publish a Release.",
  },
  product: {
    title: "Start a new product",
    line: "Go from an idea to a repository with its own Floor.",
  },
};

/** The most the Owner writes in one box of a guided form. */
export const maxStartText = 3000;

const words = (what: string) =>
  z
    .string()
    .trim()
    .min(1, { error: `Say ${what}.` })
    .max(maxStartText, {
      error: `Use at most ${maxStartText.toLocaleString("en-GB")} characters.`,
    });

const issueNumber = z.number().int().positive().max(maxIssueNumber);

/** What the Owner wants to have at the end of thinking an idea through. */
export const ideaResults = ["prd", "spec", "issues", "clearer"] as const;
export type IdeaResult = (typeof ideaResults)[number];

export const ideaResultLabels: Readonly<Record<IdeaResult, string>> = {
  prd: "A PRD: what to build and why, in writing",
  spec: "A Spec: what to build, the design and the tasks",
  issues: "Issues, from documents already written",
  clearer: "Only a clearer idea",
};

/** The most documents issues are made from at once. */
export const maxStartDocuments = 5;

/** What the Owner answered in a guided form, by its Starting Choice. */
export const startAnswersSchema = z.discriminatedUnion("choice", [
  z.strictObject({
    choice: z.literal("build"),
    what: words("what to build"),
    onePullRequest: z.boolean(),
  }),
  z.strictObject({
    choice: z.literal("existing"),
    issues: z
      .array(issueNumber)
      .min(1, { error: "Tick at least one issue." })
      .max(maxCommandIssues, {
        error: `Tick at most ${String(maxCommandIssues)} issues.`,
      }),
    onePullRequest: z.boolean(),
    /**
     * The Agent the Owner chose for them on the Issues page (its PRD,
     * FR-808); the Manager chooses when absent.
     */
    agentId: z.string().min(1).max(200).optional(),
  }),
  z.strictObject({
    choice: z.literal("idea"),
    /** May be empty for issues, which come from the documents. */
    idea: z.string().trim().max(maxStartText),
    result: z.enum(ideaResults),
    /** For a PRD: a large effort, mapped out first, not one feature. */
    large: z.boolean().default(false),
    /** For issues: the documents to make them from, as paths. */
    documents: z
      .array(
        z
          .string()
          .regex(/^docs\/[\w./-]+\.md$/, {
            error: "Choose documents from the list.",
          })
          .refine((path) => !path.split("/").includes(".."), {
            error: "Choose documents from the list.",
          }),
      )
      .max(maxStartDocuments)
      .default([]),
  }),
  z.strictObject({
    choice: z.literal("bug"),
    happens: words("what goes wrong"),
    expected: z.string().trim().max(maxStartText).default(""),
  }),
  z.strictObject({
    choice: z.literal("upkeep"),
    /** A Sweep, by its name, or a Release. */
    task: z.union([sweepNameSchema, z.literal("release")]),
  }),
]);
export type StartAnswers = z.infer<typeof startAnswersSchema>;

/** Why answers that fit their form cannot be started as they are. */
export function startAnswersProblem(answers: StartAnswers): string | undefined {
  if (answers.choice !== "idea") {
    return undefined;
  }
  return answers.result === "issues"
    ? answers.documents.length === 0
      ? "Choose at least one document."
      : undefined
    : answers.idea === ""
      ? "Say what the idea is."
      : undefined;
}

/** Each Sweep in plain words, with what it looks for. */
export const sweepPlainWords: Readonly<
  Record<SweepName, { readonly title: string; readonly line: string }>
> = {
  "test-audit": {
    title: "Check the tests",
    line: "Finds tests that check nothing, tests that repeat each other, and code only tests use.",
  },
  "code-health": {
    title: "Check the code's health",
    line: "Runs the repository's own checks and finds the worst problems, unused code and old dependencies.",
  },
  "ci-audit": {
    title: "Speed up the automatic checks",
    line: "Finds what makes GitHub Actions slow or costly.",
  },
  "shared-code": {
    title: "Find repeated code",
    line: "Finds code written more than once that would be simpler in one place.",
  },
};

/** What "Look after the code" offers: every Sweep, then a Release. */
export const upkeepTasks = [...sweepSkillNames, "release"] as const;
export type UpkeepTask = (typeof upkeepTasks)[number];

export const upkeepTaskWords = (
  task: UpkeepTask,
): { readonly title: string; readonly line: string } =>
  task === "release"
    ? {
        title: "Publish a Release",
        line: "Proposes a version number and notes for what was merged. Nothing is published until you approve it.",
      }
    : sweepPlainWords[task];

/** "#3", "#3 and #4", "#3, #4 and #7". */
export const issuesInWords = (issues: readonly number[]): string => {
  const all = issues.map((issue) => `#${String(issue)}`);
  return all.length <= 1
    ? (all[0] ?? "")
    : `${all.slice(0, -1).join(", ")} and ${all.at(-1) ?? ""}`;
};

/** The command that hands over a Batch of `issues` (as the Owner types it). */
export const completeIssuesCommand = (
  issues: readonly number[],
  onePullRequest: boolean,
): string =>
  `complete issues ${issues.map(String).join(", ")}${onePullRequest ? " in one PR" : ""}`;

/**
 * What a choice sends the Manager, as the Owner would type it; undefined
 * for ticked issues, which plain code makes a Batch of (ADR 0034).
 */
export function startMessage(answers: StartAnswers): string | undefined {
  switch (answers.choice) {
    case "build":
      return `/goal Build this: ${answers.what}\n\n${
        answers.onePullRequest
          ? "Do it all in one PR."
          : "Use a pull request for each part."
      }`;
    case "bug":
      return [
        `/goal Fix this bug. What happens: ${answers.happens}`,
        ...(answers.expected === ""
          ? []
          : [`What should happen: ${answers.expected}`]),
      ].join("\n\n");
    case "idea":
      return answers.result === "issues"
        ? `/${toTicketsSkillName} ${answers.documents.join(" ")}`
        : `/${
            answers.result === "spec"
              ? specSkillName
              : answers.result === "clearer"
                ? grillingSkillName
                : answers.large
                  ? wayfinderSkillName
                  : grillWithDocsSkillName
          } ${answers.idea}`;
    case "upkeep":
      return answers.task === "release" ? "release" : `/${answers.task}`;
    case "existing":
      return undefined;
  }
}

/** Where something is put right, such as a setting that is off (FR-491). */
export const screenLinkSchema = z.object({
  label: z.string(),
  /** A path in AI Office. */
  href: z.string().regex(/^\/(?!\/)/),
});
export type ScreenLink = z.infer<typeof screenLinkSchema>;

/** Why a choice cannot work now, and what fixes it. */
export const choiceBlockedSchema = z.object({
  reason: z.string(),
  fix: screenLinkSchema.nullable(),
});
export type ChoiceBlocked = z.infer<typeof choiceBlockedSchema>;

/** One open issue of the Floor, for the Owner to tick (FR-489). */
export const startableIssueSchema = z.object({
  issue: issueNumber,
  /** Its title as plain text: whoever opened it wrote it. */
  title: z.string(),
  url: z.string(),
  /** Why it cannot be ticked; null when it can. */
  cannot: z.string().nullable(),
});
export type StartableIssue = z.infer<typeof startableIssueSchema>;

export const startableIssueListSchema = z.object({
  issues: z.array(startableIssueSchema),
});

/** What will happen, in plain words, before **Start** (FR-486). */
export const startSummarySchema = z.object({
  choice: z.enum(startingChoices),
  /** One sentence: "Work on #3, #4 and #7, in one pull request." */
  headline: z.string(),
  /** The issues it works, with their titles as plain text. */
  issues: z.array(z.object({ issue: issueNumber, title: z.string() })),
  /** At most this many pull requests; null when the Manager decides. */
  pullRequests: z.number().int().positive().nullable(),
  /** How long it may take; null when it has no Forecast. */
  forecast: forecastSchema.nullable(),
  /** Whether its pull requests wait for the Owner, in a sentence; null for none. */
  merging: z.string().nullable(),
  /** The Agent the Owner chose, and what to know first; absent for none. */
  agent: z
    .object({
      id: z.string(),
      name: z.string(),
      warnings: z.array(z.string()),
    })
    .optional(),
  /** What is left out, and why. */
  leftOut: z.array(z.object({ issue: issueNumber, reason: z.string() })),
  /** Why it cannot start; null when it can. */
  blocked: choiceBlockedSchema.nullable(),
  /** What **Start** starts: another digest means that it has changed. */
  digest: z.string(),
});
export type StartSummary = z.infer<typeof startSummarySchema>;

/** `POST /api/floors/:floorId/starts/summary`. */
export const startSummaryRequestSchema = z.strictObject({
  answers: startAnswersSchema,
});

/** `POST /api/floors/:floorId/starts`. */
export const startRequestSchema = z.strictObject({
  /** Made as the summary is shown: the same id starts one piece of work. */
  id: z.uuid({ error: "A start has an id of its own." }),
  digest: z.string().min(1).max(200),
  answers: startAnswersSchema,
});
export type StartRequest = z.infer<typeof startRequestSchema>;

/** A piece of work started from the Manager Screen. */
export const startMadeSchema = z.object({
  id: z.string(),
  choice: z.enum(startingChoices),
  /** The Owner's message in the conversation it is kept as; null until then. */
  messageId: z.number().int().positive().nullable(),
  /** The typed command that does exactly the same; null when none does (FR-497). */
  command: z.string().nullable(),
});
export type StartMade = z.infer<typeof startMadeSchema>;

export const startResponseSchema = z.object({
  start: startMadeSchema,
  /** Whether this id had started already, so nothing more was. */
  already: z.boolean(),
});

/** What a refused start answers, with the summary as it is now, if it changed. */
export const startRefusedSchema = z.object({
  error: z.string(),
  message: z.string(),
  summary: startSummarySchema.optional(),
});

// Next Steps (FR-492 to FR-494, FR-497): what the Owner can do about a
// message, chosen by plain code from the state of what it is about.

export const nextStepIds = [
  "approve_plan",
  "open_plan",
  "answer_issue",
  "open_issue",
  "merge",
  "send_back",
  "read_changes",
  "see_results",
  "work_on_more",
  "propose_release",
  "draft_issues",
  "review_drafts",
  "file_issues",
  "work_on_filed",
  "try_again",
  "check_progress",
] as const;
export type NextStepId = (typeof nextStepIds)[number];

export const nextStepSchema = z.object({
  id: z.enum(nextStepIds),
  label: z.string(),
  /** The one to take, highlighted: the first, and only the first. */
  recommended: z.boolean(),
  /** What is asked first, for one that cannot be undone; null for none. */
  confirm: z.string().nullable(),
  /** The page it opens; null for one AI Office does. */
  href: z.string().nullable(),
});
export type NextStep = z.infer<typeof nextStepSchema>;

/** The most Next Steps on one message (FR-493). */
export const maxNextSteps = 3;

/** What a message is about, as it stands now. */
export type NextStepState =
  | {
      readonly kind: "plan_waiting";
      readonly floorId: string;
      readonly batchId: number;
    }
  | {
      readonly kind: "issue_blocked";
      readonly floorId: string;
      readonly issue: number;
      /** The Open Decision that asks about it. */
      readonly decisionId: string;
      readonly url: string;
      /** Whether an answer or a note can be sent to it here. */
      readonly answerable: boolean;
    }
  | {
      readonly kind: "merge_waiting";
      readonly floorId: string;
      readonly issue: number;
      readonly pullRequest: number;
      readonly noticeId: string;
    }
  | {
      readonly kind: "batch_finished";
      readonly floorId: string;
      readonly batchId: number;
      readonly merged: number;
      readonly blocked: readonly number[];
    }
  | {
      readonly kind: "session_ended";
      readonly floorId: string;
      readonly sessionId: number;
      /** Whether its Skill drafts issues at all. */
      readonly drafts: "none" | "not_drafted" | "drafted" | "filed";
      readonly filed: readonly number[];
      /** A Spec's: filing its issues starts work on them too. */
      readonly spec: boolean;
    }
  | {
      readonly kind: "failed";
      readonly floorId: string;
      /** The Owner's words to send again; null when they cannot be. */
      readonly again: string | null;
      /** The choice whose form starts it again, for a start. */
      readonly choice: StartingChoice | null;
    }
  /** Nothing the Owner can do about it now, and why, in a sentence. */
  | { readonly kind: "nothing"; readonly now: string };

export const managerScreenPath = (
  floorId: string,
  search?: Readonly<Record<string, string>>,
): string => {
  const path = `/floors/${encodeURIComponent(floorId)}/manager`;
  const query =
    search === undefined ? "" : new URLSearchParams(search).toString();
  return query === "" ? path : `${path}?${query}`;
};

/** The address that opens one Open Decision alone (Phone PRD, FR-525). */
export const openDecisionPath = (floorId: string, id: string): string =>
  managerScreenPath(floorId, { decision: id });

/**
 * Where a Notice opens (FR-526): an action Notice about a Floor as the Open
 * Decision it is, on that Floor's Manager Screen; any other on the Notice
 * Board.
 */
export const noticePath = (
  kind: NoticeKind,
  floorId: string | null | undefined,
  noticeId: string,
): string =>
  kind === "action" && floorId != null
    ? openDecisionPath(floorId, `notice:${noticeId}`)
    : `/notices?notice=${encodeURIComponent(noticeId)}`;

const step = (
  id: NextStepId,
  label: string,
  more: { readonly confirm?: string; readonly href?: string } = {},
): Omit<NextStep, "recommended"> => ({
  id,
  label,
  confirm: more.confirm ?? null,
  href: more.href ?? null,
});

/** The Next Steps for a state: at most three, the recommended one first. */
export function nextStepsFor(state: NextStepState): NextStep[] {
  const steps = ((): Omit<NextStep, "recommended">[] => {
    switch (state.kind) {
      case "plan_waiting":
        return [
          step("approve_plan", "Approve and start"),
          step("open_plan", "Read the Plan", {
            href: `/floors/${encodeURIComponent(state.floorId)}/whiteboard?batch=${String(state.batchId)}`,
          }),
        ];
      case "issue_blocked":
        return [
          ...(state.answerable
            ? [
                step("answer_issue", "Answer", {
                  href: openDecisionPath(state.floorId, state.decisionId),
                }),
              ]
            : []),
          step("open_issue", "Read it on GitHub", { href: state.url }),
        ];
      case "merge_waiting":
        return [
          step("merge", "Approve and merge", {
            confirm: `Merge pull request #${String(state.pullRequest)}? A merge cannot be undone here: it takes another pull request.`,
          }),
          step("send_back", "Send it back", {
            href: openDecisionPath(state.floorId, `notice:${state.noticeId}`),
          }),
          step("read_changes", "Read the changes", {
            href: `/floors/${encodeURIComponent(state.floorId)}/pull-requests/${String(state.pullRequest)}`,
          }),
        ];
      case "batch_finished":
        return [
          step("see_results", "See what was done", {
            href: `/floors/${encodeURIComponent(state.floorId)}/whiteboard?batch=${String(state.batchId)}`,
          }),
          ...(state.merged > 0
            ? [step("propose_release", "Propose a Release")]
            : []),
          step("work_on_more", "Work on more issues", {
            href: managerScreenPath(state.floorId, { start: "existing" }),
          }),
        ];
      case "session_ended":
        switch (state.drafts) {
          case "none":
            return [];
          case "not_drafted":
            return [step("draft_issues", "Draft its issues")];
          case "drafted":
            return [
              step("review_drafts", "Review the issues", {
                href: managerScreenPath(state.floorId, {
                  session: String(state.sessionId),
                }),
              }),
              step("file_issues", "File them as they are", {
                confirm: `File these issues on GitHub${state.spec ? " and start work on them" : ""}? They can be closed later, but not taken back.`,
              }),
            ];
          case "filed":
            return [
              step("work_on_filed", "Work on these issues", {
                href: managerScreenPath(state.floorId, {
                  start: "existing",
                  issues: state.filed.join(","),
                }),
              }),
            ];
        }
        break;
      case "failed":
        return [
          ...(state.choice !== null
            ? [
                step("try_again", "Try again", {
                  href: managerScreenPath(state.floorId, {
                    start: state.choice,
                  }),
                }),
              ]
            : state.again !== null
              ? [step("try_again", "Try again")]
              : []),
          step("check_progress", "Check on progress", {
            href: managerScreenPath(state.floorId, { start: "progress" }),
          }),
        ];
      case "nothing":
        return [];
    }
    return [];
  })();
  return steps
    .slice(0, maxNextSteps)
    .map((each, index) => ({ ...each, recommended: index === 0 }));
}

/**
 * The typed command that does exactly what a Next Step does (FR-497);
 * undefined when none does.
 */
export function nextStepCommand(
  state: NextStepState,
  id: NextStepId,
): string | undefined {
  switch (id) {
    case "draft_issues":
      return state.kind === "session_ended"
        ? draftGrillingIssuesText(state.sessionId)
        : undefined;
    case "file_issues":
      return state.kind === "session_ended"
        ? fileGrillingIssuesText(state.sessionId)
        : undefined;
    case "propose_release":
      return "release";
    case "try_again":
      return state.kind === "failed" ? (state.again ?? undefined) : undefined;
    default:
      return undefined;
  }
}

/** The Next Steps of one message, or the one chosen on it. */
export const messageNextStepsSchema = z.object({
  messageId: z.number().int().positive(),
  steps: z.array(nextStepSchema).max(maxNextSteps),
  chosen: z
    .object({
      label: z.string(),
      command: z.string().nullable(),
      at: z.iso.datetime({ offset: true }),
    })
    .nullable(),
});
export type MessageNextSteps = z.infer<typeof messageNextStepsSchema>;

/** `POST …/manager-screen/messages/:messageId/next-step`. */
export const nextStepRequestSchema = z.strictObject({
  step: z.enum(nextStepIds),
  /** The Owner said yes to what `confirm` asked. */
  confirmed: z.boolean().default(false),
});

export const nextStepResponseSchema = z.object({
  /** What was done, in a sentence. */
  done: z.string(),
  href: z.string().nullable(),
});

// Open Decisions (FR-481 to FR-483; Phone PRD, FR-525 to FR-530).

/** The rules that ask for a larger screen before a merge (FR-530). */
export const largerScreenSchema = z.object({
  reason: z.string(),
});
export type LargerScreen = z.infer<typeof largerScreenSchema>;

export const openDecisionSchema = z.object({
  /** `notice:<id>`, `plan:<batch>`, `round:<session>` or `issue:<number>`. */
  id: z.string(),
  floorId: z.string(),
  floorName: z.string(),
  /** What is wanted, in one line. */
  line: z.string(),
  /** Whether other work stops until it is decided. */
  blocking: z.boolean(),
  since: z.iso.datetime({ offset: true }),
  /** A Notice's, with its own buttons. */
  notice: noticeSchema.nullable(),
  plan: z
    .object({
      batchId: z.number().int().positive(),
      version: z.number().int().positive(),
      issues: z.array(issueNumber),
      summary: z.string(),
      onePullRequest: z.boolean(),
    })
    .nullable(),
  round: z
    .object({
      sessionId: z.number().int().positive(),
      round: z.number().int().nonnegative(),
      openQuestions: z.number().int().nonnegative(),
    })
    .nullable(),
  /** The issue it is about, and how the Owner may answer it here. */
  issue: z
    .object({
      number: issueNumber,
      url: z.string(),
      /** `send_back` to its coder, or answer its `questions`; null for neither. */
      answer: z.enum(["send_back", "questions"]).nullable(),
      questions: z.array(z.string()),
    })
    .nullable(),
});
export type OpenDecision = z.infer<typeof openDecisionSchema>;

/** `GET /api/open-decisions`: every Floor's, those that stop work first. */
export const openDecisionListSchema = z.object({
  decisions: z.array(openDecisionSchema),
});

/**
 * `GET /api/floors/:floorId/open-decisions/:id`: one alone, or null once
 * nothing is waiting there; and what merging it from a phone would miss.
 */
export const openDecisionDetailSchema = z.object({
  decision: openDecisionSchema.nullable(),
  /** Why a merge needs a larger screen; null when it does not. */
  largerScreen: largerScreenSchema.nullable(),
  /** What its pull request changes; null for none, or when it cannot be read. */
  changes: z
    .object({
      title: z.string(),
      files: z.number().int().nonnegative(),
      additions: z.number().int().nonnegative(),
      deletions: z.number().int().nonnegative(),
    })
    .nullable(),
});
export type OpenDecisionDetail = z.infer<typeof openDecisionDetailSchema>;

/** Those that stop other work first, then the oldest (FR-481). */
export const inDecisionOrder = <
  Item extends Pick<OpenDecision, "blocking" | "since" | "id">,
>(
  decisions: readonly Item[],
): Item[] =>
  decisions.toSorted(
    (a, b) =>
      Number(b.blocking) - Number(a.blocking) ||
      Date.parse(a.since) - Date.parse(b.since) ||
      a.id.localeCompare(b.id),
  );

/** `POST /api/floors/:floorId/issues/:issue/answer`. */
export const answerIssueRequestSchema = z.strictObject({
  text: z
    .string()
    .trim()
    .min(1, { error: "Write an answer." })
    .max(2000, { error: "Use at most 2,000 characters." }),
});

/** `GET /api/floors/:floorId/manager-screen`. */
export const managerScreenSchema = z.object({
  choices: z.array(
    z.object({
      id: z.enum(startingChoices),
      blocked: choiceBlockedSchema.nullable(),
    }),
  ),
  decisions: z.array(openDecisionSchema),
  nextSteps: z.array(messageNextStepsSchema),
  /** The work started here whose messages are in the conversation. */
  starts: z.array(startMadeSchema),
  /** What is under way: each open Batch, newest first. */
  underWay: z.array(
    z.object({
      batchId: z.number().int().positive(),
      onePullRequest: z.boolean(),
      issues: z.array(
        z.object({
          issue: issueNumber,
          title: z.string(),
          state: z.enum(["queued", "running", "in_review", "blocked", "done"]),
        }),
      ),
    }),
  ),
  /** The New Products not finished, on whichever Floor they were started. */
  products: z.array(newProductSchema),
});
export type ManagerScreenState = z.infer<typeof managerScreenSchema>;

/** `GET /api/floors/:floorId/progress`: the status report (FR-484). */
const progressItem = z.object({
  issue: issueNumber.nullable(),
  title: z.string().nullable(),
  url: z.string().nullable(),
  /** Where it is, or what it waits for, in words. */
  detail: z.string(),
  /** What the Owner can do about it; null for nothing. */
  action: screenLinkSchema.nullable(),
});
export const progressSchema = z.object({
  running: z.array(progressItem),
  blocked: z.array(progressItem),
  finished: z.array(progressItem),
  /** Why GitHub could not be read, if it could not. */
  githubError: z.string().nullable(),
});
export type Progress = z.infer<typeof progressSchema>;
export type ProgressItem = z.infer<typeof progressItem>;

/** How many days back **Check on progress** lists what finished. */
export const progressFinishedDays = 7;

export const managerScreenErrorCodes = {
  /** The summary the Owner read is not what would start now. */
  summaryChanged: "summary_changed",
  cannotStart: "cannot_start",
  /** The Next Step no longer applies: what is true now is said. */
  stepGone: "next_step_gone",
  /** It cannot be undone, and the Owner has not said yes. */
  confirmationNeeded: "confirmation_needed",
} as const;
export type ManagerScreenErrorCode =
  (typeof managerScreenErrorCodes)[keyof typeof managerScreenErrorCodes];

/**
 * Text somebody else wrote, such as an issue's title, as one plain line: no
 * control or direction-changing characters, so it cannot pass for part of
 * the screen around it.
 */
export const plainLine = (text: string, most = 200): string => {
  const line = text.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
  return line.length <= most ? line : `${line.slice(0, most - 1)}…`;
};
