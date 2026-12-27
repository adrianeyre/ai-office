import { randomUUID } from "node:crypto";

import type { EventBus } from "@ai-office/events";
import type { GitHubApp } from "@ai-office/github";
import {
  createRedactor,
  floorErrorCodes,
  outcomeActions,
  outcomeErrorCodes,
  type OutcomeCheck,
  type OutcomeErrorCode,
  type OutcomeFigures,
  type OutcomeResult,
  type Redactor,
} from "@ai-office/shared";

import type { Deployments } from "../deployments/deployments.ts";
import { FloorError } from "../floors/errors.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import type { GrillingStore } from "../grilling/store.ts";
import { createTurns } from "../in-turn.ts";
import {
  NoticeOutdatedError,
  type NoticeActionHandler,
  type Notices,
} from "../notices/notices.ts";
import { createRounds } from "../rounds.ts";
import type { OutcomeRecord, OutcomeStore } from "./store.ts";
import { askNotice, figuresText, liveNotice, resultNotice } from "./words.ts";

// Outcome Checks (their PRD, FR-518 to FR-524): the one measure a Spec said
// it would change. Its days count from when all its issues are live in
// production; on the date the Owner is asked for the figure, and plain code
// says whether the target was met.
//
// - **A merge is never taken for live**: that is the Floor's Deployments'
//   word, or the Owner's.
// - **It starts nothing.** A result is an info Notice and an event. No
//   issue is filed, no Agent is told and the Scorecard does not count it.
// - **It claims no cause**, only what the figure was.
//
// Everything done on a Floor is done one thing at a time.

export class OutcomeError extends Error {
  readonly code: OutcomeErrorCode;

  constructor(code: OutcomeErrorCode, message: string) {
    super(message);
    this.name = "OutcomeError";
    this.code = code;
  }
}

export interface OutcomeChecksOptions {
  readonly store: OutcomeStore;
  readonly floors: Pick<FloorStore, "get" | "list">;
  /** The Specs, as the Owner confirmed them. */
  readonly grilling: Pick<GrillingStore, "list">;
  readonly deployments: Pick<Deployments, "liveSince">;
  readonly github: Pick<GitHubApp, "repository">;
  readonly events: EventBus;
  readonly notices: Pick<Notices, "raise" | "dismiss" | "registerAction">;
  readonly redactor?: Redactor;
  readonly intervalMs?: number;
  readonly now?: () => Date;
  readonly newId?: () => string;
  readonly onError?: (error: unknown, floorId?: string) => void;
}

export interface OutcomeChecks {
  /** Looks at every Floor now, then every ten minutes. */
  start(): void;
  stop(): Promise<void>;
  /** Follows a Floor's Specs, and asks for the figures that are due. */
  look(floorId: string): Promise<void>;
  list(floorId: string): Promise<OutcomeCheck[]>;
  /** The Owner says that it is live, on a Floor without Deployments. */
  live(floorId: string, id: string): Promise<OutcomeCheck>;
  /** The Owner's figures; `after` null when they cannot tell (FR-521). */
  figures(
    floorId: string,
    id: string,
    figures: OutcomeFigures,
  ): Promise<OutcomeCheck>;
}

const dayMs = 24 * 60 * 60_000;
/** Without an answer for this long, nobody can tell (FR-521). */
export const answerDays = 14;

/** Met or missed is the figure against the target, and nothing else. */
export const resultOf = (
  { direction, target }: OutcomeRecord["outcome"],
  after: number | null,
): OutcomeResult =>
  after === null
    ? "cant_tell"
    : (direction === "at_least" ? after >= target : after <= target)
      ? "met"
      : "missed";

const isOver = ({ state }: OutcomeRecord): boolean =>
  state === "done" || state === "dropped";

