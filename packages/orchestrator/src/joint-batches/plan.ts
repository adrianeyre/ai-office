import {
  maxJointFloors,
  type JointIssueState,
  type JointPlanDraft,
} from "@ai-office/shared";

import type { FloorRecord } from "../floors/store.ts";
import { asksForOnePullRequest } from "../manager/commands.ts";
import type { ParsedAnswer } from "../review/verdict.ts";
import type { JointIssueRecord, JointPlanItem } from "./store.ts";

// What plain code settles of a Joint Batch (its PRD): which Floors the
// Owner's words name (FR-323, FR-324), whether a combined Plan can be worked
// (FR-326), and what waits when an issue fails (FR-332). No model has a say
// in any of it.

/** The Floors a Goal names, the leading one first; or why it is refused. */
export type JointFloors =
  | { readonly ok: true; readonly floors: readonly FloorRecord[] }
  | { readonly ok: false; readonly hint: string };

const same = (a: string, b: string): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

const quotedName = (name: string): string =>
  `"${name.replaceAll(/\s+/g, " ").slice(0, 100)}"`;

/**
 * The Floors `names` are, by name or id, with `lead` always first; or why
 * the Goal is refused, before any model is asked.
 */
export function jointFloorsOf(
  lead: FloorRecord,
  asked: { readonly names: readonly string[]; readonly goal: string },
  floors: readonly FloorRecord[],
): JointFloors {
  const refused = (hint: string): JointFloors => ({ ok: false, hint });
  const example = `such as "/goal across web-shop: add gift cards to checkout"`;
  if (asked.goal === "") {
    return refused(`Say what you want after the colon, ${example}.`);
  }
  if (asksForOnePullRequest(asked.goal)) {
    return refused(
      "A Goal across Floors cannot go in one pull request: each repository has its own. Send it again without that, and each issue gets a pull request on its Floor.",
    );
  }
  const inUse = floors.filter(({ archivedAt }) => archivedAt === null);
  const found: FloorRecord[] = [lead];
  for (const name of asked.names) {
    const byId = inUse.find(({ id }) => same(id, name));
    const byName = inUse.filter((floor) => same(floor.name, name));
    if (byId === undefined && byName.length > 1) {
      return refused(
        `${String(byName.length)} Floors are called ${quotedName(name)}: name the one you mean by its id, ${byName.map(({ id }) => id).join(" or ")}.`,
      );
    }
    const floor = byId ?? byName[0];
    if (floor === undefined) {
      return refused(
        `No Floor in use is called ${quotedName(name)}. ${
          inUse.length <= 1
            ? "This is the only Floor."
            : `The other Floors are ${[...inUse]
                .sort((one, two) => one.name.localeCompare(two.name))
                .filter(({ id }) => id !== lead.id)
                .map((other) => other.name)
                .join(", ")}.`
        }`,
      );
    }
    if (!found.some(({ id }) => id === floor.id)) {
      found.push(floor);
    }
  }
  if (found.length === 1) {
    return refused(
      `Name at least one Floor besides ${lead.name}, ${example}. For work on this Floor alone, type "/goal" with what you want.`,
    );
  }
  if (found.length > maxJointFloors) {
    return refused(
      `One Goal can be worked across at most ${String(maxJointFloors)} Floors, this one included, and this one names ${String(found.length)}. Split it into Goals of fewer Floors.`,
    );
  }
  return { ok: true, floors: found };
}

/** The Floor a model named, among those it may name. */
export const namedFloor = (
  floors: readonly FloorRecord[],
  name: string,
): FloorRecord | undefined =>
  floors.find((floor) => same(floor.id, name) || same(floor.name, name));

/** What a Manager calls an issue already filed, such as `J3`. */
export const filedId = (key: number): string => `J${String(key)}`;

/** What a new version of the Plan may build on. */
export interface JointPlanBasis {
  /** The Floors the Owner named, the leading one first. */
  readonly floors: readonly FloorRecord[];
  /** Issues filed and not started, which it may keep, by their items. */
  readonly unstarted: readonly JointPlanItem[];
  /** The keys of those started, which it may only depend on. */
  readonly started: readonly number[];
  /** The first key free for a new issue. */
  readonly nextKey: number;
}

/**
 * The combined Plan of a Manager's draft, its issues in an order where each
 * comes after those it depends on (FR-326); or what is wrong with it.
 */
