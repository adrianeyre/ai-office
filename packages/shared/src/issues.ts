import { z } from "zod";

import { avatarSchema } from "./avatar.ts";
import { maxSearchLength } from "./office-search.ts";
import { pipelineStages } from "./pipeline.ts";
import { issueSizes } from "./triage.ts";

// The Issues page (its PRD, FR-788 to FR-815): every issue on a Floor's
// repository, by Work State, with who is on each, and the Agent the Owner
// chooses for one. The server and the web app share these.

/** Where an issue stands for the Owner, in the order they are shown (FR-792, FR-793). */
export const workStates = [
  "working",
  "needs_you",
  "waiting",
  "not_started",
  "closed",
] as const;
export type WorkState = (typeof workStates)[number];

export const workStateNames: Readonly<Record<WorkState, string>> = {
  working: "Working now",
  needs_you: "Needs you",
  waiting: "Waiting",
  not_started: "Not started",
  closed: "Closed",
};

/** What the list may be sorted by, within each group (FR-793). */
export const issueSorts = [
  "number",
  "title",
  "stage",
  "agent",
  "size",
  "opened_by",
  "changed",
] as const;
export type IssueSort = (typeof issueSorts)[number];

/** How many of a group are shown at first, and with each **Show more**. */
export const issuesShown = 50;
/** The most issues ticked at once (FR-801). */
export const maxTickedIssues = 50;

const number = z.number().int().positive();
const at = z.iso.datetime({ offset: true });
const name = z.string().min(1).max(200);

/** The filters of the list, as its address has them too (FR-795). */
export const issueFiltersSchema = z.strictObject({
  text: z
    .string()
    .max(maxSearchLength, {
      error: `Search for at most ${String(maxSearchLength)} characters.`,
    })
    .optional(),
  state: z.enum(workStates).optional(),
  stage: z.enum(pipelineStages).optional(),
  /** An Agent's id. */
  agent: name.optional(),
  label: name.optional(),
  size: z.enum(issueSizes).optional(),
  batch: number.optional(),
  /** The login of whoever opened it. */
  openedBy: name.optional(),
});
export type IssueFilters = z.infer<typeof issueFiltersSchema>;

/**
 * `POST /api/issues/list`: a POST, so what is searched for is in no log of
 * AI Office's API.
 */
export const issueListRequestSchema = z.strictObject({
  /** One Floor's; every Floor's in use when absent. */
  floorId: name.optional(),
  filters: issueFiltersSchema.default({}),
  sort: z.enum(issueSorts).optional(),
  descending: z.boolean().default(false),
  /**
   * How many of each group to answer: none for a folded one. Working now
   * is always answered whole.
   */
  show: z
    .partialRecord(z.enum(workStates), z.number().int().min(0).max(20_000))
    .default({}),
});
export type IssueListRequest = z.input<typeof issueListRequestSchema>;

/** An Agent as the page names it. */
export const issueAgentSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.string(),
  avatar: avatarSchema.nullable(),
});
export type IssueAgent = z.infer<typeof issueAgentSchema>;

const linkSchema = z.object({ number, url: z.string() });

/** One issue in the list (FR-794). */
export const issueRowSchema = z.object({
  floorId: z.string(),
  issue: number,
  /** Redacted, and plain text: whoever opened it wrote it (FR-798). */
  title: z.string(),
  url: z.string(),
  state: z.enum(workStates),
  /** Something about it waits for the Owner, whatever its Work State. */
  needsYou: z.boolean(),
  /** What it waits for, in words; null when that says itself. */
  reason: z.string().nullable(),
  labels: z.array(z.string()),
  size: z.enum(issueSizes).nullable(),
  openedBy: z.string(),
  /** Another person's, which no Agent is given (FR-798). */
  fromSomeoneElse: z.boolean(),
  changedAt: at,
  stage: z.enum(pipelineStages).nullable(),
  /** Who is on it, or who it waits for: a review round has several. */
  agents: z.array(issueAgentSchema),
  /** The Owner's own choice of Agent for it, for where it is (FR-804). */
  assigned: z.object({ id: z.string(), name: z.string() }).nullable(),
  /** Since when they have been on it; null while no one is. */
  since: at.nullable(),
  /** The rounds of its review so far. */
  reviewRounds: z.number().int().min(0),
  /** Only what there is to open. */
  links: z.object({
    /** The Agent's live view, while it works. */
    liveView: z.string().nullable(),
    pullRequest: linkSchema.nullable(),
    preview: z.string().nullable(),
    branch: z.object({ name: z.string(), url: z.string() }).nullable(),
    plan: z.object({ batchId: number, path: z.string() }).nullable(),
    notices: z.array(z.object({ id: z.string(), title: z.string() })),
  }),
  /** Why it cannot be ticked and started; null when it can (FR-801). */
  cannotStart: z.string().nullable(),
  /**
   * What is true of it now: an action sent with an earlier one is not
   * taken, and answers what is true instead (FR-802).
   */
  mark: z.string(),
});
export type IssueRow = z.infer<typeof issueRowSchema>;

