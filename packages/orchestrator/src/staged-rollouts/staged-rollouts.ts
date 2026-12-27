import { randomUUID } from "node:crypto";

import type { EventBus } from "@ai-office/events";
import { isGitHubError, type GitHubApp } from "@ai-office/github";
import {
  createRedactor,
  flagRemovalLabel,
  floorErrorCodes,
  rolloutActions,
  rolloutErrorCodes,
  type ConnectionTest,
  type NewRollout,
  type Redactor,
  type Rollout,
  type RolloutChange,
  type RolloutErrorCode,
  type RolloutOverview,
  type StagedRolloutSettings,
} from "@ai-office/shared";

import { FloorError } from "../floors/errors.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { createTurns } from "../in-turn.ts";
import {
  NoticeOutdatedError,
  type NoticeActionHandler,
  type Notices,
} from "../notices/notices.ts";
import type { ProductionWatchStore } from "../production-watch/store.ts";
import { createRounds } from "../rounds.ts";
import type { ServiceTokens } from "../service-tokens/service-tokens.ts";
import { rolloutFigures } from "./figures.ts";
import { isActive, type RolloutRecord, type RolloutStore } from "./store.ts";
import {
  createUnleash,
  UnleashError,
  type FlagState,
  type UnleashClient,
} from "./unleash.ts";
import { removalBody, removalMarker, suggestionNotice } from "./words.ts";

// Staged Rollouts (their PRD, FR-506 to FR-517; ADR 0035): a change behind
// a flag in the Owner's Unleash, widened as the Owner approves each step.
//
// - **Only the Owner changes a flag** (`change`), which only a signed-in
//   Owner's request or Notice reaches. No Model is asked, and none is given
//   a way to call it. Every five minutes the figures are looked at, and at
//   most a Notice is raised.
// - **From what was shown to what was chosen.** The flag is read first: at
//   another percentage than the Owner was shown, nothing changes.
// - **The choice is kept before Unleash is asked**, and the flag read
//   after. One interrupted between the two is finished, not made twice.
//
// Everything done on a Floor is done one thing at a time.

export class RolloutError extends Error {
  readonly code: RolloutErrorCode;

  constructor(code: RolloutErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RolloutError";
    this.code = code;
  }
}

export interface StagedRolloutsOptions {
  readonly store: RolloutStore;
  readonly floors: Pick<FloorStore, "get" | "list">;
  readonly tokens: Pick<ServiceTokens, "value">;
  /** Production Watch's readings: the only figures there are. */
  readonly errors: Pick<ProductionWatchStore, "watch" | "counts">;
  readonly github: Pick<GitHubApp, "repository">;
  readonly events: EventBus;
  readonly notices: Pick<Notices, "raise" | "dismiss" | "registerAction">;
  /** Follows ADR 0007: `ownerFetch`, but for tests. */
  readonly fetch: typeof fetch;
  readonly redactor?: Redactor;
  readonly intervalMs?: number;
  readonly now?: () => Date;
  readonly newId?: () => string;
  readonly onError?: (error: unknown, floorId?: string) => void;
}

export interface StagedRollouts {
  /** Looks at every Floor now, then every five minutes. */
  start(): void;
  stop(): Promise<void>;
  /** Looks at one Floor's flags now, and suggests what the figures call for. */
  look(floorId: string): Promise<void>;
  /** Reads what a Staged Rollout needs, for the Owner's **Test**. */
  test(floorId: string): Promise<ConnectionTest>;
  overview(floorId: string): Promise<RolloutOverview>;
  /** Starts one for a flag, made in Unleash if it is not there (FR-507). */
  begin(floorId: string, rollout: NewRollout): Promise<Rollout>;
  /** Changes the flag as the Owner chose (FR-513 to FR-515). */
  change(floorId: string, id: string, change: RolloutChange): Promise<Rollout>;
  /** Stops following it, and leaves the flag as it is. */
  end(floorId: string, id: string): Promise<void>;
  /** The flag an issue's work goes behind, for the coder (FR-508). */
  flagFor(floorId: string, issue: number): Promise<string | undefined>;
}

const connectionOf = (settings: StagedRolloutSettings): string =>
  JSON.stringify([settings.address, settings.project, settings.environment]);

const nextStep = ({
  steps,
  percent,
}: Pick<RolloutRecord, "steps" | "percent">): number | null =>
  steps.find((step) => step > percent) ?? null;

