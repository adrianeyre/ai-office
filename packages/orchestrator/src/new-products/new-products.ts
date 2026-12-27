import type { EventBus } from "@ai-office/events";
import {
  GitHubNotConfiguredError,
  isGitHubError,
  type GitHubApp,
  type Repository,
} from "@ai-office/github";
import {
  createRedactor,
  floorErrorCodes,
  managerRole,
  newProductErrorCodes,
  newRepositoryUrl,
  specSkillName,
  type GitIdentity,
  type NewProduct,
  type NewProductChecks,
  type NewProductErrorCode,
  type NewProductRequest,
  type NewProductStep,
  type Redactor,
} from "@ai-office/shared";

import { modelOf } from "../agents/agents.ts";
import type { AgentStore } from "../agents/store.ts";
import type { DefaultModels } from "../ai-providers/ai-providers.ts";
import { FloorError } from "../floors/errors.ts";
import type { Floors } from "../floors/floors.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { commitFiles } from "../git/commit-file.ts";
import type { GrillingSessionRecord } from "../grilling/session.ts";
import type { GrillingStore } from "../grilling/store.ts";
import type { ManagerChat } from "../manager/chat.ts";
import { ciOf } from "../merge/gate.ts";
import { createRounds } from "../rounds.ts";
import { scaffoldCommands, scaffoldFiles } from "./scaffolds.ts";
import type { NewProductRecord, NewProductStore } from "./store.ts";

// New Products (their PRD, FR-515 to FR-526; ADR 0035): from a described
// idea to a Floor that can take its first issue, one step at a time:
//
// - `repository`: the Owner creates it, empty, through a prepared link. Once
//   it can be seen, AI Office makes its first commit, a README, so that it
//   has a default branch, and adds its Floor;
// - `spec`: a `/spec` Grilling Session on that Floor, started with the idea,
//   until the Owner confirms its tasks;
// - `scaffold`: the kind's fixed files on a branch, as one pull request;
// - `merge`: the Owner merges it, on GitHub; and
// - `ready`, once it is merged with its checks passed.
//
// Each step is kept as it is reached, and looks for what it made before
// making it, so a step repeated, or carried on after a restart, does nothing
// twice. What stands in the way is said, never guessed at, and nothing here
// needs a permission to create or delete a repository.

/** The branch the Scaffold is proposed on. */
export const scaffoldBranch = "ai-office/scaffold";

/** How often unfinished ones are looked at when nobody has them open. */
const roundMs = 60_000;

/** Why a New Product operation was refused. */
export class NewProductError extends Error {
  readonly code: NewProductErrorCode;

  constructor(code: NewProductErrorCode, message: string) {
    super(message);
    this.name = "NewProductError";
    this.code = code;
  }
}

export interface NewProductsOptions {
  readonly store: NewProductStore;
  readonly floors: Pick<Floors, "add" | "archive" | "updateSettings">;
  readonly floorStore: Pick<FloorStore, "get" | "list">;
  readonly agents: Pick<AgentStore, "list">;
  readonly chat: Pick<ManagerChat, "send">;
  readonly grilling: Pick<GrillingStore, "active" | "get" | "list">;
  readonly events: EventBus;
  readonly github?: GitHubApp;
  readonly gitIdentity: (floorId: string) => Promise<GitIdentity>;
  readonly defaultModels?: () => Promise<DefaultModels>;
  /** Where the Scaffold's commit is made. */
  readonly scratchDir: string;
  /** Where a repository is pushed to; its own address by default. */
  readonly pushUrl?: (repository: Repository) => string;
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  readonly onError?: (error: unknown) => void;
}

export interface NewProducts {
  /** Starts one on `floorId`; the same id starts one only (FR-524). */
  start(floorId: string, request: NewProductRequest): Promise<NewProduct>;
  /**
   * Looks again at where one is, and does what can be done now. `retry`,
   * when the Owner asks, tries again what was refused.
   */
  check(
    id: string,
    options?: { readonly retry?: boolean },
  ): Promise<NewProduct>;
  /** Removes an unfinished one; what is on GitHub stays (FR-525). */
  remove(
    id: string,
  ): Promise<{ readonly repositorySettingsUrl: string | null }>;
  /** Those not finished, newest first. */
  unfinished(): Promise<NewProduct[]>;
  /**
   * Why a Floor's Spec's issues are not started yet: its Scaffold is not
   * merged (FR-523). Undefined when nothing holds them.
   */
  holdsIssues(floorId: string): Promise<string | undefined>;
  /** Looks at each unfinished one every minute, until stopped. */
  watch(): void;
  stop(): Promise<void>;
}

