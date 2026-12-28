import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventBus,
} from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { assignedAgentActions } from "@ai-office/shared";
import { describe, expect, it, vi } from "vitest";

import { createAgents } from "../agents/agents.ts";
import type { AgentRecord } from "../agents/store.ts";
import { createFloors } from "../floors/floors.ts";
import { createNotices } from "../notices/notices.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import { HandOverError } from "../work/hand-over.ts";
import { createWorkQueue, type WorkQueue } from "../work/queue.ts";
import {
  databaseWorkQueueStore,
  memoryWorkQueueStore,
  type WorkQueueStore,
} from "../work/store.ts";
import { createWorkTurns } from "../work/turns.ts";
import { createAssignedAgents } from "./assigned-agents.ts";
import { createAssignedLookup } from "./lookup.ts";

// The Agent the Owner chooses for an issue (Issues page PRD, FR-804 to
// FR-813; §5 scenarios 3 to 5), with the real work queue: it waits for them
// while another is free, through a restart; it comes back to them; the Owner
// is asked when they are away; and nobody but the Floor's own Agents of the
// right Stage can be chosen. In memory and in Postgres 18.

const shop = "adrianeyre/web-shop";

async function setUp(
  stores: OfficeStores,
  work: WorkQueueStore,
  events: EventBus,
) {
  const github = createFakeGitHub();
  github.installRepository(shop);
  github.installRepository("adrianeyre/blog");
  const floors = createFloors({ store: stores.floors, github, events });
  await floors.add(shop);
  await floors.add("adrianeyre/blog");
  const agents = createAgents({
    store: stores.agents,
    floors: stores.floors,
    events,
  });
  await agents.add("web-shop", { role: "coder" });
  const team = await stores.agents.list("web-shop");
  const [ada, ben] = team.filter(({ role }) => role === "coder");
  const reviewer = team.find(({ role }) => role === "reviewer");
  const qa = team.find(({ role }) => role === "qa");
  const elsewhere = (await stores.agents.list("blog")).find(
    ({ role }) => role === "coder",
  );
  if (!ada || !ben || !reviewer || !qa || !elsewhere) {
    throw new Error("The Floors' teams are not as expected.");
  }
  const turns = createWorkTurns({ store: stores.workTurns });
  const lookup = createAssignedLookup({ store: stores.assignedAgents, turns });
  const notices = createNotices({ store: stores.notices, events });
  const ran: { issue: number; agentId: string | null }[] = [];
  const running = new Map<number, (outcome: "finished" | "requeued") => void>();
  const capped: string[] = [];
  // What holds work whoever it is for: how many sandboxes may run, and the
  // gate that Work Hours and the Headroom Check are.
  const limits = { sandboxes: 3, held: false, looks: 0 };
  const makeQueue = (): WorkQueue =>
    createWorkQueue({
      store: work,
      agents: stores.agents,
      events,
      limit: () => {
        limits.looks += 1;
        return Promise.resolve(limits.sandboxes);
      },
      gate: () => ({
        check: () => Promise.resolve(limits.held ? "wait" : "start"),
        started: () => Promise.resolve(),
        end: () => Promise.resolve(),
      }),
      pausedAgents: () => capped,
      assignedAgent: (item) => lookup.of(item),
      execute: (item, signal) =>
        new Promise((resolve) => {
          ran.push({ issue: item.issue, agentId: item.agentId });
          running.set(item.issue, resolve);
          signal.addEventListener("abort", () => {
            resolve("requeued");
          });
        }),
    });
  let queue = makeQueue();
  await queue.start();
  const giveIssue = vi.fn(() => Promise.resolve());
  const handOver = vi.fn(async (_id: number, keep: () => Promise<void>) => {
    await keep();
  });
  const assigned = createAssignedAgents({
    store: stores.assignedAgents,
    lookup,
    floors: stores.floors,
    agents: stores.agents,
    github,
    work,
    wake: () => {
      queue.wake();
    },
    batches: stores.batches,
    plans: { giveIssue },
    triage: stores.triage,
    turns,
    handOvers: { request: handOver },
    roles: stores.roles,
    notices,
    events,
    ownerLogin: () => Promise.resolve("adrianeyre"),
    adopted: (floorId) => stores.requestInbox.adopted(floorId),
    pausedAgents: () => capped,
  });
  const change = async (agent: AgentRecord, changes: Partial<AgentRecord>) => {
    const now = (await stores.agents.list("web-shop")).find(
      ({ id }) => id === agent.id,
    );
    if (now !== undefined) {
      await stores.agents.update({ ...now, ...changes });
    }
    queue.wake();
  };
  return {
    github,
    stores,
    work,
    events,
    notices,
    assigned,
    ada,
    ben,
    reviewer,
    qa,
    elsewhere,
    ran,
    capped,
    limits,
    turns,
    handOver,
    giveIssue,
    change,
    queue: () => queue,
    /** Stops the queue and starts another on the same tables. */
    async restart() {
      await queue.stop();
      queue = makeQueue();
      await queue.start();
    },
    finish(issue: number) {
      running.get(issue)?.("finished");
      running.delete(issue);
    },
    open: (labels: readonly string[], author = "adrianeyre") =>
      github.createIssue(shop, { title: "An issue", labels, author }).number,
    enqueue: (issue: number, stage: "needs-work" | "needs-qa" = "needs-work") =>
      queue.enqueue({ floorId: "web-shop", issue, stage }),
    async ranAs(expected: readonly (readonly [number, AgentRecord])[]) {
      await vi.waitFor(() => {
        expect(ran).toEqual(
          expected.map(([issue, { id }]) => ({ issue, agentId: id })),
        );
      });
    },
    choices: async () =>
      (await events.eventsAfter(0))
        .map(({ event }) => event)
        .filter(
          (event) =>
            event.type === "issue.agent_chosen" ||
            event.type === "issue.agent_choice_removed",
        ),
    asked: async () =>
      (await notices.open()).filter(({ actions }) =>
        actions.some(({ id }) => id === assignedAgentActions.letManagerChoose),
      ),
  };
}
type Setup = Awaited<ReturnType<typeof setUp>>;