const view = (record: RolloutRecord): Rollout => ({
  id: record.id,
  flag: record.flag,
  issue: record.issue,
  steps: record.steps,
  hours: record.hours,
  state: record.state,
  percent: record.percent,
  next: isActive(record) ? nextStep(record) : null,
  stepAt: record.stepAt?.toISOString() ?? null,
  suggestion: record.suggestion,
  removalIssue:
    record.removalIssue === null || record.removalUrl === null
      ? null
      : { number: record.removalIssue, url: record.removalUrl },
  createdAt: record.createdAt.toISOString(),
});

const notFound = () =>
  new RolloutError(
    rolloutErrorCodes.notFound,
    "The Floor has no such Staged Rollout.",
  );

export function createStagedRollouts(
  options: StagedRolloutsOptions,
): StagedRollouts {
  const { store, floors, tokens, events, notices, github } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? randomUUID;
  const inTurn = createTurns();

  const floorOf = async (floorId: string): Promise<FloorRecord> => {
    const floor = await floors.get(floorId);
    if (floor === undefined) {
      throw new FloorError(
        floorErrorCodes.floorNotFound,
        `There is no Floor "${floorId}".`,
      );
    }
    return floor;
  };

  const settingsOf = (floor: FloorRecord): StagedRolloutSettings | null =>
    floor.archivedAt === null ? floor.stagedRollouts : null;

  /** The Floor's Unleash, or why there is none to ask. */
  const connected = async (
    floor: FloorRecord,
  ): Promise<{ unleash: UnleashClient; connection: string }> => {
    const settings = settingsOf(floor);
    if (settings === null) {
      throw new RolloutError(
        rolloutErrorCodes.notConfigured,
        `${floor.name} has no Unleash: save one first.`,
      );
    }
    const token = await tokens.value(floor.id, "unleash", settings.address);
    if (token === undefined) {
      throw new RolloutError(
        rolloutErrorCodes.noToken,
        "Give Unleash's Admin API token for this address first.",
      );
    }
    return {
      unleash: createUnleash({ settings, token, fetch: options.fetch }),
      connection: connectionOf(settings),
    };
  };

  /** What Unleash said, as the Owner's answer. */
  const asking = async <Result>(
    work: () => Promise<Result>,
  ): Promise<Result> => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof UnleashError) {
        throw new RolloutError(
          rolloutErrorCodes.serviceFailed,
          redactor.redactText(error.message),
          { cause: error },
        );
      }
      throw error;
    }
  };

  const update = async (
    record: RolloutRecord,
    changes: Partial<Omit<RolloutRecord, "id" | "floorId" | "createdAt">>,
  ): Promise<RolloutRecord> => {
    const updated = await store.update(record.id, changes);
    if (updated === undefined) {
      throw notFound();
    }
    return updated;
  };

  const dismiss = async (noticeId: string | null) => {
    if (noticeId !== null) {
      await notices.dismiss(noticeId).catch(() => undefined);
    }
  };

  /** What it is once the flag is at `percent`, from now. */
  const steppedTo = (percent: number) => ({
    percent,
    state: percent === 0 ? ("off" as const) : ("rolling_out" as const),
    stepAt: percent === 0 ? null : now(),
    pending: null,
    suggestion: null,
    noticeId: null,
    told: null,
  });

  /** The Owner's choice is made in Unleash: keeps that, and says so. */
  const changed = async (
    record: RolloutRecord,
    { from, to }: { readonly from: number; readonly to: number },
    actedNotice?: string,
  ): Promise<RolloutRecord> => {
    const { noticeId } = record;
    const updated = await update(record, steppedTo(to));
    if (noticeId !== actedNotice) {
      await dismiss(noticeId);
    }
    await events.publish({
      type: "rollout.changed",
      version: 1,
      floorId: record.floorId,
      flag: record.flag,
      from,
      to,
    });
    return updated;
  };

  /**
   * The flag is not where AI Office left it: goes on from where it is.
   * Nothing in Unleash is changed.
   */
  const follow = async (
    record: RolloutRecord,
    percent: number,
    actedNotice?: string,
  ): Promise<RolloutRecord> => {
    if (record.noticeId !== actedNotice) {
      await dismiss(record.noticeId);
    }
    return update(record, steppedTo(percent));
  };

  /**
   * Asks Unleash for the choice that is kept, and finds out what came of
   * it. Whatever the answer said, only the flag itself says that it changed.
   */
  const make = async (
    unleash: UnleashClient,
    record: RolloutRecord,
    pending: { readonly from: number; readonly to: number },
    actedNotice?: string,
  ): Promise<RolloutRecord> => {
    let failure: UnleashError | undefined;
    try {
      await unleash.set(record.flag, pending.to);
    } catch (error) {
      if (!(error instanceof UnleashError)) {
        throw error;
      }
      failure = error;
    }
    let stands: FlagState | undefined;
    try {
      stands = await unleash.flag(record.flag);
    } catch (error) {
      throw new RolloutError(
        rolloutErrorCodes.serviceFailed,
        `Unleash stopped answering, so it is not known whether ${record.flag} changed. AI Office finishes the change to ${String(pending.to)}% when Unleash answers again.`,
        { cause: failure ?? error },
      );
    }
    if (stands !== undefined && "percent" in stands) {
      if (stands.percent === pending.to) {
        return changed(record, pending, actedNotice);
      }
      if (stands.percent !== pending.from) {
        await follow(record, stands.percent, actedNotice);
        throw new RolloutError(
          rolloutErrorCodes.changed,
          `${record.flag} is at ${String(stands.percent)}% in Unleash: somebody changed it at the same time.`,
        );
      }
    }
    await update(record, { pending: null });
    throw new RolloutError(
      rolloutErrorCodes.serviceFailed,
      redactor.redactText(
        failure?.message ?? "Unleash did not change the flag.",
      ),
      { cause: failure },
    );
  };

  /** Reads the flag, as one that can be followed; or says why not. */
  const readFlag = async (
    unleash: UnleashClient,
    flag: string,
  ): Promise<number> => {
    const stands = await asking(() => unleash.flag(flag));
    if (stands === undefined) {
      throw new RolloutError(
        rolloutErrorCodes.changed,
        `Unleash has no flag ${flag} any more. Nothing was changed.`,
      );
    }
    if ("unclear" in stands) {
      throw new RolloutError(
        rolloutErrorCodes.changed,
        `${flag} cannot be changed from here: ${stands.unclear}. Nothing was changed.`,
      );
    }
    return stands.percent;
  };

  /** Finishes a choice a restart, or Unleash, stopped (FR-515). */
  const settle = async (
    unleash: UnleashClient,
    record: RolloutRecord,
  ): Promise<RolloutRecord> => {
    const { pending } = record;
    if (pending === null) {
      return record;
    }
    const percent = await readFlag(unleash, record.flag);
    if (percent === pending.to) {
      return changed(record, pending);
    }
    return percent === pending.from
      ? make(unleash, record, pending)
      : follow(record, percent);
  };

  /** Files the issue that takes a finished flag out (FR-516). */
  const fileRemoval = async (
    floor: FloorRecord,
    record: RolloutRecord,
  ): Promise<RolloutRecord> => {
    if (record.percent !== 100 || record.removalIssue !== null) {
      return record;
    }
    const client = github.repository(floor.repository);
    await client.ensureLabel(flagRemovalLabel);
    const marker = removalMarker(record.id);
    // One filed just before a restart is found again, by its marker.
    const issue =
      (
        await client.listIssues({
          labels: [flagRemovalLabel.name],
          state: "all",
        })
      ).find(({ byApp, body }) => byApp === true && body.includes(marker)) ??
      (await client.createIssue({
        title: `Remove the flag ${record.flag}`,
        body: removalBody(record),
        labels: [flagRemovalLabel.name],
      }));
    const updated = await update(record, {
      removalIssue: issue.number,
      removalUrl: issue.htmlUrl,
    });
    await events.publish({
      type: "rollout.finished",
      version: 1,
      floorId: floor.id,
      flag: record.flag,
      issue: issue.number,
      url: issue.htmlUrl,
    });
    return updated;
  };

  /** What the figures call for, told once a step (FR-509 to FR-512). */
  const suggest = async (
    floor: FloorRecord,
    record: RolloutRecord,
  ): Promise<void> => {
    if (record.stepAt === null) {
      return;
    }
    const watch = floor.productionWatch;
    const suggestion = await rolloutFigures({
      store: options.errors,
      floorId: floor.id,
      watching:
        watch !== null &&
        (await tokens.value(floor.id, "sentry", watch.address)) !== undefined,
      stepAt: record.stepAt,
      hours: record.hours,
      now: now(),
    });
    const { verdict, before, since } = suggestion;
    const updated = await update(record, { suggestion });
    if (updated.percent === 100 && verdict !== "turn_off") {
      if (verdict !== "wait" && updated.removalIssue !== null) {
        // Its last step is over, and nothing calls for turning it off.
        await dismiss(updated.noticeId);
        await update(updated, { state: "finished", noticeId: null });
      }
      return;
    }
    const told = updated.told?.split(",") ?? [];
    if (verdict === "wait" || told.includes(verdict)) {
      return;
    }
    await dismiss(updated.noticeId);
    const { id } = await notices.raise(
      suggestionNotice(floor, updated, nextStep(updated), suggestion),
    );
    await update(updated, {
      noticeId: id,
      told: [...told, verdict].join(","),
    });
    await events.publish({
      type: "rollout.suggested",
      version: 1,
      floorId: floor.id,
      flag: updated.flag,
      verdict,
      percent: updated.percent,
      before,
      since,
    });
  };

  const lookAt = async (floorId: string): Promise<void> => {
    const floor = await floors.get(floorId);
    if (floor === undefined || settingsOf(floor) === null) {
      return;
    }
    const active = (await store.list(floorId)).filter(isActive);
    if (active.length === 0) {
      return;
    }
    let to: Awaited<ReturnType<typeof connected>>;
    try {
      to = await connected(floor);
    } catch (error) {
      if (error instanceof RolloutError) {
        return;
      }
      throw error;
    }
    for (const kept of active) {
      if (kept.connection !== to.connection) {
        continue;
      }
      try {
        let record = await settle(to.unleash, kept);
        const percent = await readFlag(to.unleash, record.flag);
        if (percent !== record.percent) {
          record = await follow(record, percent);
        }
        try {
          record = await fileRemoval(floor, record);
        } catch (error) {
          options.onError?.(error, floorId);
        }
        await suggest(floor, record);
      } catch (error) {
        // It stops no other, and is looked at again.
        options.onError?.(error, floorId);
      }
    }
  };
  const look = (floorId: string): Promise<void> =>
    inTurn(floorId, () => lookAt(floorId));

  /** Looks asked for and not ended: `stop` waits for them. */
  const looking = new Set<Promise<void>>();
  const attempt = (floorId: string): Promise<void> => {
    const done: Promise<void> = look(floorId)
      .catch((error: unknown) => {
        options.onError?.(error, floorId);
      })
      .finally(() => {
        looking.delete(done);
      });
    looking.add(done);
    return done;
  };
  const rounds = createRounds({
    async run() {
      try {
        await Promise.all(
          (await floors.list())
            .filter(({ stagedRollouts }) => stagedRollouts !== null)
            .map(({ id }) => attempt(id)),
        );
      } catch (error) {
        options.onError?.(error);
      }
    },
    intervalMs: () => Promise.resolve(options.intervalMs ?? 5 * 60_000),
  });

  const recordOf = async (
    floorId: string,
    id: string,
  ): Promise<RolloutRecord> => {
    const record = await store.get(id);
    if (record?.floorId !== floorId) {
      throw notFound();
    }
    return record;
  };

  const changeNow = async (
    floorId: string,
    id: string,
    { from, to }: RolloutChange,
    actedNotice?: string,
  ): Promise<Rollout> => {
    const floor = await floorOf(floorId);
    const kept = await recordOf(floorId, id);
    if (!isActive(kept)) {
      throw new RolloutError(
        rolloutErrorCodes.changed,
        `The Staged Rollout of ${kept.flag} is over. Change the flag in Unleash.`,
      );
    }
    const { unleash, connection } = await connected(floor);
    if (kept.connection !== connection) {
      throw new RolloutError(
        rolloutErrorCodes.changed,
        `${kept.flag} is in another Unleash, project or environment than the Floor has now. Nothing was changed.`,
      );
    }
    const record = await settle(unleash, kept);
    if (record.percent !== from) {
      throw new RolloutError(
        rolloutErrorCodes.changed,
        `${record.flag} is at ${String(record.percent)}% by now, not the ${String(from)}% you were shown. Nothing was changed.`,
      );
    }
    if (to === from || (to !== 0 && to !== nextStep(record))) {
      throw new RolloutError(
        rolloutErrorCodes.invalidStep,
        "Widen it to its next step, or turn it off.",
      );
    }
    const percent = await readFlag(unleash, record.flag);
    if (percent !== from) {
      await follow(record, percent, actedNotice);
      throw new RolloutError(
        rolloutErrorCodes.changed,
        `${record.flag} is at ${String(percent)}% in Unleash, not the ${String(from)}% you were shown: somebody changed it there. Nothing was changed. Choose again from where it is.`,
      );
    }
    const pending = { from, to };
    const updated = await make(
      unleash,
      await update(record, { pending }),
      pending,
      actedNotice,
    );
    try {
      return view(await fileRemoval(floor, updated));
    } catch (error) {
      // The flag did change. The issue is filed at the next look.
      if (!isGitHubError(error)) {
        throw error;
      }
      options.onError?.(error, floorId);
      return view(updated);
    }
  };

  const byNotice =
    (to: (record: RolloutRecord) => number | null): NoticeActionHandler =>
    async (notice) => {
      const floorId = notice.floorId ?? "";
      try {
        await inTurn(floorId, async () => {
          const record = (await store.list(floorId)).find(
            ({ noticeId }) => noticeId === notice.id,
          );
          const target = record === undefined ? null : to(record);
          if (record === undefined || target === null) {
            throw notFound();
          }
          // The Notice goes when the percentage changes, so what the record
          // has is what the Notice showed.
          await changeNow(
            floorId,
            record.id,
            { from: record.percent, to: target },
            notice.id,
          );
        });
      } catch (error) {
        throw error instanceof RolloutError &&
          (error.code === rolloutErrorCodes.changed ||
            error.code === rolloutErrorCodes.notFound)
          ? new NoticeOutdatedError(error.message)
          : error;
      }
    };
  const stops = [
    notices.registerAction(rolloutActions.widen, byNotice(nextStep)),
    notices.registerAction(
      rolloutActions.turnOff,
      byNotice(() => 0),
    ),
    events.subscribe(
      ({ event }) => {
        if (
          event.type === "config.changed" &&
          event.floorId !== undefined &&
          event.keys.some(
            (key) =>
              key === "stagedRollouts" || key === "serviceTokens.unleash",
          )
        ) {
          void attempt(event.floorId);
        }
      },
      { types: ["config.changed"] },
    ),
  ];

  return {
    start() {
      rounds.start({ now: true });
    },
    async stop() {
      stops.forEach((stop) => {
        stop();
      });
      await rounds.stop();
      await Promise.all(looking);
    },
    look,

    async test(floorId) {
      const { unleash } = await connected(await floorOf(floorId));
      try {
        await unleash.test();
        return {
          works: true,
          message:
            "Unleash answered, and has the project and its environment. Whether the token may change flags shows at the first change.",
        };
      } catch (error) {
        if (error instanceof UnleashError) {
          return { works: false, message: redactor.redactText(error.message) };
        }
        throw error;
      }
    },

    async overview(floorId) {
      const floor = await floorOf(floorId);
      const settings = settingsOf(floor);
      return {
        configured: settings !== null,
        hasToken:
          settings !== null &&
          (await tokens.value(floorId, "unleash", settings.address)) !==
            undefined,
        rollouts: (await store.list(floorId))
          .toReversed()
          .sort((a, b) => Number(isActive(b)) - Number(isActive(a)))
          .slice(0, 50)
          .map(view),
      };
    },

    begin: (floorId, { flag, issue, steps, hours }) =>
      inTurn(floorId, async () => {
        const { unleash, connection } = await connected(await floorOf(floorId));
        const taken = () =>
          new RolloutError(
            rolloutErrorCodes.flagTaken,
            `${flag} has a Staged Rollout already.`,
          );
        if (
          (await store.list(floorId)).some(
            (each) => each.flag === flag && isActive(each),
          )
        ) {
          throw taken();
        }
        const stands = await asking(async () => {
          // The environment first, so no flag is made for a wrong one.
          await unleash.test();
          const found = await unleash.flag(flag);
          if (found !== undefined) {
            return found;
          }
          await unleash.create(
            flag,
            `Made by AI Office for a Staged Rollout${issue === null ? "" : `, for issue #${String(issue)}`}.`,
          );
          return { percent: 0 };
        });
        if ("unclear" in stands) {
          throw new RolloutError(
            rolloutErrorCodes.changed,
            `${flag} cannot have a Staged Rollout: ${stands.unclear}.`,
          );
        }
        if (stands.percent === 100) {
          throw new RolloutError(
            rolloutErrorCodes.changed,
            `${flag} is at 100% in Unleash already.`,
          );
        }
        const record: RolloutRecord = {
          id: newId(),
          floorId,
          connection,
          flag,
          issue,
          steps: [...steps],
          hours,
          ...steppedTo(stands.percent),
          removalIssue: null,
          removalUrl: null,
          createdAt: now(),
        };
        if (!(await store.add(record))) {
          throw taken();
        }
        await events.publish({
          type: "rollout.started",
          version: 1,
          floorId,
          flag,
          ...(issue === null ? {} : { issue }),
        });
        return view(record);
      }),

    change: (floorId, id, change) =>
      inTurn(floorId, () => changeNow(floorId, id, change)),

    end: (floorId, id) =>
      inTurn(floorId, async () => {
        const record = await recordOf(floorId, id);
        if (!isActive(record)) {
          return;
        }
        await dismiss(record.noticeId);
        await update(record, {
          state: "ended",
          pending: null,
          noticeId: null,
        });
      }),

    async flagFor(floorId, issue) {
      return (await store.list(floorId))
        .filter((each) => each.issue === issue && isActive(each))
        .at(-1)?.flag;
    },
  };
}
