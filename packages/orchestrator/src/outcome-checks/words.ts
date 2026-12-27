import {
  floorOutcomeChecksPath,
  outcomeActions,
  outcomeFigure,
  outcomeNoCause,
  outcomeText,
  type NewNotice,
} from "@ai-office/shared";

import { clip } from "../merge-watch/words.ts";
import type { OutcomeRecord } from "./store.ts";

// What Outcome Checks say (their PRD, FR-519 to FR-523). A result is the
// figure against the target, and every one says that it shows no cause.

interface Floor {
  readonly id: string;
  readonly name: string;
}
type Said = Pick<OutcomeRecord, "title" | "outcome">;

/** The figures and the target, in words: `52% before, 63% now, …`. */
export const figuresText = ({
  outcome,
  before,
  after,
}: Pick<OutcomeRecord, "outcome" | "before" | "after">): string => {
  const { unit, target, direction } = outcome;
  const goal = `for ${direction === "at_least" ? "at least" : "at most"} ${outcomeFigure(target, unit)}`;
  return [
    ...(before === null ? [] : [`${outcomeFigure(before, unit)} before`]),
    after === null ? "no figure now" : `${outcomeFigure(after, unit)} now`,
    goal,
  ].join(", ");
};

/** Without Deployments, only the Owner knows when it is live (FR-519). */
export const liveNotice = (
  floor: Floor,
  { title, outcome }: Said,
): NewNotice => ({
  kind: "action",
  title: clip(`${floor.name}: is “${title}” live?`, 200),
  floorId: floor.id,
  details: `All its issues are merged. AI Office does not deploy this Floor, so it cannot see when they are live. Say when they are, and it asks for the figure ${String(outcome.days)} ${outcome.days === 1 ? "day" : "days"} later.\n\n${outcomeText(outcome)}`,
  actions: [{ id: outcomeActions.live, label: "It is live now" }],
});

export const askNotice = (
  floor: Floor,
  { title, outcome }: Said,
): NewNotice => ({
  kind: "action",
  title: clip(`${floor.name}: did “${title}” do what it was for?`, 200),
  floorId: floor.id,
  details: `${outcomeText(outcome)}\n\nThe day has come. Give the figure now and, if you know it, the one before. Without an answer in 14 days the result is that nobody can tell.`,
  actions: [
    {
      id: outcomeActions.figures,
      label: "Give the figures",
      href: floorOutcomeChecksPath(floor.id),
    },
    { id: outcomeActions.cantTell, label: "I can't tell" },
  ],
});

export const resultNotice = (
  floor: Floor,
  record: Pick<
    OutcomeRecord,
    "title" | "outcome" | "before" | "after" | "result"
  >,
): NewNotice => {
  const { title, outcome, result } = record;
  const said =
    result === "met"
      ? "met its target"
      : result === "missed"
        ? "missed its target"
        : "cannot be told";
  return {
    kind: "info",
    title: clip(
      result === "cant_tell"
        ? `${floor.name}: whether “${title}” met its target ${said}`
        : `${floor.name}: “${title}” ${said}`,
      200,
    ),
    floorId: floor.id,
    details: `${outcome.measure}: ${figuresText(record)}.\n\n${outcomeNoCause}${result === "missed" ? " No work was started." : ""}`,
  };
};
