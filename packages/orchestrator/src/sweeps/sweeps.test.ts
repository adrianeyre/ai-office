import {
  createEventBus,
  memoryEventStore,
  type OfficeEvent,
} from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { chatRequestFence, type SweepIssue } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { createFloors } from "../floors/floors.ts";
import { managerChatIssues } from "../manager/authority.ts";
import { createFakeModel } from "../models/fake-model.ts";
import { memoryStores } from "../stores.ts";
import {
  createSweeps,
  sweepIssueBody,
  sweepIssuesToFile,
  sweepSystem,
} from "./sweeps.ts";

// Sweeps (Proofs, Plan Checks and Sweeps PRD, FR-145 to FR-147): the
// Manager audits the repository and files at most ten issues labelled
// `sweep:<name>`, in no Batch, refusing one whose title matches an open
// issue of the same label.

const webShop = "adrianeyre/web-shop";

const found = (title: string): SweepIssue => ({
  title,
  found: `${title}: it asserts nothing.`,
  where: "src/basket.test.ts",
  why: "It passes whatever the code does.",
  fix: "Assert on the total.",
});

const answer = (value: unknown): string =>
  `${chatRequestFence}\n${JSON.stringify(value)}\n\`\`\``;

describe("sweepIssuesToFile", () => {
  it("refuses an issue whose title matches an open one of the Sweep's label, whatever its case and spacing", () => {
    const { file, refused } = sweepIssuesToFile(
      [found("Test the  BASKET"), found("Test the prices")],
      [{ number: 7, title: "Test the basket" }],
    );
    expect(file.map(({ title }) => title)).toEqual(["Test the prices"]);
    expect(refused).toEqual([{ number: 7, title: "Test the basket" }]);
  });

  it("files one of the same title once, and at most ten", () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      found(`Problem ${String(index + 1)}`),
    );
    const { file } = sweepIssuesToFile([found("Problem 1"), ...many], []);
    expect(file).toHaveLength(10);
    expect(file.map(({ title }) => title)).toEqual(
      Array.from({ length: 10 }, (_, index) => `Problem ${String(index + 1)}`),
    );
  });
});

describe("a Sweep's issue and instructions", () => {
  it("says what it found, where, why it matters and the smallest fix", () => {
    const body = sweepIssueBody({
      manager: "Grace",
      sweep: "test-audit",
      issue: found("Test the basket"),
    });
    for (const heading of [
      "## What it found",
      "## Where",
      "## Why it matters",
      "## Smallest fix",
    ]) {
      expect(body).toContain(heading);
    }
    expect(body).toContain("Label this issue `ai-office` to have it worked");
  });

  it("gives the Manager the Sweep's own instructions and the open issues it filed before", () => {
    const system = sweepSystem({
      floor: { name: "web-shop", repository: webShop },
      manager: { name: "Grace", extraInstructions: "" },
      sweep: "ci-audit",
      open: [{ number: 3, title: "Cache the pnpm store" }],
      research: true,
    });
    expect(system).toContain("The /ci-audit Sweep is running");
    expect(system).toContain("GitHub Actions");
    expect(system).toContain("#3: Cache the pnpm store");
    expect(system).toContain('{"decision": "research"');
    expect(system).toContain("at most 10 issues");
  });
});

describe("a Sweep's run", () => {
  const setUp = async () => {
    const github = createFakeGitHub();
    github.installRepository(webShop);
    const stores = memoryStores();
    const bus = createEventBus({ store: memoryEventStore() });
    const events: OfficeEvent[] = [];
    bus.subscribe(({ event }) => {
      events.push(event);
    });
    await createFloors({ store: stores.floors, github, events: bus }).add(
      webShop,
    );
    const floor = await stores.floors.get("web-shop");
    const [manager] = (await stores.agents.list("web-shop")).filter(
      ({ role }) => role === "manager",
    );
    if (floor === undefined || manager === undefined) {
      throw new Error("No Floor.");
    }
    const model = createFakeModel();
    const said: string[] = [];
    const sweeps = createSweeps({
      models: model,
      github,
      issues: managerChatIssues(github),
      events: bus,
    });
    const run = () =>
      sweeps.run({
        floor,
        manager,
        sweep: "test-audit",
        by: "owner",
        message: { id: 1, text: "/test-audit" },
        say: (_kind, text) => {
          said.push(text);
          return Promise.resolve();
        },
        signal: new AbortController().signal,
      });
    return { github, stores, model, manager, events, said, run };
  };

  it("files the issues labelled sweep:<name>, starts no Batch and no work, and is an Activity Feed event", async () => {
    const { github, stores, model, manager, events, said, run } = await setUp();
    // An open issue of the label already, and one of the same title asked for.
    const earlier = await github.repository(webShop).createIssue({
      title: "Test the basket",
      body: "Filed before.",
      labels: ["sweep:test-audit"],
    });
    model.answer(
      manager.id,
      answer({
        decision: "file",
        message: "Eleven tests check nothing.",
        issues: [
          found("Test the basket"),
          ...Array.from({ length: 9 }, (_, index) =>
            found(`Tighten test ${String(index + 1)}`),
          ),
        ],
      }),
    );
    // Only what the run does: not the Floor's own Agents, made above.
    events.splice(0);
    const result = await run();

    expect(result.outcome).toBe("filed");
    expect(result.filed).toHaveLength(9);
    expect(result.notFiledAgain).toEqual([
      { number: earlier.number, title: "Test the basket" },
    ]);
    const filed = (
      await github.repository(webShop).listIssues({ state: "all" })
    ).filter(({ number }) => number !== earlier.number);
    expect(filed).toHaveLength(9);
    expect(
      filed.every(
        ({ labels }) => labels.length === 1 && labels[0] === "sweep:test-audit",
      ),
    ).toBe(true);
    expect(await stores.batches.open("web-shop")).toEqual([]);
    // No Agent was added or given work.
    expect(
      events.filter(
        ({ type }) =>
          type === "agent.created" || type === "agent.queue_changed",
      ),
    ).toEqual([]);
    expect(events.filter(({ type }) => type.startsWith("batch."))).toEqual([]);
    expect(events.filter(({ type }) => type === "sweep.ran")).toEqual([
      expect.objectContaining({
        sweep: "test-audit",
        by: "owner",
        outcome: "filed",
        notFiledAgain: 1,
      }),
    ]);
    expect(said.join("\n")).toContain(
      `Not filed again, as it is open already: #${String(earlier.number)}.`,
    );
  });

  it("asks again when the Model files more than ten, and fails, as an event, when it never answers in the form asked for", async () => {
    const { model, manager, events, run } = await setUp();
    model.answer(
      manager.id,
      answer({
        decision: "file",
        message: "Too many.",
        issues: Array.from({ length: 11 }, (_, index) =>
          found(`Problem ${String(index + 1)}`),
        ),
      }),
    );
    const result = await run();
    expect(result.outcome).toBe("failed");
    expect(model.requestsOf(manager.id)[1]?.messages.at(-1)?.content).toContain(
      "File at most 10 issues in one run of a Sweep.",
    );
    expect(events.at(-1)).toMatchObject({
      type: "sweep.ran",
      outcome: "failed",
      filed: [],
    });
  });

  it("finds nothing new to file, changing nothing", async () => {
    const { github, model, manager, run } = await setUp();
    model.answer(
      manager.id,
      answer({ decision: "file", message: "All good.", issues: [] }),
    );
    expect((await run()).outcome).toBe("nothing_new");
    expect(
      await github.repository(webShop).listIssues({ state: "all" }),
    ).toEqual([]);
  });
});
