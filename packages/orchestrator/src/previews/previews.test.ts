import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  memoryEventStore,
  type EventBus,
  type OfficeEvent,
} from "@ai-office/events";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import {
  createRedactor,
  previewErrorCodes,
  type PreviewSettings,
  type PreviewStatus,
} from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import { createFloors } from "../floors/floors.ts";
import type { FloorSecretValue } from "../sandbox/environment.ts";
import { gitBackedGitHub, gitIn } from "../sandbox/git-backed-github.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import { fakePreviewHost, type FakePreviewHost } from "./fake-host.ts";
import { createPreviews, PreviewError, type Previews } from "./previews.ts";

// Previews (Seeing the change PRD, FR-257 to FR-266, §5 scenarios 3 to 5),
// with a stand-in for Docker and a real Git remote: what one runs, holds and
// says, when it stops, and what it leaves.

const repository = "adrianeyre/web-shop";
const start = new Date("2026-12-26T09:00:00.000Z");

interface Office {
  readonly previews: Previews;
  readonly host: FakePreviewHost;
  readonly fake: FakeGitHub;
  readonly stores: OfficeStores;
  readonly events: OfficeEvent[];
  readonly bus: EventBus;
  readonly workDir: string;
  readonly settings: { current: PreviewSettings };
  /** Moves the clock on. */
  wait(minutes: number): void;
  /** Pushes a commit to `branch`; its SHA. */
  push(branch: string, file: string): Promise<string>;
  /** Another AI Office, over the same store and directories. */
  again(): Previews;
}

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {
    await close();
  }
});

async function office(
  options: {
    readonly stores?: OfficeStores;
    readonly host?: FakePreviewHost;
    readonly settings?: PreviewSettings;
    readonly secrets?: readonly FloorSecretValue[];
    readonly officeUrl?: string;
    readonly startTimeoutMs?: number;
    readonly command?: string;
  } = {},
): Promise<Office> {
  const directory = await mkdtemp(join(tmpdir(), "ai-office-previews-"));
  closers.push(() => rm(directory, { recursive: true, force: true }));
  const remote = join(directory, "remote.git");
  const seed = join(directory, "seed");
  await gitIn(directory, "init", "--quiet", "--bare", "-b", "main", remote);
  await gitIn(directory, "clone", "--quiet", remote, seed);
  await gitIn(seed, "checkout", "--quiet", "-b", "main");
  const push = async (branch: string, file: string): Promise<string> => {
    if (branch !== "main") {
      await gitIn(seed, "checkout", "--quiet", branch).catch(() =>
        gitIn(seed, "checkout", "--quiet", "-b", branch, "main"),
      );
    }
    await writeFile(join(seed, file), `${file}\n`);
    await gitIn(seed, "add", ".");
    await gitIn(seed, "commit", "--quiet", "-m", `Add ${file}`);
    await gitIn(seed, "push", "--quiet", "origin", branch);
    return gitIn(seed, "rev-parse", "HEAD");
  };
  await push("main", "README.md");
  await push("basket", "basket.ts");
  await push("checkout", "checkout.ts");

  const fake = createFakeGitHub();
  fake.installRepository(repository);
  const github = gitBackedGitHub(fake, remote);
  const stores = options.stores ?? memoryStores();
  const bus = createEventBus({ store: memoryEventStore() });
  const events: OfficeEvent[] = [];
  bus.subscribe(({ event }) => {
    events.push(event);
  });
  await createFloors({ store: stores.floors, github, events: bus }).add(
    repository,
  );
  await stores.floors.update("web-shop", {
    setupCommand: "pnpm install",
    previewCommand: options.command ?? "pnpm dev",
    previewPort: 5173,
  });
  for (const head of ["basket", "checkout"]) {
    await github
      .repository(repository)
      .createPullRequest({ title: head, body: "", head, base: "main" });
  }
  const clock = { now: start };
  const settings = {
    current: options.settings ?? { domain: null, limit: 1 },
  };
  const host = options.host ?? fakePreviewHost();
  const workDir = join(directory, "previews");
  const make = () => {
    const previews = createPreviews({
      store: stores.previews,
      floors: stores.floors,
      github,
      events: bus,
      settings: () => Promise.resolve(settings.current),
      officeUrl: options.officeUrl ?? "http://localhost:3045",
      host,
      floorSecrets: () => Promise.resolve(options.secrets ?? []),
      isAiAccountCredential: (value) =>
        Promise.resolve(value === "an-ai-accounts-own"),
      workDir,
      cloneUrl: () => remote,
      redactor: createRedactor({ secrets: ["hunter2-hunter2"] }),
      now: () => clock.now,
      probeMs: 5,
      checkMs: 20,
      pullRequestMs: 0,
      ...(options.startTimeoutMs === undefined
        ? {}
        : { startTimeoutMs: options.startTimeoutMs }),
    });
    closers.push(() => previews.end());
    return previews;
  };
  const previews = make();
  await previews.begin();
  return {
    previews,
    host,
    fake,
    stores,
    events,
    bus,
    workDir,
    settings,
    wait: (minutes) => {
      clock.now = new Date(clock.now.getTime() + minutes * 60_000);
    },
    push,
    again: make,
  };
}

