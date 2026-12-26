import { z } from "zod";

// Joint Batches (its own PRD, FR-323 to FR-336; ADR 0028): one Goal worked
// across several Floors. The Owner names them in the Manager chat, as in
// "/goal across web-shop: add gift cards to checkout"; the Floor it is typed
// on leads. Its Manager plans across the named Floors, each other Floor's
// Manager checks its own part, and once the Owner approves the Plan each
// Floor works its part as an ordinary Batch. The server, the orchestrator
// and the web app share these.

/** The most Floors a Joint Batch works, the leading one included (FR-324). */
export const maxJointFloors = 3;
/** The most issues a combined Plan holds. */
export const maxJointIssues = 20;
/** The longest note a combined Plan is sent back with. */
export const maxJointNoteLength = 2000;

/**
 * What the Owner asks for with "/goal across <Floor>, <Floor>: <Goal>"
 * (FR-323): the names as typed, and the Goal. Undefined for a Goal of one
 * Floor. Whether the names are Floors is checked by `jointFloorsOf`.
 */
export function readJointGoal(
  words: string,
): { readonly names: readonly string[]; readonly goal: string } | undefined {
  const match = /^across\s+([^:\n]*):([\s\S]*)$/i.exec(words.trim());
  if (match === null) {
    return undefined;
  }
  return {
    names: (match[1] ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== ""),
    goal: (match[2] ?? "").trim(),
  };
}

/** Why a Recurring Goal cannot be a Joint Batch (FR-324). */
export const noRecurringJointGoal =
  'A Recurring Goal works its own Floor only. For work across several Floors, type "/goal across …" in the Manager chat.';

/** Whether `words` ask for a Joint Batch, with or without "/goal". */
export const asksForJointBatch = (words: string): boolean =>
  readJointGoal(words.trim().replace(/^\/goal\s+/i, "")) !== undefined;

/** The most a Manager may ask to read at once. */
export const maxJointReads = 10;

/**
 * What a Manager may read while it plans or checks (FR-325): a repository's
 * file paths, or one file. The Floor is matched by plain code.
 */
export const jointReadSchema = z.object({
  floor: z.string().min(1).max(200),
  tool: z.enum(["list_files", "read_file"]),
  /** The file; or the directory to list, the whole repository without it. */
  path: z.string().max(1000).optional(),
});
export type JointRead = z.infer<typeof jointReadSchema>;

const readsSchema = z.object({
  decision: z.literal("read"),
  reads: z.array(jointReadSchema).min(1).max(maxJointReads),
});

/** One issue of a combined Plan, as the leading Manager drafts it (FR-326). */
export const jointIssueDraftSchema = z.object({
  /** Its name in the Plan, which `dependsOn` uses. */
  id: z.string().trim().min(1).max(20),
  floor: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(10_000),
  acceptanceCriteria: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
  dependsOn: z.array(z.string().trim().min(1).max(20)).max(maxJointIssues),
  files: z.array(z.string().trim().min(1).max(500)).max(50).default([]),
});
export type JointIssueDraft = z.infer<typeof jointIssueDraftSchema>;

export const jointPlanDraftSchema = z.object({
  decision: z.literal("plan"),
  summary: z.string().trim().min(1).max(2000),
  /** Another Floor the Goal would need, in words: it adds none. */
  suggestion: z.string().trim().max(500).optional(),
  issues: z.array(jointIssueDraftSchema).min(1).max(maxJointIssues),
});
export type JointPlanDraft = z.infer<typeof jointPlanDraftSchema>;

/** The leading Manager's answer: something to read first, or the Plan. */
export const jointPlanAnswerSchema = z.discriminatedUnion("decision", [
  readsSchema,
  jointPlanDraftSchema,
]);

/** Another Floor's Manager's answer on its own part (FR-327). */
export const jointCheckAnswerSchema = z.discriminatedUnion("decision", [
  readsSchema,
  z.object({
    decision: z.literal("check"),
    concerns: z.array(z.string().trim().min(1).max(500)).max(10),
  }),
]);

/**
 * Where a Joint Batch is. `planning` and `awaiting_approval` are of its
 * latest version; one approved before (`approvedVersion`) carries on
 * meanwhile, with nothing new started (FR-333).
 */
export const jointBatchStatuses = [
  "planning",
  "awaiting_approval",
  "in_progress",
  /** Every issue is closed, or was stopped with it. */
  "finished",
  /** The Owner stopped it (FR-334). */
  "stopped",
  /** The Owner discarded its first Plan. */
  "discarded",
  /** It could not be planned: nothing was filed. */
  "not_planned",
] as const;
export type JointBatchStatus = (typeof jointBatchStatuses)[number];

