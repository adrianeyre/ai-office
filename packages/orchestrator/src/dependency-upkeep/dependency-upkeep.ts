import { randomUUID } from "node:crypto";

import {
  configChanged,
  sameValue,
  settingChanges,
  type EventBus,
} from "@ai-office/events";
import {
  isGitHubError,
  type GitHubApp,
  type Issue,
  type RepositoryClient,
  type SecurityAlert,
} from "@ai-office/github";
import {
  addDays,
  createRedactor,
  dayIn,
  defaultDependencyUpkeep,
  dependencyUpkeepErrorCodes,
  dependencyUpkeepLabel,
  floorErrorCodes,
  intakeLabel,
  isPipelineStage,
  maxWeeklyUpgrades,
  nextRecurringRun,
  upkeepRunSchema,
  weekdayOf,
  type DependencyUpkeepErrorCode,
  type DependencyUpkeepOverview,
  type DependencyUpkeepSettings,
  type Redactor,
  type UpkeepLeftOut,
  type UpkeepMajor,
  type UpkeepUpgrade,
} from "@ai-office/shared";

import { FloorError } from "../floors/errors.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { pickUpIssue, type IntakeQueue } from "../intake/intake.ts";
import type { OwnerOnlyRule } from "../merge/merge.ts";
import { positionOf, type Pipeline } from "../pipeline/pipeline.ts";
import { createRounds } from "../rounds.ts";
import { issueBranch } from "../sandbox/branch.ts";
import { plainLine } from "../security-alerts/group.ts";
import type { SecurityAlertStore } from "../security-alerts/store.ts";
import {
  manifestsAmong,
  privateRegistries,
  rangesIn,
  readDependencies,
  type Dependency,
} from "./manifests.ts";
import type { PackageRegistry } from "./registry.ts";
import type { DependencyUpkeepStore, UpkeepRunRecord } from "./store.ts";
import {
  chooseVersions,
  compareVersions,
  parseVersion,
  rangeStart,
  type Version,
} from "./versions.ts";
import {
  majorMarker,
  parseUpkeepReport,
  plainNotes,
  upkeepIssueBody,
  upkeepMarker,
  upkeepSection,
  upkeepTitle,
  withReport,
  withSection,
} from "./words.ts";

// Dependency Upkeep (its PRD, FR-549 to FR-560): once a week, each Floor
// that turned it on has the upgrades of its npm dependencies chosen by
// plain rules, filed as one issue and handed to its coder, whose pull
// request goes through every Stage and waits for the Owner.
//
// - **Never merged automatically.** The Merge Policy asks `ownerOnly`
//   whether an issue or pull request is one of these. It is known by AI
//   Office's own record of what it filed, never by a label, so no label
//   added or taken off changes it.
// - **Once a week.** A run is kept before anything is filed, one a week and
//   one at a time on a Floor, and its issue's text carries the run's id.
//   One a restart cut short carries on, and finds its issue by it.
// - **What was made is read, not believed.** Whether an upgrade is in the
//   pull request comes from its branch's `package.json` files; only why,
//   and what had to be fixed, come from the coder.

/** How often it looks for a run that is due, or one to carry on. */
const lookEveryMs = 5 * 60_000;
/** How long choosing a week's upgrades may take. */
const chooseTimeoutMs = 10 * 60_000;
/** How many packages are asked about at once. */
const askedAtOnce = 6;
/** The runs the card shows. */
const shownRuns = 8;

/** Why the Merge Policy sends its pull request to the Owner (FR-558). */
export const upkeepMergeReason =
  "it is Dependency Upkeep's, which only you merge";

/**
 * What the Merge Policy asks of each pull request, before any policy or
 * label: whether its issue, or it, is one Dependency Upkeep filed.
 */