export function checkedJointPlan(
  draft: JointPlanDraft,
  basis: JointPlanBasis,
): ParsedAnswer<readonly JointPlanItem[]> {
  const { floors } = basis;
  const problems: string[] = [];
  const names = floors.map(({ name }) => name).join(", ");
  const keys = new Map<string, number>(
    basis.started.map((key) => [filedId(key).toLowerCase(), key]),
  );
  const started = new Set(keys.keys());
  const items: { item: JointPlanItem; dependsOn: readonly string[] }[] = [];
  let next = basis.nextKey;
  for (const issue of draft.issues) {
    const id = issue.id.toLowerCase();
    if (started.has(id)) {
      problems.push(
        `${issue.id} has started, so it is not planned again: depend on it only.`,
      );
      continue;
    }
    if (keys.has(id)) {
      problems.push(
        `${issue.id} is planned twice: give each issue its own id.`,
      );
      continue;
    }
    const floor = namedFloor(floors, issue.floor);
    if (floor === undefined) {
      problems.push(
        `${issue.id} is on "${issue.floor.replaceAll(/\s+/g, " ")}", which the Owner did not name: plan only for ${names}. If the Goal needs another Floor, say so in "suggestion".`,
      );
      continue;
    }
    const kept = basis.unstarted.find(
      ({ key }) => filedId(key).toLowerCase() === id,
    );
    if (kept !== undefined && kept.floorId !== floor.id) {
      problems.push(`${issue.id} is filed on another Floor: it stays there.`);
      continue;
    }
    const key = kept?.key ?? next;
    next += kept === undefined ? 1 : 0;
    keys.set(id, key);
    items.push({
      // One kept stays as it is filed; only its order may change.
      item: kept ?? {
        key,
        floorId: floor.id,
        title: issue.title.replaceAll(/\s+/g, " ").trim(),
        body: issue.body,
        acceptanceCriteria: issue.acceptanceCriteria,
        dependsOn: [],
        files: issue.files,
      },
      dependsOn: issue.dependsOn,
    });
  }
  const planned = items.map(({ item, dependsOn }): JointPlanItem => {
    const on: number[] = [];
    for (const id of dependsOn) {
      const key = keys.get(id.trim().toLowerCase());
      if (key === undefined) {
        problems.push(
          `"${item.title.slice(0, 80)}" depends on "${id}", which is not an issue of the Plan.`,
        );
      } else if (!on.includes(key)) {
        on.push(key);
      }
    }
    return { ...item, dependsOn: on };
  });
  if (problems.length > 0) {
    return { ok: false, problem: problems.slice(0, 5).join(" ") };
  }
  // Each as soon as what it depends on is there; a circle never is.
  const ordered: JointPlanItem[] = [];
  const ready = new Set(basis.started);
  let left = planned;
  while (left.length > 0) {
    const [first] = left.filter(({ dependsOn }) =>
      dependsOn.every((key) => ready.has(key)),
    );
    if (first === undefined) {
      return {
        ok: false,
        problem: `These issues wait for each other in a circle: ${left.map(({ title }) => `"${title.slice(0, 80)}"`).join(", ")}. Depend one way only.`,
      };
    }
    ordered.push(first);
    ready.add(first.key);
    left = left.filter(({ key }) => key !== first.key);
  }
  return { ok: true, value: ordered };
}

/** Whether nothing more happens to an issue by itself. */
const settled = (state: JointIssueState | undefined): boolean =>
  state === "merged" || state === "dropped" || state === "failed";

/** What holds a Joint Batch back (FR-332). */
export interface HeldBack {
  /** The issues that failed. */
  readonly failed: readonly JointIssueRecord[];
  /** Those of the Plan that depend on one, directly or not, not started. */
  readonly waiting: readonly number[];
}

/**
 * What failed, and what waits for it, of the approved Plan `items` of
 * version `version`. An issue that failed in an earlier version counts only
 * while something of this one waits for it: it was planned around.
 */
export function heldBack(
  items: readonly JointPlanItem[],
  version: number,
  issues: readonly JointIssueRecord[],
): HeldBack {
  const states = new Map(issues.map(({ key, state }) => [key, state]));
  const waitsFor = (keys: ReadonlySet<number>): Set<number> => {
    const waiting = new Set<number>();
    // In the Plan's order, so one pass finds those further down.
    for (const { key, dependsOn } of items) {
      const state = states.get(key);
      if (
        !settled(state) &&
        state !== "working" &&
        dependsOn.some((on) => keys.has(on) || waiting.has(on))
      ) {
        waiting.add(key);
      }
    }
    return waiting;
  };
  const failed = issues.filter(
    (issue) =>
      (issue.state === "failed" && issue.version === version) ||
      ((issue.state === "failed" || issue.state === "dropped") &&
        waitsFor(new Set([issue.key])).size > 0),
  );
  return {
    failed,
    waiting: [...waitsFor(new Set(failed.map(({ key }) => key)))],
  };
}
