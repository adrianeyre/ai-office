import type { EventBus } from "@ai-office/events";
import { isGitHubError, type GitHubApp, type Issue } from "@ai-office/github";
import { createRedactor, type Redactor } from "@ai-office/shared";

import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { isOutsideIssue } from "../request-inbox/request-inbox.ts";
import { createRounds } from "../rounds.ts";
import type { CopiedIssue, IssueCopyStore } from "./store.ts";

// Keeping AI Office's copy of each Floor's issues fresh (Issues page PRD,
// FR-791, FR-797, FR-798). Each round reads from GitHub what changed since
// the last, about once a minute, and all of it once a day, so that an issue
// deleted there goes. A webhook has a Floor's read at once, and what AI
// Office itself does to an issue has that one read again. While GitHub
// cannot be read the copy stands, and the page says when it last could.
//
// Every text is redacted before it is kept, and all of them again when a
// new secret is registered. Nobody but the Owner is shown the copy, and
// nothing here gives an issue's text to an Agent.

/** Read again from before the last reading: clocks differ. */
const overlapMs = 5 * 60_000;
const allEveryMs = 24 * 60 * 60_000;
const pageSize = 200;

export interface IssueCopy {
  /** Reads one Floor's changes from GitHub now, or every Floor's. */
  refresh(floorId?: string): Promise<void>;
  /** Reads one issue again, as when AI Office has just changed it. */
  refreshIssue(floorId: string, issue: number): Promise<void>;
  /** Why a Floor's last reading failed; undefined when it did not. */
  problem(floorId: string): string | undefined;
  /**
   * Has a Floor's changes read soon, as a webhook asks. One deleted on GitHub,
   * or moved to another repository, is among no changes: when one is `gone`,
   * every issue is read, to see which.
   */
  trigger(floorId: string, how?: { readonly gone?: boolean }): void;
  start(): void;
  stop(): Promise<void>;
}

export interface IssueCopyOptions {
  readonly store: IssueCopyStore;
  readonly floors: Pick<FloorStore, "get" | "list">;
  readonly github: GitHubApp;
  readonly events: Pick<EventBus, "publish" | "subscribe">;
  /** The Owner's login on GitHub, read afresh. */
  readonly ownerLogin: () => Promise<string>;
  /** Issues adopted in the Request Inbox, or filed as the Owner approved. */
  readonly adopted: (floorId: string) => Promise<ReadonlySet<number>>;
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  readonly intervalMs?: number;
  readonly onError?: (error: unknown, floorId?: string) => void;
}

/** Why GitHub could not be read, without what a failure may quote. */
const problemOf = (error: unknown): string =>
  isGitHubError(error, 404)
    ? "GitHub says that this repository is not there, or that AI Office may not read it."
    : isGitHubError(error, 401) || isGitHubError(error, 403)
      ? "GitHub refused AI Office, or its limit of requests is reached."
      : "GitHub could not be read.";

