import { z } from "zod";

// Merge Watch (its own PRD, FR-202 to FR-214; ADR 0024): how each Floor's
// default branch stands after what merged or was pushed to it. The server,
// the orchestrator and the web app share these.

/** How a Floor's default branch stands. */
export const mergeWatchStates = [
  /** The Owner turned Merge Watch off for the Floor. */
  "off",
  /** Nothing has been read from GitHub yet. */
  "starting",
  /** No check ran on the default branch: there is nothing to watch. */
  "no_ci",
  /** Watched, and not broken. */
  "watched",
  /** A check that passed before now fails. */
  "broken",
] as const;
export type MergeWatchState = (typeof mergeWatchStates)[number];

/** What the Floor's settings and wall board say of a branch with no CI. */
export const notWatchedText = "Not watched: no CI on the default branch";

/** How a Floor's default branch stands, as its wall board says. */
export const floorMergeWatchSchema = z.object({
  floorId: z.string(),
  state: z.enum(mergeWatchStates),
  /** The default branch. */
  branch: z.string(),
  /** The checks that broke it, while it is broken. */
  checks: z.array(z.object({ name: z.string(), url: z.string() })),
  /** Since when it has been broken; null while it is not. */
  brokenAt: z.iso.datetime({ offset: true }).nullable(),
  /** Pull requests held until it is green (FR-207). */
  held: z.array(z.number().int().positive()),
});
export type FloorMergeWatch = z.infer<typeof floorMergeWatchSchema>;

/** The actions of a "default branch is broken" Notice (FR-212). */
export const mergeWatchActions = {
  /** The GitHub App merges the revert pull request it opened. */
  mergeRevert: "merge_watch_merge_revert",
  /** Files an issue for a coder, at the front of the Floor's queue. */
  fix: "merge_watch_fix",
  /** Closes an unmerged revert; merges stay paused until it is green. */
  leave: "merge_watch_leave",
} as const;

/** What the Owner chose for a break (FR-212). */
export const mergeWatchChoices = ["revert", "fix", "leave"] as const;
export type MergeWatchChoice = (typeof mergeWatchChoices)[number];