/** Asked until it is so: a busy machine takes longer than the default. */
const soon = <T>(ask: () => T | Promise<T>) =>
  expect.poll(ask, { timeout: 15_000 });

const stateOf = async (previews: Previews, pullRequest = 1) =>
  (await previews.status("web-shop", pullRequest)).preview?.state;

const running = async (
  { previews }: Pick<Office, "previews">,
  pullRequest = 1,
): Promise<PreviewStatus> => {
  await previews.start("web-shop", pullRequest);
  await soon(() => stateOf(previews, pullRequest)).toBe("running");
  return previews.status("web-shop", pullRequest);
};

const refusal = async (asked: Promise<unknown>): Promise<PreviewError> => {
  const error = await asked.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(PreviewError);
  return error as PreviewError;
};

const seen = ({ events }: Office): string[] =>
  events
    .filter(({ type }) => type.startsWith("preview."))
    .map((event) =>
      event.type === "preview.stopped"
        ? `${event.type}: ${event.reason}`
        : event.type,
    );

describe("starting a Preview", () => {
  it("runs the pull request's head at that moment, with the Floor's commands, its port and nothing of AI Office's (#131 AC1, AC3)", async () => {
    const it_ = await office({
      secrets: [
        { name: "SHOP_KEY", value: "for-preview", stages: ["work", "preview"] },
        { name: "WORK_KEY", value: "for-work", stages: ["work", "qa"] },
        { name: "GH_TOKEN", value: "taken-over", stages: ["preview"] },
      ],
    });
    const head = await it_.push("basket", "more.ts");
    const { preview } = await running(it_);
    expect(preview).toMatchObject({
      headSha: head,
      latestSha: head,
      behind: 0,
      reason: "",
    });
    const [started] = it_.host.started;
    expect(started).toMatchObject({
      setup: "pnpm install",
      command: "pnpm dev",
      port: 5173,
    });
    const workspace = started?.workspace ?? "";
    expect(await gitIn(workspace, "rev-parse", "HEAD")).toBe(head);
    expect(await readdir(workspace)).toContain("more.ts");
    // The clone holds no token either.
    expect(await readFile(join(workspace, ".git/config"), "utf8")).not.toMatch(
      /token|ghs_|authorization/i,
    );
    expect(Object.keys(started?.environment ?? {}).sort()).toEqual([
      "HOST",
      "HTTPS_PROXY",
      "HTTP_PROXY",
      "NO_PROXY",
      "PORT",
      "SHOP_KEY",
      "http_proxy",
      "https_proxy",
      "no_proxy",
    ]);
    expect(seen(it_)).toEqual(["preview.starting", "preview.running"]);
  });

  it("starts nothing by itself, and one already there is not started again", async () => {
    const it_ = await office();
    await it_.push("basket", "more.ts");
    it_.wait(5);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(it_.host.started).toHaveLength(0);
    const first = await running(it_);
    const second = await it_.previews.start("web-shop", 1);
    expect(second.preview?.id).toBe(first.preview?.id);
    expect(it_.host.started).toHaveLength(1);
  });

  it("refuses a pull request that is not open", async () => {
    const it_ = await office();
    await it_.fake
      .repository(repository)
      .mergePullRequest(1, { method: "squash" });
    expect(await refusal(it_.previews.start("web-shop", 1))).toMatchObject({
      code: previewErrorCodes.pullRequestClosed,
    });
    expect(it_.host.started).toHaveLength(0);
  });

  it("says what to set up when it cannot: no domain, no Start command (scenario 5)", async () => {
    const elsewhere = await office({ officeUrl: "https://office.example.com" });
    expect((await elsewhere.previews.status("web-shop", 1)).unavailable).toBe(
      "no_domain",
    );
    expect(
      await refusal(elsewhere.previews.start("web-shop", 1)),
    ).toMatchObject({
      code: previewErrorCodes.unavailable,
      unavailable: "no_domain",
    });
    // One on AI Office's own site is no domain either (#132 AC1).
    elsewhere.settings.current = { domain: "previews.example.com", limit: 1 };
    expect((await elsewhere.previews.status("web-shop", 1)).unavailable).toBe(
      "no_domain",
    );
    elsewhere.settings.current = { domain: "example.net", limit: 1 };
    expect(
      (await elsewhere.previews.status("web-shop", 1)).unavailable,
    ).toBeNull();
    const unset = await office({ command: " " });
    expect((await unset.previews.status("web-shop", 1)).unavailable).toBe(
      "no_start_command",
    );
  });

  it("runs no more than the limit, one by default (#131 AC5)", async () => {
    const it_ = await office();
    // Both at once: only one finds room.
    const asked = await Promise.allSettled([
      it_.previews.start("web-shop", 1),
      it_.previews.start("web-shop", 2),
    ]);
    expect(asked.map(({ status }) => status)).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(await refusal(it_.previews.start("web-shop", 2))).toMatchObject({
      code: previewErrorCodes.limitReached,
      message: expect.stringContaining("#1 on adrianeyre/web-shop") as string,
    });
    it_.settings.current = { domain: null, limit: 2 };
    await running(it_, 2);
    expect(it_.host.started).toHaveLength(2);
  });

  it("refuses an environment holding an AI Account's credential", async () => {
    const it_ = await office({
      secrets: [
        { name: "KEY", value: "an-ai-accounts-own", stages: ["preview"] },
      ],
    });
    await it_.previews.start("web-shop", 1);
    await soon(() => stateOf(it_.previews)).toBe("failed");
    expect(it_.host.started).toHaveLength(0);
  });
});