export function createIssueCopy(options: IssueCopyOptions): IssueCopy {
  const { store, floors, github, events } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const problems = new Map<string, string>();
  /** Whom each Floor's issues were last read for. */
  const readFor = new Map<string, string>();

  const copied = async (
    floor: FloorRecord,
    issue: Issue,
    owner: string,
    adopted: ReadonlySet<number>,
    known: Pick<CopiedIssue, "changedAt" | "outside" | "labels"> | undefined,
  ): Promise<CopiedIssue> => {
    const at = new Date(issue.updatedAt ?? issue.createdAt ?? now());
    const labels = issue.labels.map((label) => redactor.redactText(label));
    const same =
      known?.changedAt.getTime() === at.getTime() &&
      known.labels.join("\n") === labels.join("\n") &&
      readFor.get(floor.id) === owner;
    return {
      floorId: floor.id,
      issue: issue.number,
      title: redactor.redactText(issue.title),
      body: redactor.redactText(issue.body),
      url: issue.htmlUrl,
      state: issue.state,
      labels,
      author: issue.author,
      outside: adopted.has(issue.number)
        ? false
        : same
          ? known.outside
          : // Someone else's, until GitHub says that the Owner labelled it.
            await isOutsideIssue(github, floor, issue, owner).catch(
              (error: unknown) => {
                options.onError?.(error, floor.id);
                return true;
              },
            ),
      createdAt: new Date(issue.createdAt ?? at),
      changedAt: at,
    };
  };

  const isSame = (a: CopiedIssue, b: CopiedIssue): boolean =>
    a.title === b.title &&
    a.body === b.body &&
    a.state === b.state &&
    a.outside === b.outside &&
    a.changedAt.getTime() === b.changedAt.getTime() &&
    a.labels.join("\n") === b.labels.join("\n");

  /** Keeps what was read; answers how many issues it changed. */
  const keep = async (
    floor: FloorRecord,
    issues: readonly Issue[],
    first: boolean,
  ): Promise<number> => {
    const [owner, adopted] = await Promise.all([
      options.ownerLogin(),
      options.adopted(floor.id),
    ]);
    let changed = 0;
    for (let from = 0; from < issues.length; from += pageSize) {
      const fresh: CopiedIssue[] = [];
      for (const issue of issues.slice(from, from + pageSize)) {
        const known = first
          ? undefined
          : await store.get(floor.id, issue.number);
        const read = await copied(floor, issue, owner, adopted, known);
        if (known !== undefined && isSame(known, read)) {
          continue;
        }
        fresh.push(read);
        if (known !== undefined && known.state !== read.state) {
          await events.publish({
            type: read.state === "closed" ? "issue.closed" : "issue.reopened",
            version: 1,
            floorId: floor.id,
            issue: read.issue,
            url: read.url,
          });
        }
      }
      await store.put(fresh);
      changed += fresh.length;
    }
    return changed;
  };

  const tell = async (floorId: string, changed: number): Promise<void> => {
    if (changed > 0) {
      await events.publish({
        type: "repository.issues_changed",
        version: 1,
        floorId,
        changed,
      });
    }
  };

  // A Floor's readings one after another, so no older one is kept last.
  const readings = new Map<string, Promise<unknown>>();
  const inTurn = <Result>(
    floorId: string,
    work: () => Promise<Result>,
  ): Promise<Result> => {
    const next = (readings.get(floorId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(work);
    readings.set(floorId, next);
    return next;
  };

  const readFloor = (floor: FloorRecord, whole: boolean): Promise<void> =>
    inTurn(floor.id, async () => {
      const at = now();
      try {
        const reads = await store.reads(floor.id);
        const owner = await options.ownerLogin();
        const all =
          whole ||
          reads === undefined ||
          at.getTime() - reads.allReadAt.getTime() >= allEveryMs ||
          (readFor.has(floor.id) && readFor.get(floor.id) !== owner);
        const issues = await github.repository(floor.repository).listIssues({
          state: "all",
          ...(all
            ? {}
            : {
                since: new Date(
                  reads.readAt.getTime() - overlapMs,
                ).toISOString(),
              }),
        });
        let changed = await keep(floor, issues, reads === undefined);
        if (all) {
          changed += await store.keepOnly(
            floor.id,
            issues.map(({ number }) => number),
          );
        }
        await store.recordRead(floor.id, at, all);
        readFor.set(floor.id, owner);
        const recovered = problems.delete(floor.id);
        await tell(floor.id, recovered ? Math.max(1, changed) : changed);
      } catch (error) {
        problems.set(floor.id, problemOf(error));
        options.onError?.(error, floor.id);
      }
    });

  /** The redactor's revision the whole copy was last redacted at. */
  let redactedAt: number | undefined;
  const redactAgain = async (): Promise<void> => {
    const revision = redactor.revision();
    if (revision === redactedAt) {
      return;
    }
    let after: CopiedIssue | undefined;
    for (;;) {
      const page = await store.page(after, pageSize);
      after = page.at(-1);
      if (after === undefined) {
        break;
      }
      await store.put(
        page.flatMap((issue) => {
          const clean = {
            ...issue,
            title: redactor.redactText(issue.title),
            body: redactor.redactText(issue.body),
            labels: issue.labels.map((label) => redactor.redactText(label)),
          };
          return isSame(issue, clean) ? [] : [clean];
        }),
      );
    }
    redactedAt = revision;
  };

  const refresh = async (floorId?: string, whole = false): Promise<void> => {
    await redactAgain().catch((error: unknown) => options.onError?.(error));
    const each = (await floors.list()).filter(
      ({ id }) => floorId === undefined || id === floorId,
    );
    // A few at once: one slow repository does not hold up the rest.
    const waiting = [...each];
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let next = waiting.shift(); next; next = waiting.shift()) {
          await readFloor(next, whole);
        }
      }),
    );
  };

  const refreshIssue: IssueCopy["refreshIssue"] = async (floorId, issue) => {
    const floor = await floors.get(floorId);
    // Before the first reading there is no copy to keep in step.
    if (
      floor?.archivedAt !== null ||
      (await store.reads(floorId)) === undefined
    ) {
      return;
    }
    await inTurn(floorId, async () => {
      try {
        const read = await github.repository(floor.repository).getIssue(issue);
        await tell(floorId, await keep(floor, [read], false));
      } catch (error) {
        if (isGitHubError(error, 404)) {
          await store.remove(floorId, issue);
          await tell(floorId, 1);
          return;
        }
        options.onError?.(error, floorId);
      }
    });
  };

  const rounds = createRounds({
    run: () => refresh().catch((error: unknown) => options.onError?.(error)),
    intervalMs: () => Promise.resolve(options.intervalMs ?? 60_000),
  });

  /** What waits to be read soon: a Floor's changes, or single issues. */
  const soon = new Map<string, () => Promise<void>>();
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let flushing: Promise<unknown> = Promise.resolve();
  const readSoon = (key: string, read: () => Promise<void>): void => {
    if (!running) {
      return;
    }
    soon.set(key, read);
    timer ??= setTimeout(() => {
      timer = undefined;
      const reads = [...soon.values()];
      soon.clear();
      flushing = Promise.all(
        reads.map((each) =>
          each().catch((error: unknown) => options.onError?.(error)),
        ),
      );
    }, 250);
  };

  const issueSoon = (floorId: string, issue: number): void => {
    readSoon(`${floorId}#${String(issue)}`, () => refreshIssue(floorId, issue));
  };

  let unsubscribe: (() => void) | undefined;
  return {
    refresh: (floorId) => refresh(floorId),
    refreshIssue,
    problem: (floorId) => problems.get(floorId),
    trigger(floorId, { gone = false } = {}) {
      readSoon(gone ? `${floorId}, all` : floorId, () =>
        refresh(floorId, gone),
      );
    },
    start() {
      if (running) {
        return;
      }
      running = true;
      rounds.start({ now: true });
      unsubscribe = events.subscribe(
        ({ event }) => {
          if (event.type === "floor.created") {
            readSoon(event.floorId, () => refresh(event.floorId));
          } else if ("issue" in event && "floorId" in event) {
            const { floorId, issue } = event;
            if (floorId !== undefined && issue !== undefined) {
              issueSoon(floorId, issue);
            }
          }
        },
        {
          types: [
            "floor.created",
            "issue.picked_up",
            "issue.label_changed",
            "issue.triaged",
            "pull_request.merged",
            "manager.issue_filed",
            "grilling.issue_filed",
            "request.adopted",
            "owner.comment",
          ],
        },
      );
    },
    async stop() {
      running = false;
      clearTimeout(timer);
      timer = undefined;
      soon.clear();
      unsubscribe?.();
      unsubscribe = undefined;
      await rounds.stop();
      await flushing;
    },
  };
}
