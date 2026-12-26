import type { NewNotice } from "@ai-office/shared";
import { jointBatchActions } from "@ai-office/shared";

import type { FloorRecord } from "../floors/store.ts";
import type { HeldBack } from "./plan.ts";
import type {
  JointBatchRecord,
  JointIssueRecord,
  JointPlanItem,
  JointPlanRecord,
} from "./store.ts";

// What a Joint Batch writes (its PRD, FR-328, FR-329, FR-332): its issues on
// GitHub, its Notices and what the Manager chat says of it.

export const clip = (text: string, length: number): string =>
  text.length <= length ? text : `${text.slice(0, length - 1)}…`;

const listed = (all: readonly string[]): string =>
  all.length <= 1
    ? (all[0] ?? "")
    : `${all.slice(0, -1).join(", ")} and ${all.at(-1) ?? ""}`;

/** The leading Floor's whiteboard, opened on the Joint Batch. */
export const jointBatchPath = (floorId: string, id: number): string =>
  `/floors/${encodeURIComponent(floorId)}/whiteboard?joint=${String(id)}`;

/** `web-shop #12`: an issue filed, with its Floor. */
const onFloor = (
  filed: Pick<JointIssueRecord, "floorId" | "issue">,
  floorName: (floorId: string) => string,
): string => `${floorName(filed.floorId)} #${String(filed.issue)}`;

/** The body of an issue filed for a combined Plan (FR-329). */
export function jointIssueBody(input: {
  readonly manager: string;
  readonly lead: Pick<FloorRecord, "name">;
  readonly goal: string;
  readonly item: JointPlanItem;
  /** The issues filed for those it depends on, as GitHub links them. */
  readonly blockedBy: readonly string[];
}): string {
  const { item } = input;
  return [
    "## Context",
    "",
    `Filed by ${input.manager}, the Manager of ${input.lead.name}, for the Owner's Goal across several Floors:`,
    "",
    ...input.goal
      .trim()
      .slice(0, 1000)
      .split("\n")
      .map((line) => (line.trim() === "" ? ">" : `> ${line}`)),
    "",
    "## What to build",
    "",
    item.body.trim(),
    "",
    "## Acceptance criteria",
    "",
    ...item.acceptanceCriteria.map((criterion) => `- [ ] ${criterion}`),
    "",
    "## Blocked by",
    "",
    ...(input.blockedBy.length === 0
      ? ["None: it can start at once."]
      : input.blockedBy.map((reference) => `- ${reference}`)),
    "",
  ].join("\n");
}

/** The note on an issue filed for a combined Plan. */
export const jointIssueNote = (id: number, version: number): string =>
  [
    "### Filed for a Joint Batch",
    "",
    `The Owner approved version ${String(version)} of the Plan of Joint Batch ${String(id)}, which this issue is part of. This Floor's own Agents work it, by this Floor's rules.`,
    "",
  ].join("\n");

/** The note on an issue filed and not started, once it is left out. */
export const jointDroppedNote = (id: number, why: string): string =>
  [
    "### No longer worked",
    "",
    `Joint Batch ${String(id)} no longer works this issue: ${why}. Nothing starts on it. Close it, or remove its ai-office label and add it again yourself to have it worked.`,
    "",
  ].join("\n");

/** Asks the Owner to read a combined Plan (FR-328). */
export const planNotice = (
  joint: JointBatchRecord,
  plan: JointPlanRecord,
  floors: readonly Pick<FloorRecord, "name">[],
): NewNotice => ({
  kind: "action",
  title: clip(
    `Plan awaiting approval: Joint Batch ${String(joint.id)} across ${listed(floors.map(({ name }) => name))}, ${String(plan.items.length)} issue${plan.items.length === 1 ? "" : "s"}`,
    200,
  ),
  floorId: joint.leadFloorId,
  actions: [
    {
      id: jointBatchActions.open,
      label: "Open Plan",
      href: jointBatchPath(joint.leadFloorId, joint.id),
    },
  ],
});

/** Says what merged and what waits, and offers the choices (FR-332). */
export function heldBackNotice(input: {
  readonly joint: JointBatchRecord;
  readonly held: HeldBack;
  readonly items: readonly JointPlanItem[];
  readonly issues: readonly JointIssueRecord[];
  readonly floorName: (floorId: string) => string;
}): NewNotice {
  const { joint, held, items, issues, floorName } = input;
  const merged = issues.filter(({ state }) => state === "merged");
  const waiting = held.waiting.map((key) => {
    const filed = issues.find((issue) => issue.key === key);
    return filed === undefined
      ? (items.find((item) => item.key === key)?.title ?? "")
      : onFloor(filed, floorName);
  });
  const some = (names: readonly string[]): string =>
    names.length <= 3
      ? listed(names)
      : `${names.slice(0, 3).join(", ")} and ${String(names.length - 3)} more`;
  return {
    kind: "action",
    title: clip(
      [
        `Joint Batch ${String(joint.id)}: ${some(held.failed.map((issue) => onFloor(issue, floorName)))} ${held.failed.length === 1 ? "needs" : "need"} you.`,
        `Merged: ${merged.length === 0 ? "nothing yet" : some(merged.map((issue) => onFloor(issue, floorName)))}.`,
        `Waiting: ${waiting.length === 0 ? "nothing" : some(waiting)}.`,
      ].join(" "),
      200,
    ),
    floorId: joint.leadFloorId,
    links: [...held.failed, ...merged]
      .map((issue) => ({
        label: clip(
          `${onFloor(issue, floorName)}${issue.state === "merged" ? " (merged)" : ""}`,
          60,
        ),
        url: issue.url,
      }))
      .slice(0, 10),
    actions: [
      {
        id: jointBatchActions.open,
        label: "Open the Joint Batch",
        href: jointBatchPath(joint.leadFloorId, joint.id),
      },
      { id: jointBatchActions.replan, label: "Replan the rest" },
      { id: jointBatchActions.stop, label: "Stop the Joint Batch" },
    ],
  };
}

/** A combined Plan, as the Manager chat says it. */
export function planMessage(input: {
  readonly joint: JointBatchRecord;
  readonly plan: JointPlanRecord;
  readonly floorName: (floorId: string) => string;
  readonly problem?: string | undefined;
}): string {
  const { joint, plan, floorName } = input;
  const at = new Map(plan.items.map(({ key }, index) => [key, index + 1]));
  const checked = plan.checks.map(({ floorId, manager, concerns }) => {
    const said =
      concerns.length === 0
        ? "no concerns"
        : concerns.length === 1
          ? "one concern, which I considered"
          : `${String(concerns.length)} concerns, which I considered`;
    return `${manager} checked ${floorName(floorId)}'s part: ${said}.`;
  });
  return [
    `Joint Batch ${String(joint.id)}: here is its Plan (version ${String(plan.version)}).`,
    "",
    plan.summary,
    "",
    ...plan.items.map(({ title, floorId, dependsOn }, index) => {
      const after = dependsOn.map((key) => {
        const position = at.get(key);
        return position === undefined ? `J${String(key)}` : String(position);
      });
      return `${String(index + 1)}. ${floorName(floorId)}: ${title}${after.length === 0 ? "" : ` (after ${listed(after)})`}`;
    }),
    "",
    ...checked,
    ...(plan.suggestion === ""
      ? []
      : [
          "",
          `Another Floor may be needed: ${plan.suggestion} To add one, send the Goal again with its name in it.`,
        ]),
    "",
    "Nothing is filed until you approve it on this Floor's whiteboard, where you can also send it back or discard it.",
  ].join("\n");
}