describe("a start that fails (FR-266)", () => {
  it("keeps its recent output, redacted, with why (#131 AC6)", async () => {
    const host = fakePreviewHost({ answers: () => false });
    const it_ = await office({ host });
    await it_.previews.start("web-shop", 1);
    await soon(() => host.started.length).toBe(1);
    host.started[0]?.print(
      "\u001b[31mCannot reach Redis\u001b[0m with hunter2-hunter2\r\n",
    );
    // Shown while it starts, too.
    expect((await it_.previews.status("web-shop", 1)).preview?.output).toMatch(
      /^Cannot reach Redis with (?!hunter2)/,
    );
    host.started[0]?.exit(3);
    await soon(() => stateOf(it_.previews)).toBe("failed");
    const { preview } = await it_.previews.status("web-shop", 1);
    expect(preview?.reason).toBe(
      "Its app ended with exit code 3 before it answered.",
    );
    expect(preview?.output).toContain("Cannot reach Redis");
    expect(preview?.output).not.toContain("hunter2-hunter2");
    expect(host.started[0]?.removed).toBe(true);
    expect(await readdir(it_.workDir)).toEqual([]);
    expect(seen(it_)).toEqual(["preview.starting", "preview.failed"]);
    // And it holds no place: another starts.
    expect((await it_.previews.start("web-shop", 2)).preview?.state).toBe(
      "starting",
    );
  });

  it("gives up when nothing answers on the port in time", async () => {
    const host = fakePreviewHost({ answers: () => false });
    const it_ = await office({ host, startTimeoutMs: 30 });
    await it_.previews.start("web-shop", 1);
    await soon(() => stateOf(it_.previews)).toBe("failed");
    expect(
      (await it_.previews.status("web-shop", 1)).preview?.reason,
    ).toContain("Nothing answered on port 5173");
  });
});

