import { randomUUID } from "node:crypto";

import type { EventBus } from "@ai-office/events";
import {
  isGitHubError,
  type GitHubApp,
  type Issue,
  type RepositoryClient,
} from "@ai-office/github";
import {
  createRedactor,
  floorErrorCodes,
  floorProductionWatchPath,
  openProductionWatchAction,
  productionErrorLabel,
  productionWatchErrorCodes,
  type ConnectionTest,
  type ProductionWatchErrorCode,
  type ProductionWatchOverview,
  type ProductionWatchSettings,
  type Redactor,
} from "@ai-office/shared";

import type { DeploymentStore } from "../deployments/store.ts";
import { FloorError } from "../floors/errors.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { createTurns } from "../in-turn.ts";
import { clip } from "../merge-watch/words.ts";
import type { Notices } from "../notices/notices.ts";
import { createRounds } from "../rounds.ts";
import { plainLine } from "../security-alerts/group.ts";
import { handedOver } from "../security-alerts/security-alerts.ts";
import type { ServiceTokens } from "../service-tokens/service-tokens.ts";
import { createCauses, ownFrames } from "./cause.ts";
import {
  createSentry,
  sentryLink,
  SentryReadError,
  type SentryClient,
  type SentryError,
} from "./sentry.ts";
import type {
  ProductionErrorIssueRecord,
  ProductionErrorRecord,
  ProductionWatchRecord,
  ProductionWatchStore,
} from "./store.ts";
import {
  countsComment,
  countsMarker,
  errorBody,
  errorMarker,
  errorTitle,
  limitDetails,
  limitTitle,
  settledComment,
} from "./words.ts";

// Production Watch (its PRD, FR-449 to FR-462; ADR 0032): every five
// minutes, each Floor's Sentry project is read with a read-only token, and
// an issue filed for each new error, those that happen most first.
//
// - **They wait for the Owner.** An issue is labelled `production-error`,
//   never `ai-office`, so no Agent sees it until the Owner hands it over.
// - **No error has two open issues.** Its record is kept before the issue
//   is filed, and the issue's text carries the record's id, so one
//   interrupted between the two is found again and not filed twice.
// - **What cannot be read is never "no errors".** Only an answer that says
//   that an error is resolved closes anything.
// - **What a person wrote or did is dropped as it is read** (`sentry.ts`,
//   `clean.ts`), before it is kept, logged or posted.
//
// Everything done on a Floor is done one thing at a time.

export class ProductionWatchError extends Error {
  readonly code: ProductionWatchErrorCode;

  constructor(code: ProductionWatchErrorCode, message: string) {
    super(message);
    this.name = "ProductionWatchError";
    this.code = code;
  }
}

export interface ProductionWatchOptions {
  readonly store: ProductionWatchStore;
  readonly floors: Pick<FloorStore, "get" | "list">;
  readonly tokens: Pick<ServiceTokens, "value">;
  readonly deployments: Pick<DeploymentStore, "inState" | "recent">;
  readonly github: Pick<GitHubApp, "repository">;
  readonly events: EventBus;
  readonly notices: Pick<Notices, "raise" | "dismiss" | "registerAction">;
  /** Follows ADR 0007: `ownerFetch`, but for tests. */
  readonly fetch: typeof fetch;
  /**
   * Told how many Production Errors the Owner says an issue's work caused
   * by now, for the Scorecard (FR-459).
   */
  readonly onConfirmed?: (
    floorId: string,
    issue: number,
    errors: number,
  ) => Promise<void>;
  readonly redactor?: Redactor;
  readonly intervalMs?: number;
  /** How long to wait for Sentry's rate limit: for tests. */
  readonly wait?: (ms: number) => Promise<void>;
  readonly now?: () => Date;
  readonly newId?: () => string;
  /** Told when a Floor's could not all be done; it is tried again. */
  readonly onError?: (error: unknown, floorId?: string) => void;
}