export const jointBatchStatusLabels: Record<JointBatchStatus, string> = {
  planning: "Planning",
  awaiting_approval: "Awaiting approval",
  in_progress: "In progress",
  finished: "Finished",
  stopped: "Stopped",
  discarded: "Discarded",
  not_planned: "Not planned",
};

/** Where one of its issues is. */
export const jointIssueStates = [
  /** In a Plan not approved yet, or about to be filed. */
  "planned",
  /** Filed, and not started: it waits for others, or for its turn. */
  "waiting",
  "working",
  /** Closed by a merged pull request. */
  "merged",
  /** At `needs-human`, or closed without a merged pull request (FR-332). */
  "failed",
  /** Left out of a later version, or stopped, before it started. */
  "dropped",
] as const;
export type JointIssueState = (typeof jointIssueStates)[number];

export const jointIssueStateLabels: Record<JointIssueState, string> = {
  planned: "Planned",
  waiting: "Waiting",
  working: "In progress",
  merged: "Merged",
  failed: "Needs you",
  dropped: "Dropped",
};

const count = z.number().int().positive();

/** A Floor a Joint Batch works on, as every viewer is shown it. */
export const jointFloorSchema = z.object({
  id: z.string(),
  name: z.string(),
});

export const jointIssueSchema = z.object({
  /** Its number in the Joint Batch, which `dependsOn` uses. */
  key: count,
  floorId: z.string(),
  title: z.string(),
  body: z.string(),
  acceptanceCriteria: z.array(z.string()),
  dependsOn: z.array(count),
  state: z.enum(jointIssueStates),
  /** Its issue on GitHub, once filed. */
  issue: z.object({ number: count, url: z.string() }).nullable(),
  batchId: count.nullable(),
  pullRequest: z.object({ number: count, url: z.string() }).nullable(),
});
export type JointIssue = z.infer<typeof jointIssueSchema>;

/** What another Floor's Manager said of its part (FR-327). */
export const jointCheckSchema = z.object({
  floorId: z.string(),
  agentId: z.string(),
  manager: z.string(),
  concerns: z.array(z.string()),
});
export type JointCheck = z.infer<typeof jointCheckSchema>;

/** A Joint Batch, as each of its Floors' whiteboards shows it (FR-335). */
export const jointBatchSchema = z.object({
  id: count,
  /** The Floor its Goal was typed on, whose whiteboard has the choices. */
  leadFloorId: z.string(),
  floors: z.array(jointFloorSchema),
  goal: z.string(),
  status: z.enum(jointBatchStatuses),
  /** The version shown; null while the first is planned. */
  version: count.nullable(),
  approvedVersion: count.nullable(),
  summary: z.string(),
  suggestion: z.string(),
  /** The note this version answers; null without one. */
  note: z.string().nullable(),
  checks: z.array(jointCheckSchema),
  /** Every issue: those of earlier versions that started, then this one's. */
  issues: z.array(jointIssueSchema),
  /** Why it was not planned, or could not be planned again; null otherwise. */
  problem: z.string().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type JointBatch = z.infer<typeof jointBatchSchema>;

export const jointBatchListSchema = z.object({
  jointBatches: z.array(jointBatchSchema),
});
export type JointBatchList = z.infer<typeof jointBatchListSchema>;

/** Approving, or discarding, the version the Owner read. */
export const jointVersionRequestSchema = z.strictObject({ version: count });
/** Sending it back with a note (FR-328). */
export const jointChangesRequestSchema = z.strictObject({
  version: count,
  note: z.string().trim().min(1).max(maxJointNoteLength),
});

export const jointBatchErrorCodes = {
  notFound: "joint_batch_not_found",
  /** Not where the choice can be made, such as one already approved. */
  notNow: "joint_batch_not_now",
  /** A later version is there: read it first. */
  changed: "joint_batch_changed",
} as const;
export type JointBatchErrorCode =
  (typeof jointBatchErrorCodes)[keyof typeof jointBatchErrorCodes];

/** The actions of a Joint Batch's Notices. */
export const jointBatchActions = {
  /** Opens the leading Floor's whiteboard. */
  open: "joint_batch_open",
  replan: "joint_batch_replan",
  stop: "joint_batch_stop",
} as const;

/** What a `joint_batch.changed` event tells of. */
export const jointBatchChanges = [
  "planning",
  "planned",
  "not_planned",
  "approved",
  "discarded",
  "failed",
  "recovered",
  "stopped",
  "finished",
] as const;
export type JointBatchChange = (typeof jointBatchChanges)[number];