describe("a Preview stops, leaving nothing (FR-259, #131 AC2)", () => {
  const gone = async (it_: Office, reason: string) => {
    await soon(() => stateOf(it_.previews)).toBe("stopped");
    expect(it_.host.started.every(({ removed }) => removed)).toBe(true);
    expect(await readdir(it_.workDir)).toEqual([]);
    expect(seen(it_).at(-1)).toBe(`preview.stopped: ${reason}`);
  };

  it("after 30 minutes without a request, and not while it is used", async () => {
    const it_ = await office();
    await running(it_);
    const { url } = await it_.previews.link("web-shop", 1);
    const address = new URL(url);
    const id = address.hostname.split(".")[0] ?? "";
    const session =
      (await it_.previews.enter(id, address.searchParams.get("link") ?? "")) ??
      "";
    it_.wait(29);
    expect(it_.previews.visit(id, [session])).toBeDefined();
    it_.wait(29);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(await stateOf(it_.previews)).toBe("running");
    it_.wait(1);
    await gone(it_, "idle");
    expect(it_.previews.visit(id, [session])).toBeUndefined();
  });

  it("when its pull request closes", async () => {
    const it_ = await office();
    await running(it_);
    await it_.fake
      .repository(repository)
      .mergePullRequest(1, { method: "squash" });
    await gone(it_, "pull_request_closed");
  });

  it("on Stop, even while it is being made", async () => {
    let release = (): void => undefined;
    const made = new Promise<void>((resolve) => {
      release = resolve;
    });
    let begun = false;
    const it_ = await office({
      host: fakePreviewHost({
        onStart: () => {
          begun = true;
          return made;
        },
      }),
    });
    await it_.previews.start("web-shop", 1);
    await soon(() => begun).toBe(true);
    const stopping = it_.previews.stop("web-shop", 1);
    release();
    await stopping;
    await gone(it_, "owner");
    // Nor does it start again by itself.
    expect(it_.host.started).toHaveLength(1);
  });

  it("as AI Office stops, and one a crash left is cleared at the next start", async () => {
    const it_ = await office();
    await running(it_);
    await it_.previews.end();
    await gone(it_, "ai_office_restarted");

    // A crash: the row still says running, and its clone is there.
    await it_.stores.previews.update(
      (await it_.previews.status("web-shop", 1)).preview?.id ?? "",
      { state: "running", endedAt: null },
    );
    await mkdir(join(it_.workDir, "left-behind"));
    const next = it_.again();
    await next.begin();
    expect(it_.host.sweeps()).toBe(2);
    await gone({ ...it_, previews: next }, "ai_office_restarted");
  });

  it("when its app ends by itself, saying so with its output", async () => {
    const it_ = await office();
    await running(it_);
    it_.host.started[0]?.print("Out of memory\n");
    it_.host.started[0]?.exit(137);
    await gone(it_, "exited");
    expect(
      (await it_.previews.status("web-shop", 1)).preview?.output,
    ).toContain("Out of memory");
  });
});

