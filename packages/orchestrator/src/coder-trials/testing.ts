import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createEventBus,
  memoryEventStore,
  type EventBus,
  type OfficeEvent,
} from "@ai-office/events";
import type { PullRequest } from "@ai-office/github";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  defaultCoderTrialTokens,
  defaultIntakeSettings,
  type CoderTrial,
  type IssueSize,
  type Setup,
} from "@ai-office/shared";

import { createAgents } from "../agents/agents.ts";
import { createFloors } from "../floors/floors.ts";
import {
  createFakeSandbox,
  result,
  type FakeAgentContext,
  type FakeSandbox,
} from "../sandbox/fake-sandbox.ts";
import { gitIn } from "../sandbox/git-backed-github.ts";
import { memoryStores, type OfficeStores } from "../stores.ts";
import {
  createCoderTrials,
  type CoderTrialsOptions,
  type CoderTrialsService,
} from "./coder-trials.ts";
import type { TrialGitHub } from "./qualify.ts";
import { createTestRunner } from "./run-tests.ts";
import { createSealedAttempts, type AttemptSeal } from "./sealed-attempt.ts";

// For tests: a Floor whose repository is a real one on disk, with finished
// issues whose merged pull requests each added a file and a test of it, and
// Coder Trials over it with fake sandboxes and Models.

export const trialRepository = "adrianeyre/web-shop";
export const trialOwner = defaultIntakeSettings.ownerLogin;
export const liveModel = "claude-opus-5-6";
export const cheapModel = "claude-haiku-5-5";
/** In every original change, and nowhere else. */
export const originalMark = "written-by-the-original";

/** What the finished issue `n` asked for. */
export const partFile = (n: number) => `src/part-${String(n)}.txt`;

export interface FinishedOptions {
  /** Its files, in place of a part and its test. */
  readonly files?: Readonly<Record<string, string | null>>;
  readonly size?: IssueSize | null;
  /** Its description's closing words. */
  readonly closes?: string;
}

/** What a coder does in an attempt. */
export type Coder = (
  context: FakeAgentContext & {
    readonly issue: number;
    /** Which Set-up's Model works it. */
    readonly model: string | undefined;
    readonly seal: AttemptSeal;
    /** Writes the part the issue asked for, and commits it. */
    readonly solve: () => Promise<void>;
    readonly commit: (files: Readonly<Record<string, string>>) => Promise<void>;
  },
) => Promise<void>;

export interface TrialSetUp {
  readonly directory: string;
  readonly remote: string;
  readonly stores: OfficeStores;
  readonly events: EventBus;
  readonly published: OfficeEvent[];
  readonly errors: unknown[];
  readonly sandbox: FakeSandbox;
  readonly trials: CoderTrialsService;
  readonly agentId: string;
  readonly prompts: string[];
  /** What GitHub was asked. */
  readonly asked: string[];
  readonly capPaused: { now: boolean };
  readonly live: { waiting: boolean };
  coder: Coder;
  /** A finished issue, merged on the remote; its number. */
  finish(options?: FinishedOptions): Promise<number>;
  /** Another service over the same stores, as after a restart. */
  again(options?: Partial<CoderTrialsOptions>): CoderTrialsService;
  check(): Promise<void>;
  begin(
    issues: readonly number[],
    options?: { readonly tokenLimit?: number; readonly setups?: Setup[] },
  ): Promise<CoderTrial>;
  /** Starts a trial and waits for it to end. */
  trial(
    issues: readonly number[],
    options?: { readonly tokenLimit?: number; readonly setups?: Setup[] },
  ): Promise<CoderTrial>;
  editIssue(issue: number, body: string, at: string): void;
  close(): Promise<void>;
}

export const cheapSetup: Setup = {
  aiProvider: "Claude",
  model: cheapModel,
  instructions: "",
  skills: null,
};

/** Runs every test in `tests`, as a Floor's test command would. */
export const testScript =
  'for t in tests/*.test.sh; do sh "$t" || { echo "FAILED $t"; exit 1; }; done; echo "all passed"';

const at = (minute: number) =>
  new Date(Date.parse("2026-11-01T09:00:00Z") + minute * 60_000);