/** A Floor on the page, and how fresh its issues are (FR-797). */
export const issueFloorSchema = z.object({
  id: z.string(),
  name: z.string(),
  repository: z.string(),
  /** When GitHub was last read for it; null when it never was. */
  readAt: at.nullable(),
  /** Why the last reading failed, in plain words; null when it did not. */
  problem: z.string().nullable(),
});
export type IssueFloor = z.infer<typeof issueFloorSchema>;

export const issueListSchema = z.object({
  /** The Floors listed. */
  floors: z.array(issueFloorSchema),
  /** Every group, in order, with how many issues it has in all. */
  groups: z.array(
    z.object({
      state: z.enum(workStates),
      count: z.number().int().min(0),
      issues: z.array(issueRowSchema),
    }),
  ),
  /** What each filter can be set to, over every issue listed. */
  choices: z.object({
    agents: z.array(
      z.object({ id: z.string(), name: z.string(), floorId: z.string() }),
    ),
    labels: z.array(z.string()),
    batches: z.array(z.object({ id: number, floorId: z.string() })),
    openedBy: z.array(z.string()),
  }),
});
export type IssueList = z.infer<typeof issueListSchema>;

/** What a line of the timeline is about (FR-800). */
export const issueMomentKinds = [
  "picked_up",
  "triaged",
  "work",
  "pull_request",
  "review",
  "send_back",
  "qa",
  "docs",
  "notice",
  "choice",
  "merged",
  "closed",
] as const;
export type IssueMomentKind = (typeof issueMomentKinds)[number];

export const issueMomentSchema = z.object({
  /** Unique in the timeline. */
  key: z.string(),
  kind: z.enum(issueMomentKinds),
  at,
  /** Who did it: an Agent's name, "You", or "AI Office". */
  who: z.string(),
  /** What happened, in one plain sentence. */
  text: z.string(),
  /** Where it can be read: a page of AI Office's, or of GitHub's. */
  href: z.string().nullable(),
});
export type IssueMoment = z.infer<typeof issueMomentSchema>;

/** `GET /api/floors/:floorId/issues/:issue`: one issue's panel (FR-799). */
export const issueDetailSchema = z.object({
  floor: issueFloorSchema,
  issue: issueRowSchema,
  /** Its description, redacted; shown as text, never as HTML (FR-798). */
  body: z.string(),
  /** Whether that is only the first part of a very long one. */
  bodyCut: z.boolean(),
  /** What the Owner can do here that is offered elsewhere too (FR-802). */
  can: z.object({
    /** The questions triage asks about it; none when it asks nothing. */
    answer: z.array(z.string()),
    sendBack: z.boolean(),
    startAnyway: z.boolean(),
  }),
  timeline: z.array(issueMomentSchema),
  /** Older events may have been deleted by Retention (FR-800). */
  olderDeleted: z.boolean(),
});
export type IssueDetail = z.infer<typeof issueDetailSchema>;

/** An Agent the Owner may choose for an issue, or why not (FR-805). */
export const agentChoiceSchema = z.object({
  agent: issueAgentSchema,
  /** The Role's name, as the Office has it. */
  roleName: z.string(),
  /** Nothing is running or waiting for it. */
  free: z.boolean(),
  /** How many issues wait for it. */
  waiting: z.number().int().min(0),
  /** Whether it is the one chosen now. */
  chosen: z.boolean(),
  /** Why it is not offered: paused or leaving; null when it is. */
  cannot: z.string().nullable(),
  /** What the Owner should know before choosing it. */
  warnings: z.array(z.string()),
});
export type AgentChoice = z.infer<typeof agentChoiceSchema>;

/** `GET /api/floors/:floorId/issues/:issue/agents`. */
export const agentChoicesSchema = z.object({
  /** What the choice is for, in one sentence (FR-804). */
  purpose: z.string(),
  /** It is not started, so choosing opens the summary (FR-808). */
  startsIt: z.boolean(),
  /** Who is working on it now, whose work is handed over (FR-810). */
  working: z.object({ id: z.string(), name: z.string() }).nullable(),
  agents: z.array(agentChoiceSchema),
  mark: z.string(),
});
export type AgentChoices = z.infer<typeof agentChoicesSchema>;

const markSchema = z.string().min(1).max(200);

/** `PUT /api/floors/:floorId/issues/:issue/agent`. */
export const chooseAgentRequestSchema = z.strictObject({
  agentId: name,
  mark: markSchema,
  /** The Owner was told what handing over work under way means (FR-810). */
  handOver: z.boolean().default(false),
});
export type ChooseAgentRequest = z.input<typeof chooseAgentRequestSchema>;

/** `DELETE /api/floors/:floorId/issues/:issue/agent`. */
export const undoAgentRequestSchema = z.strictObject({ mark: markSchema });