const cases: [string, (setup: Setup) => Promise<void>][] = [
  [
    "waits for the one chosen while another is free, through a restart",
    async (setup) => {
      const { ada, ben, assigned } = setup;
      const [first, second] = [
        setup.open(["needs-work"]),
        setup.open(["needs-work"]),
      ];
      await setup.enqueue(first);
      await setup.ranAs([[first, ada]]);
      // Ada before the work is even queued: dispatch would give it to Ben.
      await assigned.choose("web-shop", second, ada.id);
      await setup.enqueue(second);
      const waiting = async () =>
        (await setup.work.active()).find(({ issue }) => issue === second);
      expect(await waiting()).toMatchObject({
        agentId: ada.id,
        status: "queued",
      });
      // Ada takes nothing for now, Ben is free, and AI Office starts again.
      setup.capped.push(ada.id);
      await setup.restart();
      setup.queue().wake();
      await setup.queue().idle();
      expect(await waiting()).toMatchObject({
        agentId: ada.id,
        status: "queued",
      });
      setup.capped.pop();
      setup.queue().wake();
      await vi.waitFor(async () => {
        expect(await waiting()).toMatchObject({
          agentId: ada.id,
          status: "running",
        });
      });
      expect(setup.ran.every(({ agentId }) => agentId !== ben.id)).toBe(true);
      await setup.queue().stop();
    },
  ],
  [
    "moves queued work to the one chosen, and brings it back to them from review and QA",
    async (setup) => {
      const { ada, ben, qa, assigned } = setup;
      const [busy, issue] = [
        setup.open(["needs-work"]),
        setup.open(["needs-work"]),
      ];
      await setup.enqueue(busy);
      await setup.enqueue(issue);
      await setup.ranAs([
        [busy, ada],
        [issue, ben],
      ]);
      setup.finish(issue);
      // At review, the choice is the coder it goes back to.
      setup.github.removeLabel(shop, issue, "needs-work");
      setup.github.setLabel(shop, issue, "needs-review");
      expect((await assigned.choices("web-shop", issue)).purpose).toContain(
        "the coder it goes back to",
      );
      await assigned.choose("web-shop", issue, ada.id);
      setup.github.removeLabel(shop, issue, "needs-review");
      setup.github.setLabel(shop, issue, "needs-qa");
      await setup.enqueue(issue, "needs-qa");
      // QA is another Stage: the coder's choice does not touch it.
      await vi.waitFor(() => {
        expect(setup.ran.at(-1)).toEqual({ issue, agentId: qa.id });
      });
      setup.finish(issue);
      await vi.waitFor(async () => {
        expect(await setup.work.active()).toHaveLength(1);
      });
      setup.github.removeLabel(shop, issue, "needs-qa");
      setup.github.setLabel(shop, issue, "needs-work");
      await setup.enqueue(issue);
      expect((await setup.work.active()).at(-1)).toMatchObject({
        issue,
        agentId: ada.id,
        status: "queued",
      });
      setup.finish(busy);
      await vi.waitFor(() => {
        expect(setup.ran.at(-1)).toEqual({ issue, agentId: ada.id });
      });
      await setup.queue().stop();
    },
  ],
  [
    "asks the Owner once while the one chosen is away, and closes that when they are back",
    async (setup) => {
      const { ada, ben, assigned, change } = setup;
      const issue = setup.open(["needs-work"]);
      await assigned.choose("web-shop", issue, ada.id);
      await change(ada, { enabled: false });
      await setup.enqueue(issue);
      await assigned.check();
      await assigned.check();
      const [notice, ...more] = await setup.asked();
      expect(more).toEqual([]);
      expect(notice).toMatchObject({
        kind: "action",
        title: `#${String(issue)} waits for ${ada.name}, whom you chose, and ${ada.name} is paused.`,
        actions: [
          {
            label: "Give to someone else",
            href: `/issues?floor=web-shop&issue=web-shop%3A${String(issue)}&choose=1`,
          },
          { label: "Let the Manager choose" },
        ],
      });
      expect(setup.ran).toEqual([]);

      await change(ada, { enabled: true });
      await assigned.check();
      expect(await setup.asked()).toEqual([]);
      await setup.ranAs([[issue, ada]]);

      // At a Token Cap, and then the Manager is let choose.
      setup.finish(issue);
      const other = setup.open(["needs-work"]);
      await assigned.choose("web-shop", other, ada.id);
      setup.capped.push(ada.id);
      await setup.enqueue(other);
      await assigned.check();
      const [capped] = await setup.asked();
      expect(capped?.title).toContain("is paused at a cap");
      await setup.notices.act(
        capped?.id ?? "",
        assignedAgentActions.letManagerChoose,
      );
      await setup.ranAs([
        [issue, ada],
        [other, ben],
      ]);
      expect(await setup.asked()).toEqual([]);
      expect((await setup.choices()).at(-1)).toMatchObject({
        type: "issue.agent_choice_removed",
        by: "owner",
      });
      await setup.queue().stop();
    },
  ],
  [
    "starts nothing past the sandbox limit, Work Hours or the Headroom Check",
    async (setup) => {
      const { ada, ben, assigned, limits } = setup;
      // Two looks for work: the first has ended once the second begins.
      const looked = async () => {
        for (let look = 0; look < 2; look += 1) {
          const before = limits.looks;
          setup.queue().wake();
          await vi.waitFor(() => {
            expect(limits.looks).toBeGreaterThan(before);
          });
        }
      };
      const [first, second] = [
        setup.open(["needs-work"]),
        setup.open(["needs-work"]),
      ];
      limits.sandboxes = 1;
      await setup.enqueue(first);
      await setup.ranAs([[first, ada]]);
      // Ben is free, and there is no sandbox for them.
      await assigned.choose("web-shop", second, ben.id);
      await setup.enqueue(second);
      await looked();
      expect(setup.ran).toHaveLength(1);
      // Now there is one, and the gate holds what has not started.
      limits.held = true;
      limits.sandboxes = 3;
      await looked();
      expect(setup.ran).toHaveLength(1);
      limits.held = false;
      setup.queue().wake();
      await setup.ranAs([
        [first, ada],
        [second, ben],
      ]);
      await setup.queue().stop();
    },
  ],
  [
    "keeps the work for one who has gone, and says who that was",
    async (setup) => {
      const { ada, assigned } = setup;
      const issue = setup.open(["needs-work"]);
      await assigned.choose("web-shop", issue, ada.id);
      await setup.stores.agents.remove("web-shop", ada.id, new Date());
      await setup.enqueue(issue);
      await assigned.check();
      expect((await setup.asked()).map(({ title }) => title)).toEqual([
        `#${String(issue)} waits for ${ada.name}, whom you chose, and ${ada.name} has gone.`,
      ]);
      expect(await setup.work.active()).toMatchObject([
        { agentId: ada.id, status: "queued" },
      ]);
      await setup.queue().idle();
      expect(setup.ran).toEqual([]);
      await setup.queue().stop();
    },
  ],
  [
    "hands over work under way only once the Owner agrees, and changes nothing when it cannot be saved",
    async (setup) => {
      const { ada, ben, assigned, handOver } = setup;
      const issue = setup.open(["needs-work"]);
      await setup.enqueue(issue);
      await setup.ranAs([[issue, ada]]);
      expect((await assigned.choices("web-shop", issue)).working).toEqual({
        id: ada.id,
        name: ada.name,
      });
      await expect(
        assigned.choose("web-shop", issue, ben.id),
      ).rejects.toMatchObject({
        code: "issue_under_way",
        message: expect.stringContaining("uses tokens") as string,
      });
      expect(handOver).not.toHaveBeenCalled();

      handOver.mockRejectedValueOnce(
        new HandOverError("not_saved", "What was done could not be saved."),
      );
      await expect(
        assigned.choose("web-shop", issue, ben.id, { handOver: true }),
      ).rejects.toMatchObject({ code: "work_not_saved" });
      expect(await setup.stores.assignedAgents.list("web-shop")).toEqual([]);
      expect(await setup.choices()).toEqual([]);

      await assigned.choose("web-shop", issue, ben.id, { handOver: true });
      expect(await setup.choices()).toEqual([
        {
          type: "issue.agent_chosen",
          version: 1,
          floorId: "web-shop",
          issue,
          agentId: ben.id,
          stage: "work",
          fromAgentId: ada.id,
          handedOver: true,
          by: "owner",
        },
      ]);
      await setup.queue().stop();
    },
  ],
  [
    "lets work already running go on when the Manager is let choose",
    async (setup) => {
      const { ada, assigned } = setup;
      const issue = setup.open(["needs-work"]);
      await assigned.choose("web-shop", issue, ada.id);
      await setup.enqueue(issue);
      await setup.ranAs([[issue, ada]]);
      await assigned.undo("web-shop", issue);
      expect((await setup.work.active())[0]).toMatchObject({
        agentId: ada.id,
        status: "running",
      });
      expect(await setup.stores.assignedAgents.list("web-shop")).toEqual([]);
      await setup.queue().stop();
    },
  ],
  [
    "offers the Stage's Agents, with who is free, and warns of a Size they do not take",
    async (setup) => {
      const { ada, ben, assigned, change } = setup;
      const busy = setup.open(["needs-work"]);
      await setup.enqueue(busy);
      await setup.ranAs([[busy, ada]]);
      const issue = setup.open(["needs-work"]);
      await setup.stores.triage.put({
        floorId: "web-shop",
        issue,
        status: "clear",
        priority: "normal",
        judgedBy: "rules",
        agentId: null,
        fingerprint: "x",
        noticeId: null,
        role: null,
        candidates: [],
        size: "large",
        triagedAt: new Date(),
      });
      await change(ben, { sizes: ["small"] });
      const offered = await assigned.choices("web-shop", issue);
      expect(offered.agents.map(({ agent }) => agent.id)).toEqual([
        ada.id,
        ben.id,
      ]);
      expect(offered.agents.map(({ free }) => free)).toEqual([false, true]);
      expect(offered.agents[1]?.warnings).toEqual([
        `${ben.name} does not usually take large issues, and #${String(issue)} is large.`,
      ]);
      // With the warning, they can be chosen all the same.
      await assigned.choose("web-shop", issue, ben.id);
      await setup.enqueue(issue);
      await setup.ranAs([
        [busy, ada],
        [issue, ben],
      ]);
      await change(ben, { enabled: false });
      expect(
        (await assigned.choices("web-shop", issue)).agents[1]?.cannot,
      ).toBe(`${ben.name} is paused.`);
      await setup.queue().stop();
    },
  ],
  [
    "refuses a reviewer, another Floor's Agent, one who is paused, and an issue that is not the Owner's",
    async (setup) => {
      const { ada, ben, reviewer, elsewhere, assigned, change } = setup;
      const issue = setup.open(["needs-work"]);
      for (const id of [reviewer.id, elsewhere.id, "nobody"]) {
        await expect(
          assigned.choose("web-shop", issue, id),
        ).rejects.toMatchObject({ code: "agent_refused" });
      }
      await change(ben, { enabled: false });
      await expect(
        assigned.choose("web-shop", issue, ben.id),
      ).rejects.toMatchObject({ code: "agent_refused" });
      const stranger = setup.open(["needs-work"], "sam");
      await expect(
        assigned.choose("web-shop", stranger, ada.id),
      ).rejects.toMatchObject({
        code: "issue_refused",
        message: expect.stringContaining("Request Inbox") as string,
      });
      // Started from its summary, never by choosing alone (FR-808).
      const fresh = setup.open([]);
      await expect(
        assigned.choose("web-shop", fresh, ada.id),
      ).rejects.toMatchObject({ code: "issue_refused" });
      await setup.github.repository(shop).closeIssue(issue);
      await expect(
        assigned.choose("web-shop", issue, ada.id),
      ).rejects.toMatchObject({ code: "issue_refused" });
      expect(await setup.stores.assignedAgents.list("web-shop")).toEqual([]);
      expect(await setup.choices()).toEqual([]);
      await setup.queue().stop();
    },
  ],
];

describe("Assigned Agents, in memory", () => {
  it.each(cases)("%s", async (_name, run) => {
    const stores = memoryStores();
    await run(
      await setUp(
        stores,
        memoryWorkQueueStore(stores.floors),
        createEventBus({ store: memoryEventStore() }),
      ),
    );
  });
});

describe("Assigned Agents, in Postgres 18", () => {
  for (const [name, run] of cases) {
    postgresTest(name, { timeout: 120_000 }, async ({ database }) => {
      await run(
        await setUp(
          databaseStores(database.db),
          databaseWorkQueueStore(database.db),
          createEventBus({ store: databaseEventStore(database.db) }),
        ),
      );
    });
  }
});