export const upkeepOwnerOnly =
  (
    store: Pick<DependencyUpkeepStore, "ofIssue" | "ofPullRequest">,
  ): OwnerOnlyRule =>
  async (floorId, issues, pullRequest) => {
    if ((await store.ofPullRequest(floorId, pullRequest)) !== undefined) {
      return upkeepMergeReason;
    }
    for (const issue of issues) {
      if ((await store.ofIssue(floorId, issue)) !== undefined) {
        return upkeepMergeReason;
      }
    }
    return undefined;
  };

export class DependencyUpkeepError extends Error {
  readonly code: DependencyUpkeepErrorCode;

  constructor(code: DependencyUpkeepErrorCode, message: string) {
    super(message);
    this.name = "DependencyUpkeepError";
    this.code = code;
  }
}

export interface DependencyUpkeepOptions {
  readonly store: DependencyUpkeepStore;
  readonly floors: Pick<FloorStore, "get">;
  readonly github: GitHubApp;
  readonly events: EventBus;
  readonly pipeline: Pipeline;
  readonly queue: IntakeQueue;
  /** The Security Alerts AI Office filed issues for (FR-553). */
  readonly alerts: Pick<SecurityAlertStore, "issues">;
  readonly registry: PackageRegistry;
  /** The Office's time zone. */
  readonly timeZone: () => Promise<string>;
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  readonly onError?: (error: unknown, floorId?: string) => void;
}

/** What an issue's work came to, as its coder delivered it. */
export interface DeliveredWork {
  readonly floorId: string;
  readonly issue: number;
  readonly pullRequest: number;
  /** The coder's closing message: untrusted. */
  readonly text: string | null;
}

export interface DependencyUpkeep {
  overview(floorId: string): Promise<DependencyUpkeepOverview>;
  setSettings(
    floorId: string,
    settings: DependencyUpkeepSettings,
  ): Promise<void>;
  /** The Owner runs it now: refused when this week has had its one. */
  runNow(floorId: string): Promise<void>;
  /** Files an issue for a major version, which waits for the Owner (FR-552). */
  fileMajor(floorId: string, runId: string, name: string): Promise<void>;
  /** The coder pushed an issue's work: writes what it came to (FR-557). */
  delivered(work: DeliveredWork): Promise<void>;
  /** Why only the Owner merges this; undefined when it is not its (FR-558). */
  readonly ownerOnly: OwnerOnlyRule;
  /** Looks once: runs what is due, and carries on what was cut short. */
  look(): Promise<void>;
  start(): void;
  stop(): Promise<void>;
}

const reasonOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error))
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, 400) || "it gave no reason";

/** The Monday of the week `at` is in. */
export const weekOf = (at: Date, timeZone: string): string => {
  const day = dayIn(at, timeZone);
  return addDays(day, -((weekdayOf(day) + 6) % 7));
};

/** Whether an issue has been handed over: its work may have begun. */
const handedOver = (issue: Issue): boolean =>
  issue.state === "open" &&
  issue.labels.some(
    (label) => label.toLowerCase() === intakeLabel || isPipelineStage(label),
  );

interface Chosen {
  readonly upgrades: UpkeepUpgrade[];
  readonly leftOut: UpkeepLeftOut[];
  readonly majors: UpkeepMajor[];
}

