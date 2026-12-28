import type { AssignedStage } from "./store.ts";
import type { AssignedAgentRecord, AssignedAgentStore } from "./store.ts";
import { roleOfWork, sandboxStageAt } from "../manager/dispatch.ts";
import type { WorkTurns } from "../work/turns.ts";
import type { WorkItem } from "../work/store.ts";

// Which Agent the Owner chose for a piece of work (Issues page PRD, FR-804,
// FR-806), as the work queue, the Headroom Check, the watchdog and a Plan
// ask it. A choice is for one Stage. On an issue several work Roles take
// turns on, it stands in for one Role's turn.

export interface AssignedLookup {
  /** The Assigned Agent of a piece of work; null while there is none. */
  of(
    work: Pick<WorkItem, "floorId" | "issue" | "stage" | "role">,
  ): Promise<string | null>;
  /** The one a Plan's issue starts with, given the work Roles it has. */
  forPlan(
    floorId: string,
    issue: number,
    roles: readonly string[],
  ): Promise<string | null>;
}

/** The Stage a pipeline label's work is for, when an Agent may be chosen. */
export const assignedStageAt = (
  stage: Parameters<typeof sandboxStageAt>[0],
): AssignedStage | undefined => {
  const found = sandboxStageAt(stage);
  return found === "work" || found === "qa" || found === "docs"
    ? found
    : undefined;
};

const forTurn = (
  records: readonly AssignedAgentRecord[],
  roles: readonly string[],
  turn: string | undefined,
): string | null =>
  (
    records.find(({ turnRole }) => turnRole !== "" && turnRole === turn) ??
    // Chosen for the whole Stage, on an issue no Roles take turns on.
    (roles.length > 1
      ? undefined
      : records.find(({ turnRole }) => turnRole === ""))
  )?.agentId ?? null;

export function createAssignedLookup(options: {
  readonly store: Pick<AssignedAgentStore, "list">;
  readonly turns?: Pick<WorkTurns, "get">;
}): AssignedLookup {
  const { store, turns } = options;
  const at = async (
    floorId: string,
    issue: number,
    stage: AssignedStage,
  ): Promise<AssignedAgentRecord[]> =>
    (await store.list(floorId, issue)).filter((each) => each.stage === stage);
  return {
    async of(work) {
      const stage = assignedStageAt(work.stage);
      // A designer's review at QA is a review: no one is chosen for it.
      if (stage === undefined || roleOfWork(work) !== undefined) {
        return null;
      }
      const records = await at(work.floorId, work.issue, stage);
      if (records.length === 0) {
        return null;
      }
      const taking =
        stage === "work"
          ? await turns?.get(work.floorId, work.issue)
          : undefined;
      return forTurn(records, taking?.roles ?? [], taking?.roles[taking.turn]);
    },
    async forPlan(floorId, issue, roles) {
      return forTurn(await at(floorId, issue, "work"), roles, roles[0]);
    },
  };
}
