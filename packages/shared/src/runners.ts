import { z } from "zod";

// Runners (Remote sandbox runners PRD, FR-574 to FR-587; ADR 0037): the
// Owner's other machines, which run sandboxes for AI Office and connect
// outwards to it. Shared by the server's routes, its end of a Runner's
// connection, the Runner's own program and the web page.

/** Both ends must speak the same version of the connection. */
export const runnerProtocol = 1;
/** Where a Runner swaps its code for a key, and where it connects. */
export const runnerEnrolPath = "/api/runner/enrol";
export const runnerLinkPath = "/api/runner/link";

/** How long a code works. */
export const runnerCodeMs = 15 * 60_000;
/** How often a Runner says that it is alive, and how long is too long. */
export const runnerAliveMs = 15_000;
export const runnerLostMs = 2 * 60_000;
/** How many codes may wait to be used at once. */
export const maxWaitingRunnerCodes = 20;

export const defaultRunnerCapacity = 2;
export const maxRunnerCapacity = 32;

/** The Stages whose sandboxes run on Runners. */
export const runnerStages = ["work", "qa", "docs"] as const;
export type RunnerStage = (typeof runnerStages)[number];

const capacitySchema = z
  .int("Sandboxes at once must be a whole number.")
  .min(1, "A machine runs at least 1 sandbox at once.")
  .max(
    maxRunnerCapacity,
    `A machine runs at most ${String(maxRunnerCapacity)} sandboxes at once.`,
  );

/** What the Owner says to enrol a machine. */
export const newRunnerSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1, "Name the machine.")
    .max(60, "A machine's name has at most 60 characters."),
  capacity: capacitySchema.default(defaultRunnerCapacity),
});
export type NewRunner = z.infer<typeof newRunnerSchema>;

/** The code made for it, shown once. */
export const runnerCodeSchema = z.object({
  name: z.string(),
  code: z.string(),
  expiresAt: z.iso.datetime(),
});
export type RunnerCode = z.infer<typeof runnerCodeSchema>;

export const changeRunnerSchema = z.strictObject({ capacity: capacitySchema });
export type ChangeRunner = z.infer<typeof changeRunnerSchema>;

/** A machine, as the Owner sees it. */
export const runnerSchema = z.object({
  id: z.string(),
  name: z.string(),
  capacity: z.int(),
  connected: z.boolean(),
  /** Why it is given no work though connected; null when it is ready. */
  problem: z.string().nullable(),
  enrolledAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime().nullable(),
  running: z.array(
    z.object({
      lease: z.int(),
      floorId: z.string(),
      issue: z.int(),
      agentId: z.string(),
      stage: z.enum(runnerStages),
      startedAt: z.iso.datetime(),
    }),
  ),
});
export type Runner = z.infer<typeof runnerSchema>;
export const runnersSchema = z.object({ runners: z.array(runnerSchema) });
export type Runners = z.infer<typeof runnersSchema>;

export const runnerErrorCodes = {
  notFound: "runner_not_found",
  nameTaken: "runner_name_taken",
  tooManyCodes: "runner_too_many_codes",
  badCode: "runner_bad_code",
  notLinux: "runner_not_linux",
} as const;
export type RunnerErrorCode =
  (typeof runnerErrorCodes)[keyof typeof runnerErrorCodes];

/** What a machine sends to enrol. */
export const enrolRunnerSchema = z.strictObject({
  code: z.string().min(1).max(100),
  /** Node's `process.platform`: `linux`, `darwin`, … */
  platform: z.string().min(1).max(30),
});
export type EnrolRunner = z.infer<typeof enrolRunnerSchema>;
/** What it gets back; the key is never sent again. */
export const enrolledRunnerSchema = z.object({
  id: z.string(),
  name: z.string(),
  key: z.string(),
});
export type EnrolledRunner = z.infer<typeof enrolledRunnerSchema>;

/** What a Runner can do now, said as it connects and as it is alive. */
const readinessSchema = z.object({
  /** Why it can hold no sandbox within AI Office's limits; null if it can. */
  problem: z.string().max(500).nullable(),
  /** The sandbox images it has. */
  images: z.array(z.string().max(200)).max(20),
});
export type RunnerReadiness = z.infer<typeof readinessSchema>;

/** A Runner's first message on each connection. */
export const runnerHelloSchema = z.object({
  type: z.literal("hello"),
  protocol: z.int(),
  platform: z.string().max(30),
  /** The session it was in, and the last frame it had of it. */
  session: z.string().max(100).nullable(),
  received: z.int().nonnegative(),
  readiness: readinessSchema,
});
export type RunnerHello = z.infer<typeof runnerHelloSchema>;

/** Later messages: that it is alive, or stopping. */
export const runnerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("alive"),
    /** The leases it holds sandboxes for. */
    leases: z.array(z.int()).max(1000),
    readiness: readinessSchema,
  }),
  z.object({ type: z.literal("stopping") }),
]);
export type RunnerMessage = z.infer<typeof runnerMessageSchema>;

/** What AI Office says back. */
export const officeMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("welcome"),
    session: z.string(),
    /** Whether it goes on with the session the Runner named. */
    resumed: z.boolean(),
    received: z.int().nonnegative(),
  }),
  /** Those of the leases it named that it does not hold. */
  z.object({ type: z.literal("alive"), ended: z.array(z.int()) }),
]);
export type OfficeMessage = z.infer<typeof officeMessageSchema>;