/** What stands in the way of a step, and where it is put right. */
interface Problem {
  readonly text: string;
  readonly fix: NewProduct["fix"];
  /** Only tried again when the Owner asks. */
  readonly waits: boolean;
}

/** Thrown inside a step that cannot go on now. */
class StepStopped extends Error {
  readonly problem: Problem;

  constructor(problem: Problem) {
    super(problem.text);
    this.problem = problem;
  }
}

const reasonOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error))
    .replaceAll(/\s+/g, " ")
    .trim();

/** The first commit's README: the name, and the idea as plain text. */
export const productReadme = (product: {
  readonly name: string;
  readonly idea: string;
}): string =>
  `# ${product.name}\n\n${product.idea
    .split("\n")
    .map((line) => `> ${line}`.trimEnd())
    .join("\n")}\n`;

export function createNewProducts(options: NewProductsOptions): NewProducts {
  const { store, floorStore, grilling, events } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  /** What stands in each one's way, and its checks, as last looked at. */
  const problems = new Map<string, Problem>();
  const checks = new Map<string, NewProductChecks>();
  /** One look at a time for each: a second waits for the first's answer. */
  const looking = new Map<string, Promise<NewProductRecord>>();
  let accessPages:
    | { readonly at: number; readonly pages: Promise<Map<string, string>> }
    | undefined;

  const github = (): GitHubApp => {
    if (options.github === undefined) {
      throw new GitHubNotConfiguredError();
    }
    return options.github;
  };

  /** Each account's installation page (FR-517), read again after a minute. */
  const accessPagesNow = (): Promise<Map<string, string>> => {
    const at = now().getTime();
    if (accessPages === undefined || at - accessPages.at > roundMs) {
      const pages = (options.github?.installations() ?? Promise.resolve([]))
        .then(
          (installations) =>
            new Map(
              installations.flatMap(({ account, htmlUrl }) =>
                htmlUrl === undefined
                  ? []
                  : [[account.toLowerCase(), htmlUrl] as const],
              ),
            ),
        )
        .catch((error: unknown) => {
          options.onError?.(error);
          return new Map<string, string>();
        });
      accessPages = { at, pages };
    }
    return accessPages.pages;
  };
  const accessUrlOf = async (repository: string): Promise<string | null> => {
    const [owner = ""] = repository.split("/");
    return (await accessPagesNow()).get(owner.toLowerCase()) ?? null;
  };

  const view = async (record: NewProductRecord): Promise<NewProduct> => {
    const [owner = ""] = record.repository.split("/");
    const problem = problems.get(record.id);
    return {
      id: record.id,
      startedOn: record.startedOn,
      name: record.name,
      idea: record.idea,
      kind: record.kind,
      repository: record.repository,
      step: record.step,
      createUrl: newRepositoryUrl({
        owner,
        name: record.name,
        idea: record.idea,
      }),
      accessUrl:
        record.step === "repository"
          ? await accessUrlOf(record.repository)
          : null,
      floorId: record.floorId,
      sessionId: record.sessionId,
      pullRequest:
        record.pullRequest === null
          ? null
          : {
              number: record.pullRequest,
              url: `https://github.com/${record.repository}/pull/${String(record.pullRequest)}`,
              checks: checks.get(record.id) ?? "none",
            },
      problem: problem?.text ?? null,
      fix: problem?.fix ?? null,
      createdAt: record.createdAt.toISOString(),
    };
  };

  const reach = async (
    record: NewProductRecord,
    step: NewProductStep,
    more: Partial<NewProductRecord> = {},
  ): Promise<NewProductRecord> => {
    const reached = { ...record, ...more, step };
    await store.save(reached);
    await events.publish({
      type: "new_product.step_reached",
      version: 1,
      floorId: record.startedOn,
      productId: record.id,
      name: record.name,
      step,
    });
    return reached;
  };

  /** Its Floor, still in use. */
  const floorOf = async (record: NewProductRecord): Promise<FloorRecord> => {
    const floor =
      record.floorId === null
        ? undefined
        : await floorStore.get(record.floorId);
    if (floor === undefined || floor.archivedAt !== null) {
      throw new StepStopped({
        text: `The Floor of ${record.name} was archived, so it cannot be carried on. Remove it here, then start again.`,
        fix: null,
        waits: false,
      });
    }
    return floor;
  };

  /** `repository`: found, empty, committed to and added as a Floor. */
  const repositoryStep = async (
    record: NewProductRecord,
  ): Promise<NewProductRecord | undefined> => {
    const client = github().repository(record.repository);
    let repository: Repository;
    try {
      repository = await client.get();
    } catch (error) {
      // Not made yet, or not shown to the App: it is looked for again.
      if (isGitHubError(error, 404)) {
        return undefined;
      }
      throw error;
    }
    const readme = productReadme(record);
    if (await client.isEmpty()) {
      await client.createFirstFile({
        path: "README.md",
        content: readme,
        message: `docs: start ${record.name}`,
      });
    } else {
      // Its own first commit, after a restart, is no reason to stop.
      const [commits, text] = await Promise.all([
        client.listCommits(repository.defaultBranch, 2),
        client.getFileContent("README.md", repository.defaultBranch),
      ]);
      if (commits.length !== 1 || text !== readme) {
        throw new StepStopped({
          text: `${record.repository} already has code in it, so AI Office changed nothing. Remove this product, then add the repository as an ordinary Floor. Or remove it and start again with another name.`,
          fix: { label: "Add it as a Floor", href: "/floor-settings" },
          waits: false,
        });
      }
    }
    const existing = (await floorStore.list({ includeArchived: true })).find(
      ({ githubRepositoryId }) => githubRepositoryId === repository.id,
    );
    if (existing !== undefined && existing.archivedAt !== null) {
      throw new StepStopped({
        text: `${record.repository} is the repository of an archived Floor. Remove this product and start again with another name.`,
        fix: null,
        waits: false,
      });
    }
    const floor = existing ?? (await options.floors.add(record.repository));
    return reach(record, "spec", { floorId: floor.id });
  };

  const settled = (session: GrillingSessionRecord): boolean =>
    session.status === "ended" && session.spec?.approved.tasks != null;

  /** `spec`: started once, and settled only by the Owner. */
  const specStep = async (
    record: NewProductRecord,
    retry: boolean,
  ): Promise<NewProductRecord | undefined> => {
    const floor = await floorOf(record);
    const specs = (await grilling.list(floor.id)).filter(
      ({ spec }) => spec !== null,
    );
    const agreed = specs.find(settled);
    if (agreed !== undefined) {
      return reach(record, "scaffold", { sessionId: agreed.id });
    }
    const running = specs.find(({ status }) => status !== "ended");
    if (running !== undefined) {
      if (running.id !== record.sessionId) {
        const known = { ...record, sessionId: running.id };
        await store.save(known);
        return known;
      }
      return undefined;
    }
    if (record.sessionId !== null && !retry) {
      throw new StepStopped({
        text: "The first Spec ended before you confirmed its tasks.",
        fix: null,
        waits: true,
      });
    }
    const manager = (await options.agents.list(floor.id)).find(
      ({ role }) => role === managerRole,
    );
    const defaults = await options.defaultModels?.();
    if (manager === undefined || modelOf(manager, defaults) === undefined) {
      throw new StepStopped({
        text: "The new Floor's Manager has no Model to think with, so the first Spec cannot start.",
        fix: { label: "Choose a Model", href: "/ai-settings" },
        waits: false,
      });
    }
    const sent = await options.chat.send(
      floor.id,
      `/${specSkillName} ${record.idea}`,
    );
    const session = await grilling.active(floor.id);
    if (session?.spec == null) {
      throw new StepStopped({
        text: `The first Spec could not start: ${sent.reply?.text ?? "the Manager did not begin it."}`,
        fix: null,
        waits: true,
      });
    }
    const started = { ...record, sessionId: session.id };
    await store.save(started);
    return started;
  };

  /** `scaffold`: its files on a branch, and one pull request. */
  const scaffoldStep = async (
    record: NewProductRecord,
  ): Promise<NewProductRecord | undefined> => {
    const floor = await floorOf(record);
    const client = github().repository(floor.repository);
    const [open] = await client.listPullRequests({ head: scaffoldBranch });
    if (open !== undefined) {
      return reach(record, "merge", { pullRequest: open.number });
    }
    const manager = (await options.agents.list(floor.id)).find(
      ({ role }) => role === managerRole,
    );
    const [repository, writable, files, identity] = await Promise.all([
      client.get(),
      client.installationToken(),
      scaffoldFiles({
        name: record.name,
        kind: record.kind,
        defaultBranch: floor.defaultBranch,
      }),
      options.gitIdentity(floor.id),
    ]);
    try {
      await commitFiles({
        url: options.pushUrl?.(repository) ?? `${repository.htmlUrl}.git`,
        token: writable.token,
        from: floor.defaultBranch,
        to: scaffoldBranch,
        files,
        message: `feat: set up ${record.name}, with tests and CI`,
        identity,
        agent: {
          name: manager?.name ?? "The Manager",
          role: managerRole,
          aiProvider: "AI Office's",
          model: "own Scaffold, no Model",
        },
        scratchDir: options.scratchDir,
      });
    } catch (error) {
      if (
        /workflows?['`"]?(?: permission| scope)|without [`'"]?workflow/i.test(
          reasonOf(error),
        )
      ) {
        throw new StepStopped({
          text: "GitHub refused the file that runs the checks: the GitHub App may not change workflows. Give it the Workflows permission (read and write), accept it for this account, then try again.",
          fix: {
            label: "Open the App on GitHub",
            href:
              (await accessUrlOf(record.repository)) ??
              "https://github.com/settings/installations",
          },
          waits: true,
        });
      }
      throw error;
    }
    const pullRequest = await client.createPullRequest({
      title: `feat: set up ${record.name}, with tests and CI`,
      body: [
        `The Scaffold of ${record.name}: the fixed files AI Office starts this kind of product with. No Model wrote any of them.`,
        "",
        "It holds a first page, endpoint or function with a test, a linter, and a GitHub Actions workflow that runs both on every pull request.",
        "",
        "Merging it is yours: AI Office never merges it. Once it is merged with its checks passed, the Floor is ready for its first issue.",
      ].join("\n"),
      head: scaffoldBranch,
      base: floor.defaultBranch,
    });
    return reach(record, "merge", { pullRequest: pullRequest.number });
  };

  /** `merge`: the Owner's, on GitHub, with its checks passed (FR-522). */
  const mergeStep = async (
    record: NewProductRecord,
    retry: boolean,
  ): Promise<NewProductRecord | undefined> => {
    const floor = await floorOf(record);
    const client = github().repository(floor.repository);
    const number = record.pullRequest ?? 0;
    const pullRequest = await client.getPullRequest(number);
    const stateOf = async (ref: string): Promise<NewProductChecks> => {
      const { state } = ciOf(await client.listCheckRuns(ref), []);
      return state === "pending" ? "running" : state;
    };
    const own = await stateOf(pullRequest.head.sha);
    checks.set(record.id, own);
    if (pullRequest.merged) {
      // Checks put right after the merge count on the default branch.
      const trunk =
        own === "passed"
          ? undefined
          : await client.getBranch(floor.defaultBranch);
      const after = trunk === undefined ? own : await stateOf(trunk.sha);
      checks.set(record.id, after);
      if (after !== "passed") {
        throw new StepStopped({
          text:
            after === "failed"
              ? "The setup is merged, but its checks failed. Put them right on GitHub: the product is ready once they pass."
              : after === "running"
                ? "The setup is merged. Its checks are still running."
                : "The setup is merged, but no check has run. See that GitHub Actions is turned on for the repository: the product is ready once its checks pass.",
          fix: {
            label: "See the checks on GitHub",
            href: `https://github.com/${floor.repository}/actions`,
          },
          waits: false,
        });
      }
      await options.floors.updateSettings(floor.id, { ...scaffoldCommands });
      return reach(record, "ready", { readyAt: now() });
    }
    if (pullRequest.state === "closed") {
      if (retry) {
        checks.delete(record.id);
        return reach(record, "scaffold", { pullRequest: null });
      }
      throw new StepStopped({
        text: `Pull request #${String(number)} was closed without being merged.`,
        fix: null,
        waits: true,
      });
    }
    return undefined;
  };

  /** Does every step that can be done now. */
  const advance = async (
    id: string,
    retry: boolean,
  ): Promise<NewProductRecord> => {
    let record = await store.get(id);
    if (record === undefined || record.removedAt !== null) {
      throw new NewProductError(
        newProductErrorCodes.notFound,
        "That new product is gone.",
      );
    }
    // What the Owner has to put right is not tried again until they ask.
    if (problems.get(id)?.waits === true && !retry) {
      return record;
    }
    let again = retry;
    try {
      while (record.step !== "ready") {
        const next: NewProductRecord | undefined =
          record.step === "repository"
            ? await repositoryStep(record)
            : record.step === "spec"
              ? await specStep(record, again)
              : record.step === "scaffold"
                ? await scaffoldStep(record)
                : await mergeStep(record, again);
        problems.delete(id);
        again = false;
        if (next === undefined) {
          break;
        }
        record = next;
      }
    } catch (error) {
      if (error instanceof StepStopped) {
        problems.set(id, error.problem);
      } else {
        options.onError?.(error);
        problems.set(id, {
          text: `This step could not be done: ${redactor.redactText(reasonOf(error))} AI Office tries again.`,
          fix: null,
          waits: false,
        });
      }
    }
    return record;
  };

  const look = async (
    id: string,
    retry: boolean,
  ): Promise<NewProductRecord> => {
    const running = looking.get(id);
    if (running !== undefined) {
      const record = await running;
      return retry ? look(id, true) : record;
    }
    const mine = advance(id, retry).finally(() => {
      looking.delete(id);
    });
    looking.set(id, mine);
    return mine;
  };

  const rounds = createRounds({
    run: async () => {
      for (const { id } of await store.unfinished()) {
        await look(id, false).catch((error: unknown) => {
          options.onError?.(error);
        });
      }
    },
    intervalMs: () => Promise.resolve(roundMs),
  });
  let unsubscribe: (() => void) | undefined;

  return {
    async start(floorId, request) {
      const floor = await floorStore.get(floorId);
      if (floor === undefined) {
        throw new FloorError(
          floorErrorCodes.floorNotFound,
          `There is no Floor "${floorId}".`,
        );
      }
      const [owner = ""] = floor.repository.split("/");
      const repository = `${owner}/${request.name}`;
      const known = await store.get(request.id);
      if (known === undefined) {
        const floors = await floorStore.list({ includeArchived: true });
        const taken = floors.find(
          (each) => each.repository.toLowerCase() === repository.toLowerCase(),
        );
        if (taken !== undefined) {
          throw new NewProductError(
            newProductErrorCodes.nameTaken,
            `${taken.repository} is already the repository of ${taken.name}${taken.archivedAt === null ? "" : ", an archived Floor"}. Choose another name.`,
          );
        }
      }
      const created = await store.create({
        id: request.id,
        startedOn: floorId,
        name: request.name,
        idea: redactor.redactText(request.idea),
        kind: request.kind,
        repository,
        step: "repository",
        floorId: null,
        sessionId: null,
        pullRequest: null,
        createdAt: now(),
        readyAt: null,
        removedAt: null,
      });
      if (created === "taken") {
        throw new NewProductError(
          newProductErrorCodes.nameTaken,
          `You have a new product called ${request.name} already. Carry on with that one, or choose another name.`,
        );
      }
      if (created === "created") {
        await events.publish({
          type: "new_product.started",
          version: 1,
          floorId,
          productId: request.id,
          name: request.name,
          kind: request.kind,
        });
      }
      return view(await look(request.id, false));
    },
    async check(id, { retry = false } = {}) {
      return view(await look(id, retry));
    },
    async remove(id) {
      // Never while a step is being done: it would make what this removes.
      await looking.get(id)?.catch(() => undefined);
      const record = await store.get(id);
      if (record === undefined || record.removedAt !== null) {
        throw new NewProductError(
          newProductErrorCodes.notFound,
          "That new product is gone.",
        );
      }
      if (record.step === "ready") {
        throw new NewProductError(
          newProductErrorCodes.notFound,
          `${record.name} is finished: archive its Floor in Floor Settings instead.`,
        );
      }
      if (record.pullRequest !== null) {
        const client = github().repository(record.repository);
        const { state } = await client.getPullRequest(record.pullRequest);
        if (state === "open") {
          await client.closePullRequest(record.pullRequest);
        }
      }
      if (record.floorId !== null) {
        const floor = await floorStore.get(record.floorId);
        if (floor !== undefined && floor.archivedAt === null) {
          await options.floors.archive(floor.id);
        }
      }
      await store.save({ ...record, removedAt: now() });
      problems.delete(id);
      checks.delete(id);
      await events.publish({
        type: "new_product.removed",
        version: 1,
        floorId: record.startedOn,
        productId: id,
        name: record.name,
      });
      return {
        repositorySettingsUrl:
          record.floorId === null
            ? null
            : `https://github.com/${record.repository}/settings`,
      };
    },
    async unfinished() {
      return Promise.all((await store.unfinished()).map(view));
    },
    async holdsIssues(floorId) {
      const product = await store.ofFloor(floorId);
      return product === undefined || product.step === "ready"
        ? undefined
        : `The setup of ${product.name} is not merged yet, so nothing can be built on it. Merge its pull request with its checks passed, then start these.`;
    },
    watch() {
      unsubscribe = events.subscribe(
        ({ event }) => {
          if (
            event.type === "grilling.session_changed" &&
            event.status === "ended"
          ) {
            void rounds.trigger();
          }
        },
        { types: ["grilling.session_changed"] },
      );
      rounds.start({ now: true });
    },
    async stop() {
      unsubscribe?.();
      await rounds.stop();
    },
  };
}