export interface ProductionWatch {
  /** Reads every Floor now, then every five minutes. */
  start(): void;
  stop(): Promise<void>;
  /** Reads one Floor now, and files, edits and closes what follows. */
  read(floorId: string): Promise<void>;
  /** Its settings or token changed: reads it at once. */
  changed(floorId: string): void;
  /** Reads one page, for the Owner's **Test** (FR-449). */
  test(floorId: string): Promise<ConnectionTest>;
  overview(floorId: string): Promise<ProductionWatchOverview>;
  /** Whether an issue is one filed for a Production Error. */
  isFiled(floorId: string, issue: number): Promise<boolean>;
  /**
   * The Owner says which pull request caused an error, or that they do not
   * know (null), by its record's id or its issue's number (FR-459).
   */
  confirm(
    floorId: string,
    error: string | number,
    pullRequest: number | null,
  ): Promise<void>;
  /** How many Production Errors the Owner said an issue's work caused. */
  causedBy(floorId: string, issue: number): Promise<number>;
}

/**
 * What an Owner Comment on a Production Error's issue does (FR-459): keeps
 * the Owner's word, and answers what to reply.
 */
export const causeComments = (
  watch: Pick<ProductionWatch, "confirm" | "isFiled">,
) => ({
  isFiled: (floorId: string, issue: number) => watch.isFiled(floorId, issue),
  async confirm(
    floorId: string,
    issue: number,
    pullRequest: number | null,
  ): Promise<string> {
    try {
      await watch.confirm(floorId, issue, pullRequest);
      return pullRequest === null
        ? "Noted: no pull request is counted as the cause of this error."
        : `Noted: #${String(pullRequest)} caused this error. The Scorecard counts it once for its Agents and Models.`;
    } catch (error) {
      if (error instanceof ProductionWatchError) {
        return `Not noted. ${error.message}`;
      }
      throw error;
    }
  },
});

/** After this many readings in a row that failed, the Owner is told. */
export const failuresToTell = 3;
/** Clocks differ, and an error may be written after one seen later. */
const overlapMs = 10 * 60_000;
const hourMs = 60 * 60_000;
/** How long how many each reading found is kept: two of the longest steps. */
const keptCountsMs = 62 * 24 * hourMs;
/** How many issues' errors are asked for one by one in a reading. */
const maxAsked = 50;
const maxShown = 50;

const connectionOf = (settings: ProductionWatchSettings): string =>
  JSON.stringify([
    settings.address,
    settings.organization,
    settings.project,
    settings.environment,
  ]);
/** What is kept of an error each time that it is read (FR-453). */
const keptOf = ({
  type,
  message,
  occurrences,
  people,
  firstSeen,
  lastSeen,
}: SentryError) => ({
  type,
  message,
  occurrences,
  people,
  firstSeen,
  lastSeen,
});
const dayOf = (at: Date): string => at.toISOString().slice(0, 10);

