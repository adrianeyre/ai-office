import type { OfficeEvent, StoredEvent } from "@ai-office/events";
import {
  inProgressLabel,
  isPipelineStage,
  type PipelineStage,
  type ReportStage,
  type WaitingPlace,
} from "@ai-office/shared";

// An issue's course (Bottleneck Report PRD, FR-617 to FR-619): where it was
// from being picked up until it finished, worked out from its recorded
// events alone. An Agent works it while it holds the issue; otherwise it
// waits, at its Stage or for the Owner. The Owner may move an issue on
// GitHub, which no event records: the next event then says where it came
// from, and time that cannot be placed is unknown rather than guessed.

/** The events a course is read from. */
export const courseTypes = [
  "issue.picked_up",
  "issue.triaged",
  "issue.flagged",
  "issue.label_changed",
  "notice.raised",
  "review.posted",
  "qa.reported",
  "design.reported",
] as const satisfies readonly OfficeEvent["type"][];

/** A stretch of an issue's time in one place. */
export interface Stretch {
  /** Null when no event explains it. */
  readonly place: WaitingPlace | null;
  /** Whether an Agent held the issue. */
  readonly working: boolean;
  /** The Agent that did, when its event names one. */
  readonly agentId: string | null;
  readonly from: number;
  readonly to: number;
  /** After a send-back, until the issue goes on past where it had been. */
  readonly rework: boolean;
  /** Waiting for the Owner, sent there from this Stage. */
  readonly sentFrom: ReportStage | null;
}

export interface Course {
  readonly stretches: readonly Stretch[];
  /** The highest round of each, 0 for none. */
  readonly rounds: {
    readonly review: number;
    readonly qa: number;
    readonly design: number;
  };
}

const placeOf: Readonly<Record<PipelineStage, WaitingPlace>> = {
  "needs-work": "work",
  "needs-review": "review",
  "needs-qa": "qa",
  "needs-docs": "docs",
  "ready-to-merge": "merge",
  "needs-human": "owner",
};
const order: readonly WaitingPlace[] = [
  "work",
  "review",
  "qa",
  "docs",
  "merge",
];
const stageOf = (place: WaitingPlace | null): ReportStage | null =>
  place === null || place === "merge" || place === "owner" ? null : place;

interface Open {
  place: WaitingPlace | null;
  held: boolean;
  agentId: string | null;
  from: number;
  to: number;
}

/** The course of one issue whose events are `events`, oldest first. */
export function courseOf(
  events: readonly StoredEvent[],
  finishedAt: Date,
): Course {
  const end = finishedAt.getTime();
  const made: Open[] = [];
  /** Where its labels last said it is; null when that is not known. */
  let stage: WaitingPlace | null = null;
  /** The Agent holding it; undefined when none is. */
  let holder: string | null | undefined;
  /** It waits for an answer from the Owner, wherever its labels are. */
  let asked = false;
  let at: number | undefined;
  const rounds = { review: 0, qa: 0, design: 0 };

  /** Closes the stretch until `now`, as things stood. */
  const until = (now: number): void => {
    if (at !== undefined && now > at) {
      made.push({
        place: holder === undefined && asked ? "owner" : stage,
        held: holder !== undefined,
        agentId: holder ?? null,
        from: at,
        to: now,
      });
    }
    at = now;
  };
  /** The issue proves to have been at `place` since it was last placed. */
  const provedAt = (place: WaitingPlace): void => {
    for (const stretch of made.toReversed()) {
      if (stretch.place !== null) {
        break;
      }
      // Held, so its Agent worked there. Waiting is not known to have been.
      if (stretch.held) {
        stretch.place = place;
      }
    }
  };

  for (const { event, occurredAt } of events) {
    const now = Math.min(occurredAt.getTime(), end);
    switch (event.type) {
      case "issue.picked_up":
        until(now);
        break;
      case "issue.triaged":
        until(now);
        asked = event.outcome === "unclear";
        break;
      case "issue.flagged":
        until(now);
        asked = true;
        break;
      case "notice.raised":
        if (event.kind === "action" && at !== undefined) {
          until(now);
          asked = true;
        }
        break;
      case "issue.label_changed": {
        if (event.to === inProgressLabel) {
          until(now);
          // No Agent works at these: it was moved back on GitHub.
          if (stage === "owner" || stage === "merge") {
            stage = null;
          }
          holder = event.agentId ?? null;
          asked = false;
        } else if (event.from === inProgressLabel) {
          until(now);
          holder = undefined;
        } else {
          const from =
            event.from !== null && isPipelineStage(event.from)
              ? placeOf[event.from]
              : null;
          if (from !== stage && at !== undefined) {
            // Moved on GitHub at a time no event tells.
            stage = null;
          }
          until(now);
          if (from !== null) {
            provedAt(from);
          }
          stage =
            event.to !== null && isPipelineStage(event.to)
              ? placeOf[event.to]
              : null;
          holder = undefined;
          asked = false;
        }
        break;
      }
      case "review.posted":
        rounds.review = Math.max(rounds.review, event.round);
        break;
      case "qa.reported":
        rounds.qa = Math.max(rounds.qa, event.round);
        break;
      case "design.reported":
        rounds.design = Math.max(rounds.design, event.round);
        break;
      default:
        break;
    }
  }
  if (at !== undefined && at < end) {
    until(end);
  }

  let furthest = -1;
  let rework = false;
  let last: ReportStage | null = null;
  return {
    rounds,
    stretches: made.map(({ held, ...stretch }) => {
      const step = stretch.place === null ? -1 : order.indexOf(stretch.place);
      if (step !== -1) {
        if (step > furthest) {
          rework = false;
          furthest = step;
        } else if (step < furthest) {
          rework = true;
        }
      }
      last = stageOf(stretch.place) ?? last;
      return {
        ...stretch,
        working: held && stageOf(stretch.place) !== null,
        // Waiting for the Owner is not rework.
        rework: rework && stretch.place !== "owner",
        sentFrom: stretch.place === "owner" ? last : null,
      };
    }),
  };
}
