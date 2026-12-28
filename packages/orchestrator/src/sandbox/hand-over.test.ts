import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  createEventBus,
  memoryEventStore,
  type EventBus,
  type OfficeEvent,
} from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { afterEach, describe, expect, it } from "vitest";

import type { AgentRecord } from "../agents/store.ts";
import { createHandOvers, type HandOverError } from "../work/hand-over.ts";
import { createFloors } from "../floors/floors.ts";
import { memoryStores } from "../stores.ts";
import {
  createFakeSandbox,
  result,
  say,
  type FakeAgent,
} from "./fake-sandbox.ts";
import {
  createSandboxRunner,
  handOverCommitMessage,
  type SandboxRunner,
  type SandboxTask,
} from "./runner.ts";

// Work handed over in the sandbox runner (Issues page PRD, FR-810), with real
// Sandcastle, a fake sandbox provider and a local bare repository for
// GitHub's Git remote: the Owner gives an issue one Agent is working on to
// another. What was done is committed and pushed before anything changes;
// when it cannot be, the first Agent carries on where it was.

const git = promisify(execFile);
const repository = "adrianeyre/web-shop";
const identity = {
  name: "adrianeyre",
  email: "21265837+adrianeyre@users.noreply.github.com",
};
const gatewayKey = "aio_gk_thecoderskeyforitssandboxes00000000000000";
const opus = "claude-opus-5-5";

const gitIn = async (cwd: string, ...args: string[]) =>
  (
    await git(
      "git",
      ["-c", "user.name=Seed", "-c", "user.email=seed@example.com", ...args],
      { cwd },
    )
  ).stdout.trim();

interface Setup {
  readonly root: string;
  readonly bus: EventBus;
  readonly coder: AgentRecord;
  readonly runner: SandboxRunner;
  readonly task: SandboxTask;
  /** Each session's prompt, in order. */
  readonly prompts: string[];
  readonly events: () => Promise<OfficeEvent[]>;
}

let setup: Setup | undefined;

afterEach(async () => {
  if (setup !== undefined) {
    await rm(setup.root, { recursive: true, force: true });
  }
  setup = undefined;
});

/** Sets up a Floor whose coder's sessions run `sessions`, one each. */
async function setUp(sessions: readonly FakeAgent[]): Promise<Setup> {
  const root = await mkdtemp(join(tmpdir(), "ai-office-hand-over-"));
  const remote = join(root, "web-shop.git");
  const seed = join(root, "seed");
  await git("git", ["init", "--quiet", "--bare", "-b", "main", remote]);
  await git("git", ["init", "--quiet", "-b", "main", seed]);
  await writeFile(join(seed, "README.md"), "# Web shop\n");
  await gitIn(seed, "add", "-A");
  await gitIn(seed, "commit", "--quiet", "-m", "chore: start");
  await gitIn(seed, "push", "--quiet", remote, "main");

  const github = createFakeGitHub();
  github.installRepository(repository);
  const bus = createEventBus({ store: memoryEventStore() });
  const stores = memoryStores();
  await createFloors({ store: stores.floors, github, events: bus }).add(
    repository,
  );
  const coder = (await stores.agents.list("web-shop")).find(
    ({ role }) => role === "coder",
  );
  if (coder === undefined) {
    throw new Error("A new Floor has a coder.");
  }
  const prompts: string[] = [];
  let next = 0;
  const sandbox = await createFakeSandbox(async (context) => {
    prompts.push(context.prompt);
    const session = sessions[next];
    next += 1;
    if (session === undefined) {
      throw new Error(`No session ${String(next)} was scripted.`);
    }
    await session(context);
  });
  const runner = createSandboxRunner({
    github,
    events: bus,
    sandbox: (environment) => sandbox.provider(environment),
    gateway: () =>
      Promise.resolve({ url: "http://gateway:4000", key: gatewayKey }),
    workDir: join(root, "work"),
    cloneUrl: () => remote,
  });
  return {
    root,
    bus,
    coder,
    runner,
    task: {
      floor: {
        id: "web-shop",
        repository,
        defaultBranch: "main",
        setupCommand: "",
      },
      agent: {
        id: coder.id,
        role: "coder",
        aiProvider: "Claude",
        model: opus,
        effort: null,
      },
      issue: { number: 4, title: "Add a basket!" },
      prompt: "Work issue #4.",
      gitIdentity: identity,
    },
    prompts,
    events: async () => (await bus.eventsAfter(0)).map(({ event }) => event),
  };
}