export function createProductionWatch(
  options: ProductionWatchOptions,
): ProductionWatch {
  const { store, floors, tokens, github, events, notices } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? randomUUID;
  const inTurn = createTurns();
  const causes = createCauses({
    deployments: options.deployments,
    events,
    plain: (text) => plainLine(redactor, text),
  });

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

  const sentryOf = async (
    floorId: string,
    settings: ProductionWatchSettings,
  ): Promise<SentryClient | undefined> => {
    const token = await tokens.value(floorId, "sentry", settings.address);
    return token === undefined
      ? undefined
      : createSentry({
          settings,
          token,
          redactor,
          fetch: options.fetch,
          now,
          ...(options.wait === undefined ? {} : { wait: options.wait }),
        });
  };

  const dismiss = async (noticeId: string | null | undefined) => {
    if (noticeId !== null && noticeId !== undefined) {
      await notices.dismiss(noticeId).catch(() => undefined);
    }
  };

  /** A reading that failed, and why (FR-451). */
  const failed = async (
    floor: FloorRecord,
    watch: ProductionWatchRecord,
    error: unknown,
  ): Promise<void> => {
    if (!(error instanceof SentryReadError)) {
      options.onError?.(error, floor.id);
    }
    const reason = clip(
      redactor.redactText(
        error instanceof SentryReadError
          ? error.message
          : "AI Office could not read it.",
      ),
      500,
    );
    const failures = watch.failures + 1;
    let { noticeId } = watch;
    if (failures >= failuresToTell && noticeId === null) {
      ({ id: noticeId } = await notices.raise({
        kind: "action",
        title: clip(
          `${floor.name}'s production errors cannot be read from Sentry`,
          200,
        ),
        floorId: floor.id,
        details: `${reason}\n\nUntil it can be read, no new error is filed. That does not mean that there are none. This Notice closes when reading works again.`,
        actions: [
          {
            id: openProductionWatchAction,
            label: "Open Production Watch",
            href: floorProductionWatchPath(floor.id),
          },
        ],
      }));
      await events.publish({
        type: "production_watch.read_failed",
        version: 1,
        floorId: floor.id,
        reason,
      });
    }
    await store.setWatch({ ...watch, failures, reason, noticeId });
  };

  /** Keeps what a reading found, and how many happened since the last. */
  const keep = async (
    floor: FloorRecord,
    settings: ProductionWatchSettings,
    watch: ProductionWatchRecord,
    found: readonly SentryError[],
    at: Date,
  ): Promise<void> => {
    const baseline = watch.baselineAt === null;
    const known = new Map(
      (await store.errors.list(floor.id))
        .filter(({ connection }) => connection === watch.connection)
        .map((error) => [error.errorId, error]),
    );
    let occurrences = 0;
    let newErrors = 0;
    for (const read of found) {
      const errorId = read.id;
      const error = keptOf(read);
      const before = known.get(errorId);
      if (before === undefined) {
        occurrences += error.occurrences;
        newErrors += 1;
        await store.errors.add({
          id: newId(),
          floorId: floor.id,
          connection: watch.connection,
          errorId,
          baseline,
          sentryUrl: sentryLink(settings, errorId),
          resolved: false,
          createdAt: at,
          ...error,
        });
      } else {
        occurrences += Math.max(error.occurrences - before.occurrences, 0);
        await store.errors.update(before.id, { ...error, resolved: false });
      }
    }
    if (!baseline) {
      await store.addCount(floor.id, {
        at,
        occurrences: Math.min(occurrences, 2_000_000_000),
        newErrors,
      });
      await store.deleteCounts(floor.id, new Date(at.getTime() - keptCountsMs));
    }
  };

  /** An issue on GitHub is this record's: keeps that, and says so once. */
  const filed = async (
    record: ProductionErrorIssueRecord,
    error: ProductionErrorRecord,
    issue: Issue,
  ): Promise<void> => {
    await store.issues.update(record.id, {
      issue: issue.number,
      url: issue.htmlUrl,
    });
    await events.publish({
      type: "production_error.filed",
      version: 1,
      floorId: record.floorId,
      issue: issue.number,
      url: issue.htmlUrl,
      occurrences: error.occurrences,
      returned: record.previousIssue !== null,
    });
  };

  const file = async (
    client: RepositoryClient,
    record: ProductionErrorIssueRecord,
    error: ProductionErrorRecord,
  ): Promise<void> => {
    await client.ensureLabel(productionErrorLabel);
    await filed(
      record,
      error,
      await client.createIssue({
        title: errorTitle(error, record.frames),
        body: errorBody(record, error),
        labels: [productionErrorLabel.name],
      }),
    );
  };

  /** Finishes what a restart, or GitHub, stopped being filed (FR-452). */
  const finishFiling = async (
    client: RepositoryClient,
    record: ProductionErrorIssueRecord,
    error: ProductionErrorRecord,
  ): Promise<void> => {
    const marker = errorMarker(record.id);
    const found = (
      await client.listIssues({
        labels: [productionErrorLabel.name],
        state: "all",
      })
    ).find(({ byApp, body }) => byApp === true && body.includes(marker));
    await (found === undefined
      ? file(client, record, error)
      : filed(record, error, found));
  };

  /** Where each Floor's one-by-one asking had got to. */
  const askedTo = new Map<string, number>();

  /** Follows what was filed: repeats, fixes and closing (FR-456). */
  const follow = async (
    floor: FloorRecord,
    client: RepositoryClient,
    sentry: SentryClient,
    connection: string,
    found: ReadonlySet<string>,
  ): Promise<void> => {
    const errorOf = new Map(
      (await store.errors.list(floor.id)).map((error) => [error.id, error]),
    );
    const tracked: {
      readonly record: ProductionErrorIssueRecord;
      readonly error: ProductionErrorRecord;
    }[] = [];
    for (const record of await store.issues.list(floor.id)) {
      const error = errorOf.get(record.errorId);
      if (record.closedAt !== null || error?.connection !== connection) {
        continue;
      }
      if (record.issue === null) {
        await finishFiling(client, record, error);
      } else {
        tracked.push({ record, error });
      }
    }
    if (tracked.length === 0) {
      return;
    }
    const open = new Map(
      (
        await client.listIssues({
          labels: [productionErrorLabel.name],
          state: "open",
        })
      ).map((issue) => [issue.number, issue]),
    );
    const from = askedTo.get(floor.id) ?? 0;
    const unseen = tracked.filter(({ error }) => !found.has(error.errorId));
    const toAsk = new Set(
      unseen.slice(from, from + maxAsked).map(({ error }) => error.id),
    );
    askedTo.set(
      floor.id,
      from + maxAsked >= unseen.length ? 0 : from + maxAsked,
    );
    for (const { record, error } of tracked) {
      try {
        await followOne(floor, client, sentry, record, error, {
          issue:
            open.get(record.issue ?? 0) ??
            (await client.getIssue(record.issue ?? 0)),
          ask: toAsk.has(error.id),
        });
      } catch (failure) {
        // Whatever it was closes nothing, and stops no other.
        options.onError?.(failure, floor.id);
      }
    }
  };

  const followOne = async (
    floor: FloorRecord,
    client: RepositoryClient,
    sentry: SentryClient,
    record: ProductionErrorIssueRecord,
    error: ProductionErrorRecord,
    { issue, ask }: { readonly issue: Issue; readonly ask: boolean },
  ): Promise<void> => {
    if (issue.state === "closed") {
      await store.issues.update(record.id, { closedAt: now() });
      return;
    }
    const fresh = ask ? await sentry.error(error.errorId) : undefined;
    if (fresh?.status === "resolved") {
      await store.errors.update(error.id, { resolved: true });
      if (record.settledAt !== null) {
        return;
      }
      const closing = !handedOver(issue);
      await client.createComment(issue.number, settledComment(closing));
      if (closing) {
        await client.closeIssue(issue.number);
      }
      await store.issues.update(record.id, {
        settledAt: now(),
        ...(closing ? { closedAt: now() } : {}),
      });
      await events.publish({
        type: "production_error.settled",
        version: 1,
        floorId: floor.id,
        issue: issue.number,
        url: issue.htmlUrl,
        closed: closing,
      });
      return;
    }
    // Unresolved again: when it is next resolved, that is said again.
    if (record.settledAt !== null && !error.resolved) {
      await store.issues.update(record.id, { settledAt: null });
    }
    const at = now();
    if (
      error.occurrences <= record.counted ||
      at.getTime() - record.countedAt.getTime() < hourMs
    ) {
      return;
    }
    // Kept first: were it not, one that fails would be tried every reading.
    await store.issues.update(record.id, {
      counted: error.occurrences,
      countedAt: at,
    });
    const text = countsComment(record, error, at);
    const commentId =
      record.commentId ??
      (record.countedAt.getTime() === record.createdAt.getTime()
        ? undefined
        : // One made just before a restart, by the same account as this
          // issue: anyone else could have written its marker.
          (await client.listComments(issue.number)).find(
            ({ author, body }) =>
              author === issue.author && body.includes(countsMarker(record.id)),
          )?.id);
    if (commentId === undefined) {
      const { id } = await client.createComment(issue.number, text);
      await store.issues.update(record.id, { commentId: id });
    } else {
      await client.updateComment(commentId, text);
      if (record.commentId === null) {
        await store.issues.update(record.id, { commentId });
      }
    }
  };

  /** Files new errors, those that happen most first (FR-452 to FR-455). */
  const fileNew = async (
    floor: FloorRecord,
    settings: ProductionWatchSettings,
    client: RepositoryClient,
    sentry: SentryClient,
    connection: string,
  ): Promise<void> => {
    const issues = await store.issues.list(floor.id);
    const byError = new Map<string, ProductionErrorIssueRecord>();
    const openErrors = new Set<string>();
    for (const record of issues) {
      byError.set(record.errorId, record);
      if (record.closedAt === null) {
        openErrors.add(record.errorId);
      }
    }
    const candidates: {
      readonly error: ProductionErrorRecord;
      readonly before: ProductionErrorIssueRecord | undefined;
    }[] = [];
    for (const error of await store.errors.list(floor.id)) {
      const before = byError.get(error.id);
      if (
        error.connection === connection &&
        !error.baseline &&
        !error.resolved &&
        !openErrors.has(error.id) &&
        (before === undefined ||
          (await causes.returned(floor, client, before, error.lastSeen)))
      ) {
        candidates.push({ error, before });
      }
    }
    candidates.sort((a, b) => b.error.occurrences - a.error.occurrences);

    const today = dayOf(now());
    let room =
      settings.dailyLimit -
      issues.filter(({ createdAt }) => dayOf(createdAt) === today).length;
    let waiting = 0;
    let files: string[] | undefined;
    for (const { error, before } of candidates) {
      if (room <= 0) {
        waiting += 1;
        continue;
      }
      // It may have waited for days: as it is now, or not at all.
      const fresh = await sentry.error(error.errorId);
      if (fresh === undefined) {
        continue;
      }
      if (fresh.status !== "unresolved") {
        await store.errors.update(error.id, { resolved: true });
        continue;
      }
      const current: ProductionErrorRecord = { ...error, ...keptOf(fresh) };
      files ??= await client.listFiles(floor.defaultBranch);
      const frames = ownFrames(await sentry.frames(error.errorId), files);
      const at = now();
      const record: ProductionErrorIssueRecord = {
        id: newId(),
        floorId: floor.id,
        errorId: error.id,
        issue: null,
        url: null,
        frames,
        ...(await causes.suspects(floor, client, current, frames)),
        previousIssue: before?.issue ?? null,
        commentId: null,
        counted: current.occurrences,
        countedAt: at,
        settledAt: null,
        closedAt: null,
        confirmedPullRequest: null,
        createdAt: at,
      };
      if (await store.issues.add(record)) {
        room -= 1;
        await file(client, record, current);
      }
    }
    await tellLimit(floor, settings, waiting, today);
  };

  /** Says once a day that errors wait for another (FR-454). */
  const tellLimit = async (
    floor: FloorRecord,
    { dailyLimit }: ProductionWatchSettings,
    waiting: number,
    today: string,
  ): Promise<void> => {
    const watch = await store.watch(floor.id);
    if (watch === undefined) {
      return;
    }
    const tell = waiting > 0 && watch.limitDay !== today;
    if (tell || watch.waiting !== waiting) {
      await store.setWatch({
        ...watch,
        waiting,
        ...(tell ? { limitDay: today } : {}),
      });
    }
    if (tell) {
      await notices.raise({
        kind: "info",
        title: clip(limitTitle(floor.name, waiting), 200),
        floorId: floor.id,
        details: limitDetails(dailyLimit),
      });
      await events.publish({
        type: "production_watch.limit_reached",
        version: 1,
        floorId: floor.id,
        limit: dailyLimit,
        waiting,
      });
    }
  };

  const readNow = async (floorId: string): Promise<void> => {
    const floor = await floors.get(floorId);
    if (floor === undefined) {
      return;
    }
    const settings = floor.archivedAt === null ? floor.productionWatch : null;
    const kept = await store.watch(floorId);
    if (settings === null) {
      await dismiss(kept?.noticeId);
      await store.deleteWatch(floorId);
      return;
    }
    const connection = connectionOf(settings);
    let watch: ProductionWatchRecord;
    if (kept?.connection === connection) {
      watch = kept;
    } else {
      await dismiss(kept?.noticeId);
      watch = {
        floorId,
        connection,
        baselineAt: null,
        readAt: null,
        failures: 0,
        reason: "",
        noticeId: null,
        limitDay: null,
        waiting: 0,
      };
      // What another project's readings found says nothing of this one's.
      await store.deleteCounts(floorId);
      await store.setWatch(watch);
    }
    const sentry = await sentryOf(floorId, settings);
    if (sentry === undefined) {
      return;
    }
    const at = now();
    let found: SentryError[];
    try {
      found = await sentry.unresolved(
        watch.baselineAt === null || watch.readAt === null
          ? undefined
          : new Date(watch.readAt.getTime() - overlapMs),
      );
    } catch (error) {
      await failed(floor, watch, error);
      return;
    }
    await keep(floor, settings, watch, found, at);
    await dismiss(watch.noticeId);
    await store.setWatch({
      ...watch,
      baselineAt: watch.baselineAt ?? at,
      readAt: at,
      failures: 0,
      reason: "",
      noticeId: null,
    });
    // Reading worked: what GitHub, or one error, stops now is tried again
    // at the next one, from what is kept.
    const client = github.repository(floor.repository);
    await follow(
      floor,
      client,
      sentry,
      connection,
      new Set(found.map(({ id }) => id)),
    );
    await fileNew(floor, settings, client, sentry, connection);
  };

  const read = (floorId: string): Promise<void> =>
    inTurn(floorId, () => readNow(floorId));

  /** Readings asked for and not ended: `stop` waits for them. */
  const reading = new Set<Promise<void>>();
  const attempt = (floorId: string): Promise<void> => {
    const done: Promise<void> = read(floorId)
      .catch((error: unknown) => {
        options.onError?.(error, floorId);
      })
      .finally(() => {
        reading.delete(done);
      });
    reading.add(done);
    return done;
  };

  const rounds = createRounds({
    async run() {
      try {
        // Archived Floors are not listed.
        await Promise.all(
          (await floors.list())
            .filter(({ productionWatch }) => productionWatch !== null)
            .map(({ id }) => attempt(id)),
        );
      } catch (error) {
        options.onError?.(error);
      }
    },
    intervalMs: () => Promise.resolve(options.intervalMs ?? 5 * 60_000),
  });

  /** The first issue a pull request of AI Office's was for. */
  const issueOf = async (
    floorId: string,
    pullRequest: number,
  ): Promise<number | undefined> => {
    const issues = (
      await events.history({
        filter: {
          floorId,
          types: ["pull_request.opened", "pull_request.merged"],
        },
        limit: 5000,
      })
    ).flatMap(({ event }) =>
      (event.type === "pull_request.opened" ||
        event.type === "pull_request.merged") &&
      event.pullRequest === pullRequest
        ? [event.issue]
        : [],
    );
    return issues.length === 0 ? undefined : Math.min(...issues);
  };

  const causedBy = async (floorId: string, issue: number): Promise<number> => {
    // An error counts once, however often it came back.
    const errors = new Map<number, Set<string>>();
    for (const { confirmedPullRequest, errorId } of await store.issues.list(
      floorId,
    )) {
      if (confirmedPullRequest !== null) {
        errors.set(
          confirmedPullRequest,
          (errors.get(confirmedPullRequest) ?? new Set()).add(errorId),
        );
      }
    }
    const caused = new Set<string>();
    for (const [pullRequest, ids] of errors) {
      if ((await issueOf(floorId, pullRequest)) === issue) {
        ids.forEach((id) => caused.add(id));
      }
    }
    return caused.size;
  };

  const recordOf = async (
    floorId: string,
    error: string | number,
  ): Promise<ProductionErrorIssueRecord | undefined> =>
    (await store.issues.list(floorId)).find(
      ({ id, issue }) => issue !== null && (id === error || issue === error),
    );

  // It only opens the page its `href` names.
  const unregister = notices.registerAction(openProductionWatchAction, () =>
    Promise.resolve(),
  );
  // Its settings or its token: another project is read at once.
  const unsubscribe = events.subscribe(
    ({ event }) => {
      if (
        event.type === "config.changed" &&
        event.floorId !== undefined &&
        event.keys.some(
          (key) => key === "productionWatch" || key === "serviceTokens.sentry",
        )
      ) {
        void attempt(event.floorId);
      }
    },
    { types: ["config.changed"] },
  );

  return {
    start() {
      rounds.start({ now: true });
    },
    async stop() {
      unsubscribe();
      unregister();
      await rounds.stop();
      await Promise.all(reading);
    },
    read,
    changed(floorId) {
      void attempt(floorId);
    },

    async test(floorId) {
      const { name, productionWatch } = await floorOf(floorId);
      if (productionWatch === null) {
        throw new ProductionWatchError(
          productionWatchErrorCodes.notConfigured,
          `${name} watches no Sentry project: save one first.`,
        );
      }
      const sentry = await sentryOf(floorId, productionWatch);
      if (sentry === undefined) {
        throw new ProductionWatchError(
          productionWatchErrorCodes.noToken,
          "Give the read-only token for this address first.",
        );
      }
      try {
        await sentry.test();
        return { works: true, message: "Sentry's errors can be read." };
      } catch (error) {
        if (error instanceof SentryReadError) {
          return { works: false, message: redactor.redactText(error.message) };
        }
        throw error;
      }
    },

    async overview(floorId) {
      const floor = await floorOf(floorId);
      const settings = floor.archivedAt === null ? floor.productionWatch : null;
      const hasToken =
        settings !== null &&
        (await tokens.value(floorId, "sentry", settings.address)) !== undefined;
      const kept = await store.watch(floorId);
      const watch =
        settings !== null && kept?.connection === connectionOf(settings)
          ? kept
          : undefined;
      const errorOf = new Map(
        (await store.errors.list(floorId)).map((error) => [error.id, error]),
      );
      return {
        hasToken,
        state:
          settings === null
            ? "off"
            : !hasToken
              ? "no_token"
              : watch === undefined ||
                  (watch.baselineAt === null && watch.failures === 0)
                ? "starting"
                : watch.failures > 0
                  ? "failing"
                  : "reading",
        reason: watch?.reason ?? "",
        readAt: watch?.readAt?.toISOString() ?? null,
        waiting: watch?.waiting ?? 0,
        errors: (await store.issues.list(floorId))
          .toReversed()
          .flatMap((record) => {
            const error = errorOf.get(record.errorId);
            return error === undefined ||
              record.issue === null ||
              record.url === null
              ? []
              : [
                  {
                    id: record.id,
                    issue: record.issue,
                    url: record.url,
                    sentryUrl: error.sentryUrl,
                    occurrences: error.occurrences,
                    people: error.people,
                    lastSeen: error.lastSeen.toISOString(),
                    suspects: record.suspects,
                    certain: record.certain,
                    confirmed: record.confirmedPullRequest,
                    closed: record.closedAt !== null,
                  },
                ];
          })
          .slice(0, maxShown),
      };
    },

    isFiled: async (floorId, issue) =>
      (await recordOf(floorId, issue)) !== undefined,

    confirm: (floorId, errorId, pullRequest) =>
      inTurn(floorId, async () => {
        const floor = await floorOf(floorId);
        const record = await recordOf(floorId, errorId);
        if (record?.issue == null || record.url === null) {
          throw new ProductionWatchError(
            productionWatchErrorCodes.notFound,
            "The Floor has filed no such Production Error.",
          );
        }
        if (record.confirmedPullRequest === pullRequest) {
          return;
        }
        if (pullRequest !== null) {
          const merged = await github
            .repository(floor.repository)
            .getPullRequest(pullRequest)
            .then((found) => found.merged)
            .catch((error: unknown) => {
              if (isGitHubError(error) && error.status === 404) {
                return false;
              }
              throw error;
            });
          if (!merged) {
            throw new ProductionWatchError(
              productionWatchErrorCodes.notMerged,
              `#${String(pullRequest)} is not a pull request that merged.`,
            );
          }
        }
        await store.issues.update(record.id, {
          confirmedPullRequest: pullRequest,
        });
        await events.publish({
          type: "production_error.cause_confirmed",
          version: 1,
          floorId,
          issue: record.issue,
          url: record.url,
          pullRequest,
        });
        // The one named before, if any, is no longer counted.
        const issues = new Set<number>();
        for (const named of [record.confirmedPullRequest, pullRequest]) {
          const issue =
            named === null ? undefined : await issueOf(floorId, named);
          if (issue !== undefined) {
            issues.add(issue);
          }
        }
        for (const issue of issues) {
          await options.onConfirmed?.(
            floorId,
            issue,
            await causedBy(floorId, issue),
          );
        }
      }),

    causedBy,
  };
}