/**
 * The header an action on one issue carries its `mark` in, on the routes
 * that are offered elsewhere too (FR-802).
 */
export const issueMarkHeader = "if-match";

export const issueErrorCodes = {
  notFound: "issue_not_found",
  /** It has changed since the page was read; nothing was done. */
  changed: "issue_changed",
  /** Someone is on it: say `handOver` to take their work from them. */
  underWay: "issue_under_way",
  /** What they did could not be saved, so nothing changed. */
  notSaved: "work_not_saved",
  /** That Agent may not be chosen for it. */
  agentRefused: "agent_refused",
  /** No Agent can be chosen for it, whoever it is. */
  issueRefused: "issue_refused",
} as const;
export type IssueErrorCode =
  (typeof issueErrorCodes)[keyof typeof issueErrorCodes];

/** `POST /api/issues/refresh`: a Floor's issues read again, or every Floor's. */
export const refreshIssuesRequestSchema = z.strictObject({
  floorId: name.optional(),
});

/** What an action refused as out of date answers. */
export const issueChangedSchema = z.object({
  error: z.literal(issueErrorCodes.changed),
  message: z.string(),
});

/** The actions of the Notice that an Assigned Agent is not available (FR-807). */
export const assignedAgentActions = {
  giveToSomeoneElse: "give_to_someone_else",
  letManagerChoose: "let_manager_choose",
} as const;

/** An Agent's own page, with its live view while it works. */
export const agentPath = (floorId: string, agentId: string): string =>
  `/floors/${encodeURIComponent(floorId)}/agents/${encodeURIComponent(agentId)}`;

/** What the page shows, as its address keeps it (FR-788, FR-795, FR-799). */
export interface IssuesPlace {
  /** Absent for All Floors. */
  readonly floorId?: string | undefined;
  readonly filters?: IssueFilters | undefined;
  readonly sort?: IssueSort | undefined;
  readonly descending?: boolean | undefined;
  /** The issue whose panel is open, with its Floor. */
  readonly open?:
    { readonly floorId: string; readonly issue: number } | undefined;
}

/**
 * A value as the web app's router reads it back: one that reads as
 * something other than text, such as the label "1.0", in quotes.
 */
const asText = (value: string): string => {
  try {
    JSON.parse(value);
    return JSON.stringify(value);
  } catch {
    return value;
  }
};

/** The address of the page as `place` has it. */
export function issuesPath(place: IssuesPlace = {}): string {
  const query = new URLSearchParams();
  const { filters = {} } = place;
  const put = (key: string, value: string | number | undefined): void => {
    if (value !== undefined && value !== "") {
      query.set(key, String(value));
    }
  };
  put("floor", place.floorId === undefined ? undefined : asText(place.floorId));
  put("q", filters.text === undefined ? undefined : asText(filters.text));
  put("state", filters.state);
  put("stage", filters.stage);
  put("agent", filters.agent);
  put("label", filters.label === undefined ? undefined : asText(filters.label));
  put("size", filters.size);
  put("batch", filters.batch);
  put(
    "by",
    filters.openedBy === undefined ? undefined : asText(filters.openedBy),
  );
  put("sort", place.sort);
  if (place.sort !== undefined && place.descending === true) {
    query.set("down", "1");
  }
  if (place.open !== undefined) {
    query.set("issue", `${place.open.floorId}:${String(place.open.issue)}`);
  }
  const text = query.toString();
  return text === "" ? "/issues" : `/issues?${text}`;
}

/** The place an address names; whatever is wrong in it is left out. */
export function issuesPlaceOf(
  query: Readonly<Record<string, unknown>>,
): IssuesPlace {
  const text = (key: string): string | undefined => {
    const value = query[key];
    return typeof value === "string" && value !== ""
      ? value.slice(0, maxSearchLength)
      : typeof value === "number"
        ? String(value)
        : undefined;
  };
  const oneOf = <Value extends string>(
    key: string,
    values: readonly Value[],
  ): Value | undefined => values.find((value) => value === text(key));
  const batch = Number(text("batch"));
  const filters: IssueFilters = Object.fromEntries(
    Object.entries({
      text: text("q"),
      state: oneOf("state", workStates),
      stage: oneOf("stage", pipelineStages),
      agent: text("agent"),
      label: text("label"),
      size: oneOf("size", issueSizes),
      batch: Number.isSafeInteger(batch) && batch > 0 ? batch : undefined,
      openedBy: text("by"),
    }).filter(([, value]) => value !== undefined),
  );
  const opened = /^(.+):(\d{1,9})$/.exec(text("issue") ?? "");
  const issue = Number(opened?.[2]);
  const sort = oneOf("sort", issueSorts);
  return {
    ...(text("floor") === undefined ? {} : { floorId: text("floor") }),
    filters,
    ...(sort === undefined ? {} : { sort, descending: text("down") === "1" }),
    ...(opened?.[1] === undefined || issue < 1
      ? {}
      : { open: { floorId: opened[1], issue } }),
  };
}