const view = (record: OutcomeRecord): OutcomeCheck => ({
  id: record.id,
  slug: record.slug,
  title: record.title,
  outcome: record.outcome,
  state: record.state,
  ownerSays: record.ownerSays,
  liveAt: record.liveAt?.toISOString() ?? null,
  dueAt: record.dueAt?.toISOString() ?? null,
  before: record.before,
  after: record.after,
  result: record.result,
});

export function createOutcomeChecks(
  options: OutcomeChecksOptions,
): OutcomeChecks {
  const { store, floors, grilling, deployments, github, events, notices } =
    options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? randomUUID;
  const inTurn = createTurns();

  type Changes = Partial<Omit<OutcomeRecord, "id" | "floorId" | "createdAt">>;
  const notFound = () =>
    new OutcomeError(
      outcomeErrorCodes.notFound,
      "The Floor has no such Outcome Check.",
    );
  const update = async (
    record: OutcomeRecord,
    changes: Changes,
  ): Promise<OutcomeRecord> => {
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

  /** Starts a check for each Spec whose issues are all filed (FR-518). */
  const begin = async (floorId: string): Promise<void> => {
    const known = new Map(
      (await store.list(floorId)).map((record) => [record.sessionId, record]),
    );
    // Oldest first, so an amended Spec follows the one it amends.
    for (const { id, topic, spec, issues } of (
      await grilling.list(floorId)
    ).toReversed()) {
      const filed = issues?.drafts.map((draft) => draft.filed?.number) ?? [];
      const numbers = filed.filter((number) => number !== undefined);
      if (
        spec === null ||
        known.has(id) ||
        numbers.length === 0 ||
        numbers.length < filed.length
      ) {
        continue;
      }
      // An amended Spec takes the place of the one before it, whose check
      // goes on only when it had its date already.
      const before =
        spec.amends === undefined
          ? undefined
          : known.get(spec.amends.sessionId);
      if (
        before !== undefined &&
        (before.state === "being_built" || before.state === "not_live")
      ) {
        await dismiss(before.noticeId);
        known.set(
          before.sessionId,
          await update(before, { state: "dropped", noticeId: null }),
        );
      }
      const outcome = spec.approved.requirements?.outcome;
      if (outcome == null) {
        continue;
      }
      const title = redactor
        .redactText(topic.trim() === "" ? spec.slug : topic)
        .replaceAll(/\s+/g, " ")
        .trim()
        .slice(0, 200);
      const record: OutcomeRecord = {
        id: newId(),
        floorId,
        sessionId: id,
        slug: spec.slug,
        title,
        outcome: {
          ...outcome,
          measure: redactor.redactText(outcome.measure),
        },
        issues: numbers,
        state: "being_built",
        ownerSays: false,
        liveAt: null,
        dueAt: null,
        askedAt: null,
        before: null,
        after: null,
        result: null,
        noticeId: null,
        createdAt: now(),
      };
      if (await store.add(record)) {
        known.set(id, record);
      }
    }
  };

  /** Every pull request AI Office merged, by the issue it was for. */
  const mergedFor = async (
    floorId: string,
    issues: readonly number[],
  ): Promise<Map<number, number[]>> => {
    const merged = new Map<number, number[]>();
    for (const issue of issues) {
      const found = (
        await events.history({
          filter: { floorId, issue, types: ["pull_request.merged"] },
          limit: 100,
        })
      ).flatMap(({ event }) =>
        event.type === "pull_request.merged" ? [event.pullRequest] : [],
      );
      if (found.length > 0) {
        merged.set(issue, found);
      }
    }
    return merged;
  };

  /**
   * Whether all its issues are done: merged, or closed without a merge,
   * which are waited for no longer. Undefined while one is open.
   */
  const built = async (
    floor: FloorRecord,
    { issues }: OutcomeRecord,
  ): Promise<number[] | undefined> => {
    const merged = await mergedFor(floor.id, issues);
    const client = github.repository(floor.repository);
    for (const issue of issues) {
      if (
        !merged.has(issue) &&
        (await client.getIssue(issue)).state === "open"
      ) {
        return undefined;
      }
    }
    return [...new Set([...merged.values()].flat())];
  };

  /** Its days count from `liveAt` (FR-519). */
  const count = async (
    record: OutcomeRecord,
    liveAt: Date,
    ownerSays: boolean,
  ): Promise<OutcomeRecord> => {
    const dueAt = new Date(liveAt.getTime() + record.outcome.days * dayMs);
    const counting = await update(record, {
      state: "counting",
      ownerSays,
      liveAt,
      dueAt,
      noticeId: null,
    });
    await events.publish({
      type: "outcome.counting",
      version: 1,
      floorId: record.floorId,
      spec: record.slug,
      dueAt: dueAt.toISOString(),
    });
    return counting;
  };

  const finish = async (
    floor: FloorRecord,
    record: OutcomeRecord,
    { before, after }: OutcomeFigures,
  ): Promise<OutcomeRecord> => {
    const result = resultOf(record.outcome, after);
    const done = await update(record, {
      state: "done",
      before,
      after,
      result,
      noticeId: null,
    });
    await notices.raise(resultNotice(floor, done));
    await events.publish({
      type: "outcome.result",
      version: 1,
      floorId: floor.id,
      spec: done.slug,
      result,
      figures: figuresText(done).slice(0, 300),
    });
    return done;
  };

  const follow = async (
    floor: FloorRecord,
    kept: OutcomeRecord,
  ): Promise<void> => {
    let record = kept;
    if (record.state === "asked") {
      const { askedAt } = record;
      if (
        askedAt !== null &&
        now().getTime() - askedAt.getTime() >= answerDays * dayMs
      ) {
        await dismiss(record.noticeId);
        await finish(floor, record, { before: null, after: null });
      } else if (record.noticeId === null) {
        // Stopped before the Owner was asked.
        await ask(floor, record);
      }
      return;
    }
    let pullRequests: number[] | undefined;
    // What the Owner said is live is not looked at again.
    if (record.state !== "counting" || !record.ownerSays) {
      pullRequests = await built(floor, record);
      if (pullRequests === undefined) {
        // One was opened again, or is not merged yet.
        if (record.state !== "being_built") {
          await dismiss(record.noticeId);
          await update(record, notLive("being_built"));
        }
        return;
      }
      if (pullRequests.length === 0) {
        await dismiss(record.noticeId);
        await update(record, { state: "dropped", noticeId: null });
        return;
      }
      const since = await deployments.liveSince(floor.id, pullRequests);
      if (since === undefined && record.state !== "counting") {
        if (record.noticeId === null) {
          const { id } = await notices.raise(liveNotice(floor, record));
          await update(record, {
            state: "not_live",
            ownerSays: true,
            noticeId: id,
          });
        }
        return;
      }
      if (since === null) {
        // Not live yet, or taken out by a rollback: it counts from anew.
        if (record.state !== "not_live" || record.ownerSays) {
          await dismiss(record.noticeId);
          await update(record, notLive("not_live"));
        }
        return;
      }
      if (since !== undefined && record.state !== "counting") {
        await dismiss(record.noticeId);
        record = await count(record, since, false);
      }
    }
    if (record.dueAt !== null && now() >= record.dueAt) {
      await ask(floor, record);
    }
  };
  const notLive = (state: "being_built" | "not_live"): Changes => ({
    state,
    ownerSays: false,
    liveAt: null,
    dueAt: null,
    noticeId: null,
  });

  /** Asks the Owner for the figures, once (FR-520). */
  const ask = async (
    floor: FloorRecord,
    record: OutcomeRecord,
  ): Promise<void> => {
    const first = record.state !== "asked";
    const asked = first
      ? await update(record, { state: "asked", askedAt: now() })
      : record;
    const { id } = await notices.raise(askNotice(floor, asked));
    await update(asked, { noticeId: id });
    await events.publish({
      type: "outcome.asked",
      version: 1,
      floorId: floor.id,
      spec: asked.slug,
    });
  };

  const lookAt = async (floorId: string): Promise<void> => {
    const floor = await floors.get(floorId);
    if (floor?.archivedAt !== null) {
      return;
    }
    await begin(floorId);
    for (const record of await store.list(floorId)) {
      if (isOver(record)) {
        continue;
      }
      try {
        await follow(floor, record);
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
        await Promise.all((await floors.list()).map(({ id }) => attempt(id)));
      } catch (error) {
        options.onError?.(error);
      }
    },
    intervalMs: () => Promise.resolve(options.intervalMs ?? 10 * 60_000),
  });

  const recordOf = async (
    floorId: string,
    id: string,
  ): Promise<{ floor: FloorRecord; record: OutcomeRecord }> => {
    const floor = await floors.get(floorId);
    if (floor === undefined) {
      throw new FloorError(
        floorErrorCodes.floorNotFound,
        `There is no Floor "${floorId}".`,
      );
    }
    const record = await store.get(id);
    if (record?.floorId !== floorId) {
      throw notFound();
    }
    return { floor, record };
  };

  const liveNow = async (
    floorId: string,
    id: string,
    actedNotice?: string,
  ): Promise<OutcomeCheck> => {
    const { record } = await recordOf(floorId, id);
    if (record.state !== "not_live" || !record.ownerSays) {
      throw new OutcomeError(
        outcomeErrorCodes.wrongState,
        `Whether “${record.title}” is live is not yours to say now.`,
      );
    }
    if (record.noticeId !== actedNotice) {
      await dismiss(record.noticeId);
    }
    return view(await count(record, now(), true));
  };

  const figuresNow = async (
    floorId: string,
    id: string,
    figures: OutcomeFigures,
    actedNotice?: string,
  ): Promise<OutcomeCheck> => {
    const { floor, record } = await recordOf(floorId, id);
    if (record.state !== "asked") {
      throw new OutcomeError(
        outcomeErrorCodes.wrongState,
        `No figure is asked for “${record.title}” now.`,
      );
    }
    if (record.noticeId !== actedNotice) {
      await dismiss(record.noticeId);
    }
    return view(await finish(floor, record, figures));
  };

  const byNotice =
    (
      act: (floorId: string, id: string, noticeId: string) => Promise<unknown>,
    ): NoticeActionHandler =>
    async (notice) => {
      const floorId = notice.floorId ?? "";
      try {
        await inTurn(floorId, async () => {
          const record = (await store.list(floorId)).find(
            ({ noticeId }) => noticeId === notice.id,
          );
          if (record === undefined) {
            throw notFound();
          }
          await act(floorId, record.id, notice.id);
        });
      } catch (error) {
        throw error instanceof OutcomeError
          ? new NoticeOutdatedError(error.message)
          : error;
      }
    };
  const stops = [
    notices.registerAction(outcomeActions.live, byNotice(liveNow)),
    // It only opens the page its `href` names.
    notices.registerAction(outcomeActions.figures, () => Promise.resolve()),
    notices.registerAction(
      outcomeActions.cantTell,
      byNotice((floorId, id, noticeId) =>
        figuresNow(floorId, id, { before: null, after: null }, noticeId),
      ),
    ),
    events.subscribe(
      ({ event }) => {
        if ("floorId" in event && typeof event.floorId === "string") {
          void attempt(event.floorId);
        }
      },
      { types: ["deployment.ended", "pull_request.merged"] },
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
    async list(floorId) {
      return (await store.list(floorId))
        .toReversed()
        .sort((a, b) => Number(isOver(a)) - Number(isOver(b)))
        .slice(0, 100)
        .map(view);
    },
    live: (floorId, id) => inTurn(floorId, () => liveNow(floorId, id)),
    figures: (floorId, id, figures) =>
      inTurn(floorId, () => figuresNow(floorId, id, figures)),
  };
}