export function createDependencyUpkeep(
  options: DependencyUpkeepOptions,
): DependencyUpkeep {
  const { store, events } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const stopping = new AbortController();

  const floorOf = async (
    floorId: string,
    changing = false,
  ): Promise<FloorRecord> => {
    const floor = await options.floors.get(floorId);
    if (floor === undefined) {
      throw new FloorError(
        floorErrorCodes.floorNotFound,
        `There is no Floor "${floorId}".`,
      );
    }
    if (changing && floor.archivedAt !== null) {
      throw new FloorError(
        floorErrorCodes.floorArchived,
        `The Floor "${floor.name}" is archived.`,
      );
    }
    return floor;
  };

  const readManifests = async (
    client: RepositoryClient,
    paths: readonly string[],
    ref: string,
  ) => {
    const read: { path: string; text: string }[] = [];
    for (const path of paths) {
      const text = await client.getFileContent(path, ref);
      if (text !== undefined) {
        read.push({ path, text });
      }
    }
    return read;
  };

  /**
   * The open Security Alerts on npm packages, by name: the version each is
   * fixed in, the issue filed for it and whether that is being worked.
   */
  const alertsOn = async (
    floor: FloorRecord,
    client: RepositoryClient,
  ): Promise<
    Map<
      string,
      {
        readonly fixedIn: Version | undefined;
        readonly issue: number | null;
        readonly worked: boolean;
      }
    >
  > => {
    const found = new Map<
      string,
      { fixedIn: Version | undefined; issue: number | null; worked: boolean }
    >();
    // Reading them needs a permission the Owner may not have given.
    const read = await client.securityAlerts("dependency");
    if (read.status !== "read") {
      return found;
    }
    const byPackage = new Map<string, SecurityAlert[]>();
    for (const alert of read.alerts) {
      if (alert.package?.ecosystem === "npm") {
        const { name } = alert.package;
        byPackage.set(name, [...(byPackage.get(name) ?? []), alert]);
      }
    }
    const filed = await options.alerts.issues(floor.id);
    for (const [name, alerts] of byPackage) {
      const record = filed.findLast(
        (each) =>
          each.issue !== null &&
          each.alerts.some(
            ({ kind, number }) =>
              kind === "dependency" &&
              alerts.some((alert) => alert.number === number),
          ),
      );
      const issue =
        record?.issue === null || record?.issue === undefined
          ? undefined
          : await client.getIssue(record.issue).catch((error: unknown) => {
              if (isGitHubError(error, 404)) {
                return undefined;
              }
              throw error;
            });
      found.set(name, {
        // The one that fixes them all.
        fixedIn: alerts
          .flatMap(({ fixedVersion }) => {
            const version =
              fixedVersion === null ? undefined : parseVersion(fixedVersion);
            return version === undefined ? [] : [version];
          })
          .sort(compareVersions)
          .at(-1),
        issue: issue?.state === "open" ? issue.number : null,
        worked: issue !== undefined && handedOver(issue),
      });
    }
    return found;
  };

  /** The week's upgrades, by the rules (FR-551 to FR-554). */
  const choose = async (floor: FloorRecord): Promise<Chosen> => {
    const signal = AbortSignal.any([
      stopping.signal,
      AbortSignal.timeout(chooseTimeoutMs),
    ]);
    const client = options.github.repository(floor.repository);
    const head = (await client.getBranch(floor.defaultBranch))?.sha;
    if (head === undefined) {
      throw new Error(
        `${floor.repository} has no ${floor.defaultBranch} branch`,
      );
    }
    const paths = manifestsAmong(await client.listFiles(head));
    if (paths.length === 0) {
      throw new Error("the repository has no package.json any more");
    }
    const npmrc = (await client.getFileContent(".npmrc", head)) ?? "";
    const { dependencies, leftOut } = readDependencies(
      await readManifests(client, paths, head),
      privateRegistries(npmrc),
    );
    const alerts = await alertsOn(floor, client);
    const chosen: Chosen = { upgrades: [], leftOut: [...leftOut], majors: [] };
    const leave = (name: string, reason: string) => {
      chosen.leftOut.push({ name, reason });
    };

    const consider = async (dependency: Dependency): Promise<void> => {
      const { name, manifests } = dependency;
      const from = parseVersion(dependency.from);
      if (from === undefined) {
        return;
      }
      const alert = alerts.get(name);
      if (alert?.worked === true) {
        leave(
          name,
          `its Security Alert is being worked${alert.issue === null ? "" : ` in #${String(alert.issue)}`}`,
        );
        return;
      }
      let facts;
      try {
        facts = await options.registry.facts(name, signal);
      } catch (error) {
        signal.throwIfAborted();
        leave(name, `npm's registry could not be read: ${reasonOf(error)}`);
        return;
      }
      if (facts === undefined) {
        leave(name, "npm's public registry does not have it");
        return;
      }
      const versions = chooseVersions(
        from,
        facts.versions,
        now(),
        alert?.fixedIn,
      );
      if (versions.major !== undefined) {
        chosen.majors.push({
          name,
          from: dependency.from,
          to: versions.major,
          issue: null,
          url: null,
        });
      }
      if (versions.fix === "too_new") {
        leave(
          name,
          "the version that fixes its Security Alert is less than 7 days old",
        );
        if (versions.to === undefined) {
          return;
        }
      }
      const to =
        versions.to === undefined ? undefined : parseVersion(versions.to);
      if (to === undefined || versions.to === undefined) {
        return;
      }
      const notes = await options.registry
        .notes(name, facts, from, to, signal)
        .catch(() => "");
      signal.throwIfAborted();
      chosen.upgrades.push({
        name,
        from: dependency.from,
        to: versions.to,
        manifests: [...manifests],
        notes: plainNotes(redactor, notes),
        alert:
          alert !== undefined && versions.fix === "in_time"
            ? { issue: alert.issue }
            : null,
        made: null,
        changed: "",
        fixed: "",
        reason: "",
      });
    };

    const waiting = [...dependencies];
    await Promise.all(
      Array.from({ length: askedAtOnce }, async () => {
        for (let next = waiting.shift(); next; next = waiting.shift()) {
          await consider(next);
        }
      }),
    );
    const byName = (a: { name: string }, b: { name: string }) =>
      a.name < b.name ? -1 : 1;
    // A Security Alert's fix comes first (FR-553).
    chosen.upgrades.sort(
      (a, b) =>
        Number(b.alert !== null) - Number(a.alert !== null) || byName(a, b),
    );
    chosen.majors.sort(byName);
    for (const { name } of chosen.upgrades.splice(maxWeeklyUpgrades)) {
      leave(name, "there were too many this week, so it waits for the next");
    }
    chosen.leftOut.sort(byName);
    return {
      ...chosen,
      leftOut: chosen.leftOut.map(({ name, reason }) => ({
        name: plainLine(redactor, name),
        reason: plainLine(redactor, reason),
      })),
    };
  };

  /** The run's issue on GitHub, filed before a restart or now (FR-555). */
  const fileIssue = async (
    client: RepositoryClient,
    run: UpkeepRunRecord,
  ): Promise<Issue> => {
    if (run.issue !== null) {
      return client.getIssue(run.issue);
    }
    const marker = upkeepMarker(run.id);
    const found = (
      await client.listIssues({
        labels: [dependencyUpkeepLabel.name],
        state: "all",
      })
    ).find(({ byApp, body }) => byApp === true && body.includes(marker));
    if (found !== undefined) {
      return found;
    }
    await client.ensureLabel(dependencyUpkeepLabel);
    return client.createIssue({
      title: upkeepTitle(run.week),
      body: upkeepIssueBody(run),
      labels: [dependencyUpkeepLabel.name, intakeLabel],
    });
  };

  /** Takes a run from wherever it is to its work being queued. */
  const carryOn = async (
    floor: FloorRecord,
    given: UpkeepRunRecord,
  ): Promise<void> => {
    let run = given;
    const update = async (changes: Partial<UpkeepRunRecord>) => {
      await store.update(run.id, changes);
      run = { ...run, ...changes };
    };
    if (!run.chosen) {
      let chosen: Chosen;
      try {
        chosen = await choose(floor);
      } catch (error) {
        if (stopping.signal.aborted) {
          // AI Office is stopping: it carries on when it is back.
          return;
        }
        const reason = redactor.redactText(reasonOf(error));
        await update({ status: "failed", reason });
        await events.publish({
          type: "dependency_upkeep.failed",
          version: 1,
          floorId: floor.id,
          reason,
        });
        return;
      }
      if (chosen.upgrades.length === 0) {
        await update({ ...chosen, status: "nothing", chosen: true });
        await events.publish({
          type: "dependency_upkeep.nothing_to_do",
          version: 1,
          floorId: floor.id,
          leftOut: chosen.leftOut.length,
          majors: chosen.majors.length,
        });
        return;
      }
      await update({ ...chosen, chosen: true });
    }
    // From here it may have been filed, so a failure is tried again.
    const client = options.github.repository(floor.repository);
    const issue = await fileIssue(client, run);
    // Recorded before its work is queued: its merge is held because of it.
    await update({ issue: issue.number, url: issue.htmlUrl });
    if (
      issue.state === "open" &&
      positionOf(issue.number, issue.labels).stage === null
    ) {
      await pickUpIssue(
        { pipeline: options.pipeline, queue: options.queue, events },
        floor,
        issue,
      );
    }
    await update({ status: "working" });
    await events.publish({
      type: "dependency_upkeep.filed",
      version: 1,
      floorId: floor.id,
      issue: issue.number,
      url: issue.htmlUrl,
      upgrades: run.upgrades.length,
      leftOut: run.leftOut.length,
      majors: run.majors.length,
    });
  };

  /** Notes that a run's issue and pull request have gone, once they have. */
  const settle = async (
    floor: FloorRecord,
    run: UpkeepRunRecord,
  ): Promise<void> => {
    if (run.issue === null) {
      return;
    }
    const client = options.github.repository(floor.repository);
    const [issue, pulls] = await Promise.all([
      client.getIssue(run.issue).catch((error: unknown) => {
        if (isGitHubError(error, 404)) {
          return undefined;
        }
        throw error;
      }),
      run.pullRequest === null
        ? client.listPullRequests({
            head: issueBranch(run.issue, upkeepTitle(run.week)),
            state: "all",
          })
        : client.getPullRequest(run.pullRequest).then((pull) => [pull]),
    ]);
    const merged = pulls.find((pull) => pull.merged);
    if (merged !== undefined) {
      await store.update(run.id, {
        status: "merged",
        pullRequest: merged.number,
      });
    } else if (
      pulls.length > 0
        ? pulls.every(({ state }) => state === "closed")
        : issue?.state !== "open"
    ) {
      await store.update(run.id, { status: "closed" });
    }
  };

  /** One thing at a time on a Floor. */
  const queues = new Map<string, Promise<unknown>>();
  const alone = <Value>(
    floorId: string,
    work: () => Promise<Value>,
  ): Promise<Value> => {
    const next = (queues.get(floorId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(work);
    queues.set(floorId, next);
    return next;
  };

  /** The Floor's run that is still open, once any that ended is settled. */
  const stillOpen = async (
    floor: FloorRecord,
  ): Promise<UpkeepRunRecord | undefined> => {
    const openRun = async () =>
      (await store.open()).find(({ floorId }) => floorId === floor.id);
    const run = await openRun();
    if (run?.status !== "working") {
      return run;
    }
    await settle(floor, run);
    return openRun();
  };

  const begin = async (
    floor: FloorRecord,
  ): Promise<UpkeepRunRecord | undefined> =>
    store.start({
      id: randomUUID(),
      floorId: floor.id,
      week: weekOf(now(), await options.timeZone()),
      startedAt: now(),
    });

  const nextRunAt = async ({
    enabled,
    day,
    time,
  }: DependencyUpkeepSettings): Promise<Date | null> =>
    enabled
      ? nextRecurringRun(
          { frequency: "weekly", days: [day], time },
          now(),
          await options.timeZone(),
        )
      : null;

  const look = async (): Promise<void> => {
    const work: Promise<void>[] = [];
    const on = (floorId: string, task: (floor: FloorRecord) => Promise<void>) =>
      work.push(
        alone(floorId, async () => {
          const floor = await options.floors.get(floorId);
          // An archived Floor's work stops (FR-9).
          if (floor?.archivedAt === null) {
            await task(floor);
          }
        }).catch((error: unknown) => {
          options.onError?.(error, floorId);
        }),
      );
    for (const { floorId, id } of await store.open()) {
      on(floorId, async (floor) => {
        const run = await store.get(floorId, id);
        if (run?.status === "choosing") {
          await carryOn(floor, run);
        } else if (run?.status === "working") {
          await settle(floor, run);
        }
      });
    }
    for (const due of await store.due(now())) {
      on(due.floorId, async (floor) => {
        const settings = await store.settings(floor.id);
        if (settings?.nextRunAt == null || settings.nextRunAt > now()) {
          return;
        }
        // Moved on first, so that a run that fails waits for next week.
        await store.setSettings({
          ...settings,
          nextRunAt: await nextRunAt(settings),
        });
        const open = await stillOpen(floor);
        if (open?.issue != null) {
          await events.publish({
            type: "dependency_upkeep.skipped",
            version: 1,
            floorId: floor.id,
            issue: open.issue,
          });
          return;
        }
        const run = open === undefined ? await begin(floor) : undefined;
        if (run !== undefined) {
          await carryOn(floor, run);
        }
      });
    }
    await Promise.all(work);
  };

  const rounds = createRounds({
    async run() {
      try {
        await look();
      } catch (error) {
        options.onError?.(error);
      }
    },
    intervalMs: () => Promise.resolve(lookEveryMs),
  });

  const notNow = (message: string) =>
    new DependencyUpkeepError(dependencyUpkeepErrorCodes.notNow, message);

  return {
    async overview(floorId) {
      await floorOf(floorId);
      const [settings, runs, timeZone] = await Promise.all([
        store.settings(floorId),
        store.runs(floorId, shownRuns),
        options.timeZone(),
      ]);
      const { enabled, day, time } = settings ?? defaultDependencyUpkeep;
      return {
        settings: { enabled, day, time },
        nextRunAt: settings?.nextRunAt?.toISOString() ?? null,
        timeZone,
        runs: runs.map((run) => ({
          id: run.id,
          week: run.week,
          status: run.status,
          issue: run.issue,
          url: run.url,
          pullRequest: run.pullRequest,
          // Without their notes, which only the issue shows.
          upgrades: upkeepRunSchema.shape.upgrades.parse(run.upgrades),
          leftOut: [...run.leftOut],
          majors: [...run.majors],
          reason: run.reason,
          startedAt: run.startedAt.toISOString(),
        })),
      };
    },
    async setSettings(floorId, settings) {
      const floor = await floorOf(floorId, true);
      const before = (await store.settings(floorId)) ?? defaultDependencyUpkeep;
      const changed = (["enabled", "day", "time"] as const).filter(
        (key) => !sameValue(before[key], settings[key]),
      );
      if (changed.length === 0) {
        return;
      }
      if (settings.enabled && !before.enabled) {
        const paths = await options.github
          .repository(floor.repository)
          .listFiles(floor.defaultBranch);
        if (manifestsAmong(paths).length === 0) {
          throw new DependencyUpkeepError(
            dependencyUpkeepErrorCodes.noManifest,
            `${floor.repository} has no package.json, and Dependency Upkeep reads only npm packages so far.`,
          );
        }
      }
      await store.setSettings({
        floorId,
        ...settings,
        nextRunAt: await nextRunAt(settings),
      });
      await events.publish(
        configChanged(
          { scope: "floor", floorId },
          settingChanges(before, settings, changed, {
            prefix: "dependencyUpkeep.",
          }),
        ),
      );
    },
    async runNow(floorId) {
      const floor = await floorOf(floorId, true);
      if ((await store.settings(floorId))?.enabled !== true) {
        throw notNow("Turn Dependency Upkeep on first.");
      }
      const run = await alone(floorId, async () => {
        const open = await stillOpen(floor);
        if (open !== undefined) {
          throw notNow(
            open.issue === null
              ? "It is running already."
              : `The last one, #${String(open.issue)}, is still open.`,
          );
        }
        return begin(floor);
      });
      if (run === undefined) {
        throw notNow("This week's pull request has been made already.");
      }
      // In the background: choosing takes a minute or two.
      void alone(floorId, () => carryOn(floor, run)).catch((error: unknown) => {
        options.onError?.(error, floorId);
      });
    },
    async fileMajor(floorId, runId, name) {
      const floor = await floorOf(floorId, true);
      await alone(floorId, async () => {
        const run = await store.get(floorId, runId);
        const major = run?.majors.find((each) => each.name === name);
        if (run === undefined || major === undefined) {
          throw new DependencyUpkeepError(
            dependencyUpkeepErrorCodes.notFound,
            "There is no such major version on this Floor.",
          );
        }
        if (major.issue !== null) {
          return;
        }
        const client = options.github.repository(floor.repository);
        const marker = majorMarker(run.id, name);
        await client.ensureLabel(dependencyUpkeepLabel);
        const issue =
          (
            await client.listIssues({
              labels: [dependencyUpkeepLabel.name],
              state: "all",
            })
          ).find(
            ({ byApp, body }) => byApp === true && body.includes(marker),
          ) ??
          // Without the intake label: it waits for the Owner (FR-552).
          (await client.createIssue({
            title: `Upgrade ${name} from ${major.from} to ${major.to}`,
            body: [
              `Filed by AI Office at the Owner's request: \`${name}\` has a new major version, ${major.to}. The repository uses ${major.from}.`,
              "",
              "Read its migration guide, make the upgrade and fix what it breaks. Upgrade nothing else. Label this issue `ai-office` to have it worked.",
              "",
              marker,
              "",
            ].join("\n"),
            labels: [dependencyUpkeepLabel.name],
          }));
        await store.update(run.id, {
          majors: run.majors.map((each) =>
            each.name === name
              ? { ...each, issue: issue.number, url: issue.htmlUrl }
              : each,
          ),
        });
      });
    },
    async delivered({ floorId, issue, pullRequest, text }) {
      const run = await store.ofIssue(floorId, issue);
      if (run === undefined) {
        return;
      }
      const floor = await floorOf(floorId);
      // Kept first: its merge is held by it, whatever fails below.
      await store.update(run.id, { pullRequest });
      const client = options.github.repository(floor.repository);
      const pull = await client.getPullRequest(pullRequest);
      const ranges = new Map(
        (
          await readManifests(
            client,
            [...new Set(run.upgrades.flatMap(({ manifests }) => manifests))],
            pull.head.sha,
          )
        ).map(({ path, text: manifest }) => [path, rangesIn(manifest)]),
      );
      const upgrades = withReport(
        run.upgrades,
        parseUpkeepReport(text),
        ({ name, to, manifests }) =>
          manifests.every((path) => {
            const range = ranges.get(path)?.get(name);
            const at = range === undefined ? undefined : rangeStart(range);
            const wanted = parseVersion(to);
            return (
              at !== undefined &&
              wanted !== undefined &&
              compareVersions(at, wanted) === 0
            );
          }),
        redactor,
      );
      await store.update(run.id, { upgrades });
      await client.updatePullRequest(pullRequest, {
        body: withSection(
          pull.body,
          upkeepSection({ ...run, pullRequest, upgrades }),
        ),
      });
    },
    ownerOnly: upkeepOwnerOnly(store),
    look,
    start() {
      rounds.start({ now: true });
    },
    async stop() {
      stopping.abort();
      await rounds.stop();
      await Promise.allSettled(queues.values());
    },
  };
}
