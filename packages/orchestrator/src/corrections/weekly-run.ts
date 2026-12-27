import type { EventBus } from "@ai-office/events";
import {
  correctionScore,
  correctionRunSkipText,
  managerRole,
  maxCorrectionProposals,
  nextCorrectionsRun,
  type CorrectionRunSkipReason,
} from "@ai-office/shared";

import { modelOf } from "../agents/agents.ts";
import type { AgentRecord, AgentStore } from "../agents/store.ts";
import type { DefaultModels } from "../ai-providers/ai-providers.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import type { GuidelineApprovals } from "../guidelines/approval.ts";
import type { GuidelineProposals } from "../guidelines/proposals.ts";
import type { ModelClient, ModelMessage } from "../models/client.ts";
import type { Notices } from "../notices/notices.ts";
import {
  correctionsPrompt,
  maxCorrectionsRead,
  parseGroups,
  repeatingGroups,
  type CorrectionGroup,
} from "./groups.ts";
import type { CorrectionRecord, CorrectionStore } from "./store.ts";

// The weekly run (Learning from corrections PRD, FR-223 to FR-229; ADR
// 0014): once a week, at the day and time in its settings, each Floor's
// Manager is asked which Corrections repeat, and proposes at most three
// Guidelines for them through the flow an Agent's own proposal takes. None
// applies until the Owner merges it.
//
// - **It is scheduled work** (Steering work in flight PRD, FR-175): it
//   waits while the Owner's own work on the Floor is queued, though never
//   more than a day. Like a Hook run it takes no sandbox.
// - **It is skipped**, as an event, when no Correction was recorded since
//   the last run that read them, or while the Manager is paused or has no
//   Model. With nothing that could repeat, the Model is not asked.
// - **It stops at its Token Cap** (FR-227), by default the office's daily
//   Token Cap, which an issue's work is held to: no call is made that would
//   pass it.
// - **A Correction counts once** (FR-229): one that a proposal cites,
//   waiting, opened or rejected, is never read again, so a rejected rule is
//   proposed again only when new Corrections repeat it.
// - A run that proposed any raises one info Notice; no other run raises any.

/** How often due runs are looked for. */
export const correctionRunPollMs = 60_000;

/** The longest a due run waits for the Owner's queued work. */
const longestWaitMs = 24 * 60 * 60 * 1000;
/** The most tokens one answer of the Manager's may use. */
const maxAnswerTokens = 8192;
/** How many times the Model is asked before the run fails. */
const maxAsks = 2;
/** Characters a token holds, at the least, to count a prompt before it is sent. */
const charactersPerToken = 3;
/** How many runs back the last one that read Corrections is looked for. */
const recentRuns = 60;

export interface CorrectionRunsOptions {
  readonly store: CorrectionStore;
  readonly floors: Pick<FloorStore, "list" | "get">;
  readonly agents: Pick<AgentStore, "list">;
  readonly proposals: Pick<GuidelineProposals, "propose" | "list">;
  /** The Floor's Guidelines, as Agents get them (FR-226). */
  readonly guidelines: Pick<GuidelineApprovals, "approved">;
  /** The Manager's model calls, through the AI Gateway as the Manager. */
  readonly models: ModelClient;
  readonly defaultModels?: () => Promise<DefaultModels>;
  readonly notices: Pick<Notices, "raise">;
  readonly events: EventBus;
  /** The Office's time zone: the Owner's profile's. */
  readonly timeZone: () => Promise<string>;
  /** The office's daily Token Cap: a run's when the Floor sets none. */
  readonly officeTokenCap: () => Promise<number>;
  /** The tokens `agentIds` used through the AI Gateway since `since`. */
  readonly tokensUsed?: (
    agentIds: readonly string[],
    since: Date,
  ) => Promise<number>;
  /** Whether the Agent is paused at a Token Cap. */
  readonly capPaused?: (agentId: string) => boolean;
  /** Whether work of the Owner's is queued on the Floor (FR-176). */
  readonly ownerWorkQueued?: (floorId: string) => Promise<boolean>;
  /**
   * When the Floor's Work Hours next open; undefined while they are open.
   * A due run waits for them (Capacity and forecasts PRD, FR-237).
   */
  readonly opensAt?: (floorId: string) => Promise<Date | undefined>;
  readonly now?: () => Date;
  readonly pollMs?: number;
  readonly onError?: (error: unknown) => void;
}

export interface CorrectionRuns {
  /** Runs every Floor whose run is due, and resolves once they end. */
  runDue(): Promise<void>;
  /** Looks for due runs every minute, until stopped. */
  start(): void;
  stop(): Promise<void>;
}