describe("which commit it runs (FR-264, scenario 4)", () => {
  it("counts the commits it is behind, restarts at the new head only when asked, and remembers what was opened (#133 AC2, AC3)", async () => {
    const it_ = await office();
    const first = await running(it_);
    const { url } = await it_.previews.link("web-shop", 1);
    const address = new URL(url);
    await it_.previews.enter(
      address.hostname.split(".")[0] ?? "",
      address.searchParams.get("link") ?? "",
    );
    let head = "";
    for (const file of ["one.ts", "two.ts", "three.ts"]) {
      head = await it_.push("basket", file);
    }
    await soon(
      async () => (await it_.previews.status("web-shop", 1)).preview,
    ).toMatchObject({
      state: "running",
      headSha: first.preview?.headSha,
      latestSha: head,
      behind: 3,
    });
    expect(it_.host.started).toHaveLength(1);
    await it_.previews.restart("web-shop", 1);
    await soon(() => stateOf(it_.previews)).toBe("running");
    const again = await it_.previews.status("web-shop", 1);
    expect(again.preview).toMatchObject({ headSha: head, behind: 0 });
    // Opened was the earlier commit, not this one yet (FR-265).
    expect(again.openedSha).toBe(first.preview?.headSha);
    expect(it_.host.started.map(({ removed }) => removed)).toEqual([
      true,
      false,
    ]);
  });
});

describe("the way in (FR-262, #132 AC2)", () => {
  it("a link works once, within a minute, for its own Preview", async () => {
    const it_ = await office({ settings: { domain: null, limit: 2 } });
    await running(it_, 1);
    await running(it_, 2);
    const link = async (pullRequest: number) => {
      const { url } = await it_.previews.link("web-shop", pullRequest);
      const address = new URL(url);
      return {
        id: address.hostname.split(".")[0] ?? "",
        token: address.searchParams.get("link") ?? "",
      };
    };
    const one = await link(1);
    const two = await link(2);
    expect(one.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Another Preview's, a guess, then its own, then a replay.
    expect(await it_.previews.enter(two.id, one.token)).toBeUndefined();
    expect(await it_.previews.enter(one.id, "A".repeat(43))).toBeUndefined();
    const session = await it_.previews.enter(one.id, one.token);
    expect(session).toBeDefined();
    expect(await it_.previews.enter(one.id, one.token)).toBeUndefined();
    // Its session opens it alone.
    expect(it_.previews.visit(one.id, [session ?? ""])).toBeDefined();
    expect(it_.previews.visit(two.id, [session ?? ""])).toBeUndefined();
    expect(it_.previews.visit(one.id, [one.token])).toBeUndefined();
    // One left a minute is refused.
    it_.wait(1);
    expect(await it_.previews.enter(two.id, two.token)).toBeUndefined();
  });

  it("there is none to a Preview that is not running", async () => {
    const it_ = await office({
      host: fakePreviewHost({ answers: () => false }),
    });
    await it_.previews.start("web-shop", 1);
    expect(await refusal(it_.previews.link("web-shop", 1))).toMatchObject({
      code: previewErrorCodes.notRunning,
    });
  });

  it("a changed preview domain stops them all", async () => {
    const it_ = await office();
    await running(it_);
    it_.settings.current = { domain: "example.net", limit: 1 };
    await it_.bus.publish({
      type: "config.changed",
      version: 1,
      scope: "office",
      keys: ["previews.domain"],
    });
    await soon(() => stateOf(it_.previews)).toBe("stopped");
    expect(seen(it_).at(-1)).toBe("preview.stopped: settings_changed");
    expect(it_.previews.domain()).toBe("example.net");
  });
});

describe("in Postgres 18", () => {
  postgresTest(
    "keeps each pull request's latest Preview, and the commit last opened",
    async ({ database }) => {
      const it_ = await office({ stores: databaseStores(database.db) });
      const first = await running(it_);
      const id = first.preview?.id ?? "";
      await it_.stores.previews.update(id, {
        openedSha: first.preview?.headSha ?? null,
      });
      expect(await it_.stores.previews.live()).toHaveLength(1);
      await it_.previews.restart("web-shop", 1);
      await soon(() => stateOf(it_.previews)).toBe("running");
      const again = await it_.previews.status("web-shop", 1);
      expect(again.preview?.id).not.toBe(id);
      expect(again.openedSha).toBe(first.preview?.headSha);
      await it_.previews.stop("web-shop", 1);
      expect(await it_.stores.previews.live()).toEqual([]);
      expect(await it_.stores.previews.get("web-shop", 1)).toMatchObject({
        state: "stopped",
        reason: "you stopped it",
      });
    },
  );
});