export async function setUpTrials(
  options: {
    readonly stores?: OfficeStores;
    readonly events?: EventBus;
    readonly finished?: number;
    readonly sizes?: readonly (IssueSize | null)[];
    readonly more?: Partial<CoderTrialsOptions>;
  } = {},
): Promise<TrialSetUp> {
  const directory = await mkdtemp(join(tmpdir(), "ai-office-trials-test-"));
  const remote = join(directory, "remote");
  await mkdir(remote);
  const git = (...args: string[]) => gitIn(remote, ...args);
  await git("init", "--quiet", "--initial-branch=main");

  let minute = 0;
  const commit = async (
    files: Readonly<Record<string, string | null>>,
    message: string,
  ) => {
    for (const [path, text] of Object.entries(files)) {
      if (text === null) {
        await rm(join(remote, path));
        continue;
      }
      await mkdir(join(remote, path, ".."), { recursive: true });
      await writeFile(join(remote, path), text);
    }
    minute += 10;
    const date = at(minute).toISOString();
    await git("add", "--all");
    await git(
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "--quiet",
      "--allow-empty",
      `--date=${date}`,
      "-m",
      message,
    );
    return git("rev-parse", "HEAD");
  };
  await commit(
    {
      "README.md": "Shop\n",
      "tests/base.test.sh": "grep -q Shop README.md\n",
      ".agents/MEMORY.md": "- The shop is called Shop.\n",
    },
    "chore: begin",
  );

  const issues = new Map<
    number,
    { title: string; versions: { body: string; at: string }[] }
  >();
  const pulls: PullRequest[] = [];
  const sizes = new Map<number, IssueSize | null>();
  const asked: string[] = [];
  const floorGitHub = createFakeGitHub();
  floorGitHub.installRepository(trialRepository);
  const repository = await floorGitHub.repository(trialRepository).get();
  const github: TrialGitHub = {
    get: () => Promise.resolve(repository),
    readOnlyToken: () => {
      asked.push("readOnlyToken");
      return Promise.resolve({ token: "ghs_fake" } as Awaited<
        ReturnType<TrialGitHub["readOnlyToken"]>
      >);
    },
    revokeToken: () => {
      asked.push("revokeToken");
      return Promise.resolve();
    },
    listPullRequests: () => Promise.resolve([...pulls].reverse()),
    getIssue: (number) =>
      Promise.resolve({
        number,
        title: issues.get(number)?.title ?? "",
        htmlUrl: `https://github.com/${trialRepository}/issues/${String(number)}`,
      } as Awaited<ReturnType<TrialGitHub["getIssue"]>>),
    issueVersions: (number) => {
      const issue = issues.get(number);
      return Promise.resolve(
        (issue?.versions ?? []).map(({ body, at: written }) => ({
          title: issue?.title ?? "",
          body,
          author: trialOwner,
          byApp: false,
          at: written,
        })),
      );
    },
    labelEvents: () => Promise.resolve([]),
  };

  const stores = options.stores ?? memoryStores();
  const events =
    options.events ?? createEventBus({ store: memoryEventStore() });
  const floors = createFloors({
    store: stores.floors,
    github: floorGitHub,
    events,
  });
  await floors.add(trialRepository);
  await floors.updateSettings("web-shop", { testCommand: testScript });
  const agents = createAgents({
    store: stores.agents,
    floors: stores.floors,
    events,
    roles: stores.roles,
    catalogue: () => Promise.resolve([liveModel, cheapModel]),
  });
  const agent = (await stores.agents.list("web-shop")).find(
    ({ role }) => role === "coder",
  );
  if (agent === undefined) {
    throw new Error("The Floor has a coder.");
  }
  const agentId = agent.id;
  await agents.update("web-shop", agentId, {
    aiProvider: "Claude",
    modelOverride: liveModel,
    extraInstructions: "Keep it short.",
  });

  const published: OfficeEvent[] = [];
  events.subscribe(({ event }) => {
    published.push(event);
  });
  const errors: unknown[] = [];
  const prompts: string[] = [];
  const capPaused = { now: false };
  const live = { waiting: false };
  /** The attempt whose sandbox runs now: trials run one at a time. */
  let current: AttemptSeal | undefined;
  const sandbox = await createFakeSandbox();
  const setUp: { coder: Coder } = {
    coder: async ({ solve }) => solve(),
  };
  sandbox.agent = async (context) => {
    prompts.push(context.prompt);
    const issue = Number(
      /<issue number="(\d+)">/.exec(context.prompt)?.[1] ?? 0,
    );
    if (current === undefined) {
      throw new Error("An attempt's sandbox has a sealed key.");
    }
    const make = async (files: Readonly<Record<string, string>>) => {
      for (const [path, text] of Object.entries(files)) {
        await context.sh(
          `mkdir -p "$(dirname '${path}')" && printf '%s' '${text}' > '${path}'`,
        );
      }
      const made = await context.sh(
        "git add --all && git commit --quiet -m 'feat: a part'",
      );
      if (made.exitCode !== 0) {
        throw new Error(`The commit failed: ${made.stdout}${made.stderr}`);
      }
    };
    await setUp.coder({
      ...context,
      issue,
      model: [cheapModel, liveModel].find((model) =>
        context.command.includes(model),
      ),
      seal: current,
      commit: make,
      solve: () => make({ [partFile(issue)]: `part ${String(issue)}\n` }),
    });
    context.print(result({ input: 100, output: 10 }));
  };

  let clock = Date.parse("2026-12-01T09:00:00Z");
  const service = (more: Partial<CoderTrialsOptions> = {}) =>
    createCoderTrials({
      store: stores.coderTrials,
      floors: stores.floors,
      agents: stores.agents,
      update: (floorId, id, changes) => agents.update(floorId, id, changes),
      updateFloor: (floorId, update) => floors.updateSettings(floorId, update),
      roles: stores.roles,
      github: { repository: () => github },
      cloneUrl: () => remote,
      sandboxes: {
        attempts: createSealedAttempts({
          sandbox: (environment) => sandbox.provider(environment),
          workDir: join(directory, "runs"),
          gatewayUrl: "http://127.0.0.1:1",
          keys: {
            issue: ({ seal }) => {
              current = seal;
              return {
                key: `aio_gk_${"k".repeat(43)}`,
                close: () => {
                  current = undefined;
                },
              };
            },
          },
          keyIdOf: () => Promise.resolve("key-1"),
          gitIdentity: () =>
            Promise.resolve({ name: "Ada", email: "ada@example.com" }),
          redact: (text) => text,
        }),
        tests: createTestRunner({ sandbox: () => sandbox.provider({}) }),
        directory: join(directory, "kept"),
      },
      events,
      choices: () =>
        Promise.resolve([
          { aiProvider: "Claude", model: liveModel },
          { aiProvider: "Claude", model: cheapModel },
        ]),
      sizeOf: (_floorId, issue) => Promise.resolve(sizes.get(issue) ?? null),
      capPaused: () => capPaused.now,
      liveWaiting: () => Promise.resolve(live.waiting),
      waitMs: 5,
      ownerLogin: () => Promise.resolve(trialOwner),
      now: () => new Date((clock += 1000)),
      onError: (error) => errors.push(error),
      ...options.more,
      ...more,
    });
  const trials = service();

  const finish = async (more: FinishedOptions = {}): Promise<number> => {
    const issue = 1 + issues.size * 2;
    const pull = issue + 1;
    issues.set(issue, {
      title: `Add part ${String(issue)}`,
      versions: [
        {
          body: `The shop needs part ${String(issue)}.`,
          at: at(minute + 1).toISOString(),
        },
      ],
    });
    sizes.set(issue, more.size === undefined ? "small" : more.size);
    const branch = `work-${String(issue)}`;
    await git("checkout", "--quiet", "-b", branch);
    const head = await commit(
      more.files ?? {
        [partFile(issue)]: `part ${String(issue)}\n${originalMark}\n`,
        [`tests/part-${String(issue)}.test.sh`]: `grep -q "part ${String(issue)}" ${partFile(issue)}\n`,
      },
      `feat: part ${String(issue)}`,
    );
    await git("checkout", "--quiet", "main");
    await git("merge", "--quiet", "--squash", branch);
    const mergeSha = await commit({}, `feat: part ${String(issue)} merged`);
    pulls.push({
      number: pull,
      title: `Part ${String(issue)}`,
      body: more.closes ?? `Closes #${String(issue)}`,
      state: "closed",
      merged: true,
      mergeSha,
      draft: false,
      author: "ai-office[bot]",
      head: { name: branch, sha: head },
      base: "main",
      htmlUrl: "",
    });
    return issue;
  };
  for (let n = 0; n < (options.finished ?? 0); n += 1) {
    const size = options.sizes?.[n % options.sizes.length];
    await finish(size === undefined ? {} : { size });
  }

  const begin: TrialSetUp["begin"] = (chosen, more = {}) =>
    trials.begin("web-shop", {
      agentId,
      setups: more.setups ?? [cheapSetup],
      issues: [...chosen],
      tokenLimit: more.tokenLimit ?? defaultCoderTrialTokens,
    });
  const own: TrialSetUp = {
    directory,
    remote,
    stores,
    events,
    published,
    errors,
    sandbox,
    trials,
    agentId,
    prompts,
    asked,
    capPaused,
    live,
    get coder() {
      return setUp.coder;
    },
    set coder(coder) {
      setUp.coder = coder;
    },
    finish,
    again: service,
    async check() {
      await trials.check("web-shop");
      await trials.settled();
    },
    begin,
    async trial(chosen, more) {
      const { id } = await begin(chosen, more);
      await trials.settled();
      const ended = (await trials.list("web-shop")).trials.find(
        (trial) => trial.id === id,
      );
      if (ended === undefined) {
        throw new Error("The trial is kept.");
      }
      return ended;
    },
    editIssue(issue, body, written) {
      issues.get(issue)?.versions.push({ body, at: written });
    },
    async close() {
      await trials.stop();
      await rm(directory, { recursive: true, force: true, maxRetries: 5 });
    },
  };
  return own;
}