/** A session that leaves its work half done, and waits to be stopped. */
const halfDone =
  (ready: () => void): FakeAgent =>
  async ({ sh, killed }) => {
    await sh(
      "echo model > model.txt && git add model.txt && git commit --quiet -m 'feat: the basket model'",
    );
    await sh("echo half > view.txt");
    ready();
    await killed;
  };

const waits = () => {
  let ready: () => void = () => undefined;
  const until = new Promise<void>((resolve) => {
    ready = resolve;
  });
  return { ready, until };
};

const subjects = async (workspace: string) =>
  (
    await gitIn(
      workspace,
      "log",
      "--reverse",
      "--format=%s",
      "refs/heads/ai-office/4-add-a-basket",
      "--not",
      "main",
    )
  ).split("\n");

const stops = async (current: Setup) =>
  (await current.events()).flatMap((event) =>
    event.type === "sandbox.stopped" ? [event.outcome] : [],
  );

describe("handing over work in the sandbox runner", () => {
  it("stops the Agent, commits what was not, pushes it, and only then keeps the choice", async () => {
    const { ready, until } = waits();
    const current = await setUp([halfDone(ready)]);
    setup = current;
    const handOvers = createHandOvers();
    const order: string[] = [];
    let pushed: string[] = [];
    const offer = handOvers.offer(7, async (run) => {
      order.push("pushed");
      pushed = await subjects(run.workspace);
    });
    const running = current.runner.run({ ...current.task, handOver: offer });
    await until;
    await handOvers.request(7, () => {
      order.push("kept");
      return Promise.resolve();
    });
    const run = await running;
    offer.close();
    expect(run.handedOver).toBe(true);
    expect(order).toEqual(["pushed", "kept"]);
    expect(pushed).toEqual(["feat: the basket model", handOverCommitMessage]);
    expect(run.freshStarts).toBe(0);
    expect(run.escalated).toBe(false);
    expect(await stops(current)).toEqual(["handed_over"]);
    await run.discard();
  });

  it("changes nothing when the work cannot be saved: the same Agent carries on where it was", async () => {
    const { ready, until } = waits();
    const seen: string[] = [];
    const current = await setUp([
      halfDone(ready),
      async ({ sh, print }) => {
        seen.push((await sh("cat view.txt")).stdout.trim());
        await sh(
          "echo full > view.txt && git commit --quiet -am 'feat: the basket view'",
        );
        print(say("Done."));
        print(result({ input: 900, output: 200 }));
      },
    ]);
    setup = current;
    const handOvers = createHandOvers();
    const offer = handOvers.offer(7, () =>
      Promise.reject(new Error("GitHub refused the push.")),
    );
    const running = current.runner.run({ ...current.task, handOver: offer });
    await until;
    let kept = false;
    const refused = await handOvers
      .request(7, () => {
        kept = true;
        return Promise.resolve();
      })
      .catch((error: unknown) => error as HandOverError);
    expect(refused).toMatchObject({
      reason: "not_saved",
      message:
        "What was done could not be saved, so nothing has changed: GitHub refused the push.",
    });
    expect(kept).toBe(false);
    const run = await running;
    offer.close();
    expect(run.handedOver).toBeUndefined();
    expect(run.freshStarts).toBe(0);
    expect(seen).toEqual(["half"]);
    expect((await subjects(run.workspace)).at(-1)).toBe(
      "feat: the basket view",
    );
    expect(current.prompts).toHaveLength(2);
    expect(current.prompts[1]?.startsWith("Work issue #4.")).toBe(true);
    expect((await stops(current)).at(-1)).toBe("finished");
    await run.discard();
  });

  it("refuses while there is no session to stop", async () => {
    const handOvers = createHandOvers();
    await expect(
      handOvers.request(7, () => Promise.resolve()),
    ).rejects.toMatchObject({ reason: "not_now" });
    const offer = handOvers.offer(7, () => Promise.resolve());
    const asked = handOvers.request(7, () => Promise.resolve());
    // The flow went on from its session before it was stopped.
    offer.close();
    await expect(asked).rejects.toMatchObject({ reason: "not_now" });
  });
});