/** A run that failed, and why, as a phrase. */
class RunFailure extends Error {}

const reasonOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error))
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, 500);

export function createCorrectionRuns(
  options: CorrectionRunsOptions,
): CorrectionRuns {
  const { store, events } = options;
  const now = options.now ?? (() => new Date());
  const report = (error: unknown) => options.onError?.(error);
  const running = new Set<string>();

  /** Asks the Manager's Model for its groups, within the run's Token Cap. */
  const ask = async (input: {
    readonly manager: AgentRecord;
    readonly model: string;
    readonly prompt: { readonly system: string; readonly user: string };
    readonly cap: number;
    readonly used: () => Promise<number>;
  }): Promise<CorrectionGroup[]> => {
    const { manager, model, prompt, cap } = input;
    let messages: ModelMessage[] = [{ role: "user", content: prompt.user }];
    for (let asked = 0; asked < maxAsks; asked += 1) {
      const characters = messages.reduce(
        (sum, { content }) => sum + content.length,
        prompt.system.length,
      );
      const left =
        cap - (await input.used()) - Math.ceil(characters / charactersPerToken);
      if (left <= 0) {
        throw new RunFailure(
          `it reached its Token Cap of ${cap.toLocaleString("en-GB")} tokens`,
        );
      }
      let text: string;
      try {
        ({ text } = await options.models.complete({
          agentId: manager.id,
          model,
          system: prompt.system,
          messages,
          maxTokens: Math.min(maxAnswerTokens, left),
        }));
      } catch (error) {
        throw new RunFailure(
          `${manager.name} could not be asked: ${reasonOf(error)}`,
        );
      }
      const groups = parseGroups(text);
      if (groups !== undefined) {
        return groups;
      }
      messages = [
        ...messages,
        { role: "assistant", content: text === "" ? "(nothing)" : text },
        {
          role: "user",
          content:
            "That could not be read. Answer with <group> blocks as described, or <nothing-repeats/>, and nothing else.",
        },
      ];
    }
    throw new RunFailure(`${manager.name} gave no answer that could be read`);
  };

  /** Proposes a Guideline for each group that repeats, three at most. */
  const propose = async (input: {
    readonly floor: FloorRecord;
    readonly manager: AgentRecord;
    readonly groups: readonly CorrectionGroup[];
    readonly corrections: readonly CorrectionRecord[];
    readonly guidelines: readonly {
      readonly name: string;
      readonly content: string;
    }[];
  }): Promise<number> => {
    const { floor, manager, corrections } = input;
    const names = new Set<string>();
    const used = new Set<number>();
    let proposed = 0;
    for (const group of repeatingGroups(input.groups, corrections)) {
      if (proposed === maxCorrectionProposals) {
        break;
      }
      // One Correction speaks for one rule: a group made of what an earlier
      // one used no longer repeats.
      const fresh = group.corrections.filter(({ id }) => !used.has(id));
      const [first] = fresh;
      if (first === undefined || !correctionScore(fresh).repeats) {
        continue;
      }
      const kept = await options.proposals.propose({
        floorId: floor.id,
        issue: first.issue,
        agentId: manager.id,
        text: `<corrections>${group.text}</corrections>`,
        tag: "corrections",
        corrections: fresh.map(({ id }) => id),
        // Neither a rule the Floor has already, nor two versions of one.
        unless: (name, content) =>
          names.has(name) ||
          input.guidelines.some(
            (guideline) => guideline.content.trim() === content.trim(),
          ),
      });
      if (kept === undefined) {
        continue;
      }
      names.add(kept.name);
      for (const { id } of fresh) {
        used.add(id);
      }
      proposed += 1;
    }
    return proposed;
  };

  /** One run, start to end. */
  const execute = async (floor: FloorRecord): Promise<void> => {
    const started = now();
    const run = await store.startRun(floor.id, started);
    const shape = { version: 1, floorId: floor.id, runId: run.id } as const;
    const recorded = await store.list(floor.id);
    const newest = recorded.at(-1)?.id ?? null;
    const lastRead = (await store.runs(floor.id, recentRuns)).find(
      ({ outcome }) => outcome === "finished",
    )?.lastCorrectionId;
    const manager = (await options.agents.list(floor.id)).find(
      ({ role }) => role === managerRole,
    );
    const model =
      manager === undefined
        ? undefined
        : modelOf(manager, await options.defaultModels?.());
    const skip = async (reason: CorrectionRunSkipReason): Promise<void> => {
      await store.endRun(
        run.id,
        {
          outcome: "skipped",
          reason: correctionRunSkipText[reason],
          proposals: 0,
          lastCorrectionId: null,
          tokens: 0,
        },
        now(),
      );
      await events.publish({
        type: "corrections.run_skipped",
        ...shape,
        reason,
      });
    };
    if (newest === null || newest <= (lastRead ?? 0)) {
      return skip("nothing_new");
    }
    if (manager?.enabled !== true || options.capPaused?.(manager.id) === true) {
      return skip("manager_paused");
    }
    if (model === undefined) {
      return skip("manager_has_no_model");
    }
    const used = async () =>
      (await options.tokensUsed?.([manager.id], started)) ?? 0;
    try {
      const corrections = (await store.uncited(floor.id)).slice(
        -maxCorrectionsRead,
      );
      let proposals = 0;
      if (correctionScore(corrections).repeats) {
        const guidelines = await options.guidelines.approved(floor);
        const groups = await ask({
          manager,
          model,
          prompt: correctionsPrompt({
            floor,
            manager,
            corrections,
            guidelines,
          }),
          cap: floor.correctionsTokenCap ?? (await options.officeTokenCap()),
          used,
        });
        proposals = await propose({
          floor,
          manager,
          groups,
          corrections,
          guidelines,
        });
      }
      const tokens = await used().catch(() => 0);
      await store.endRun(
        run.id,
        {
          outcome: "finished",
          reason: "",
          proposals,
          lastCorrectionId: newest,
          tokens,
        },
        now(),
      );
      await events.publish({
        type: "corrections.run_finished",
        ...shape,
        corrections: corrections.length,
        proposals,
        tokens,
      });
      if (proposals > 0) {
        const { proposals: waiting } = await options.proposals.list(floor.id);
        await options.notices
          .raise({
            kind: "info",
            title: `${floor.name}: ${String(waiting.length)} proposed ${waiting.length === 1 ? "Guideline waits" : "Guidelines wait"} for you, ${String(proposals)} from this week's Corrections`,
            floorId: floor.id,
          })
          .catch(report);
      }
    } catch (error) {
      const reason =
        error instanceof RunFailure
          ? error.message
          : `it failed: ${reasonOf(error)}`;
      const tokens = await used().catch(() => 0);
      await store.endRun(
        run.id,
        {
          outcome: "failed",
          reason,
          proposals: 0,
          lastCorrectionId: null,
          tokens,
        },
        now(),
      );
      await events.publish({
        type: "corrections.run_failed",
        ...shape,
        reason: reason.slice(0, 500),
        tokens,
      });
    }
  };

  /** Runs the Floor's when it is due, and keeps when the next is. */
  const check = async (floor: FloorRecord, timeZone: string): Promise<void> => {
    if (running.has(floor.id)) {
      return;
    }
    const planned = await store.nextRun(floor.id);
    if (!floor.learnFromCorrections) {
      if (planned !== undefined) {
        await store.setNextRun(floor.id, undefined);
      }
      return;
    }
    const at = now();
    const next = nextCorrectionsRun(
      floor.correctionsDay,
      floor.correctionsTime,
      at,
      timeZone,
    );
    if (planned === undefined || planned > at) {
      // The first look, or a day, time or time zone changed since.
      if (planned?.getTime() !== next.getTime()) {
        await store.setNextRun(floor.id, next);
      }
      return;
    }
    if ((await options.opensAt?.(floor.id)) !== undefined) {
      return;
    }
    if (
      at.getTime() - planned.getTime() < longestWaitMs &&
      (await options.ownerWorkQueued?.(floor.id)) === true
    ) {
      return;
    }
    running.add(floor.id);
    try {
      // The next one is counted from now, whatever this one does.
      await store.setNextRun(floor.id, next);
      await execute(floor);
    } finally {
      running.delete(floor.id);
    }
  };

  const runDue = async (): Promise<void> => {
    const [floors, timeZone] = await Promise.all([
      options.floors.list(),
      options.timeZone(),
    ]);
    await Promise.all(
      floors.map((floor) => check(floor, timeZone).catch(report)),
    );
  };

  let timer: NodeJS.Timeout | undefined;
  let polling: Promise<void> = Promise.resolve();
  return {
    runDue,
    start() {
      if (timer !== undefined) {
        return;
      }
      timer = setInterval(() => {
        polling = polling.then(runDue).catch(report);
      }, options.pollMs ?? correctionRunPollMs);
      timer.unref();
    },
    async stop() {
      clearInterval(timer);
      timer = undefined;
      await polling;
    },
  };
}
