import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
} from "@ai-office/events";
import { describe, expect, it } from "vitest";

import { gitIn } from "../sandbox/git-backed-github.ts";
import { databaseStores, memoryStores } from "../stores.ts";
import {
  day,
  repeated,
  repeatingFloor,
  skillText,
  type RepeatingFloor,
} from "./repeating-floor.ts";

// Skill Proposals end to end (their PRD, §5), with a fake Model for the
// Manager and a local bare repository standing in for GitHub's remote: the
// five scenarios, what is read, when the run is skipped, and its own Token
// Cap. Every case runs in memory and in Postgres 18.

const seeds = [12, 19, 27];

const worksAll = async (floor: RepeatingFloor, issues = seeds) => {
  for (const issue of issues) {
    await floor.works(issue);
  }
};

const notices = async (floor: RepeatingFloor) =>
  (await floor.notices.open({ floorId: "web-shop" })).map(
    ({ kind, title }) => `${kind}: ${title}`,
  );

const cases: [string, (floor: RepeatingFloor) => Promise<void>][] = [
  [
    "1. proposes the Skill for the same steps on #12, #19 and #27, which the Owner opens, merges and reviews before an Agent gets it",
    async (floor) => {
      const { model, manager, proposals, skills, remote } = floor;
      await worksAll(floor);
      await floor.works(30, { commands: ["pnpm build"] });
      model.answer(manager.id, repeated(seeds, "seed-database"));
      await floor.week();

      // The Manager was asked once, as the Paid Feature.
      const [asked, ...more] = model.requestsOf(manager.id);
      expect(more).toEqual([]);
      expect(asked?.paidFeature).toBe("skill_proposals");
      expect(asked?.messages[0]?.content).toContain("$ pnpm db:seed --orders");
      expect(asked?.messages[0]?.content).toContain(
        "The test database had to be seeded first.",
      );

      const [proposal, ...others] = await floor.waiting();
      expect(others).toEqual([]);
      expect(proposal).toMatchObject({
        name: "seed-database",
        path: ".agents/skills/seed-database/SKILL.md",
        content: skillText("seed-database"),
        before: null,
        issues: seeds.map((number) => ({
          number,
          url: `https://github.com/adrianeyre/web-shop/issues/${String(number)}`,
        })),
      });
      expect(await notices(floor)).toEqual([
        "info: web-shop: a proposed Skill, seed-database, waits for you, from the same steps on 3 issues",
      ]);
      expect(floor.ofType("skill_proposal.proposed")).toEqual([
        {
          type: "skill_proposal.proposed",
          version: 1,
          floorId: "web-shop",
          agentId: manager.id,
          name: "seed-database",
          new: true,
          issues: seeds,
        },
      ]);
      expect(floor.ofType("skill_proposal.run_finished")).toMatchObject([
        { issues: 4, proposed: true, dropped: 0 },
      ]);

      // Opened: that one file, on a branch of its own from the default one.
      const id = proposal?.id ?? 0;
      const opened = await proposals.open("web-shop", id);
      expect(opened.proposals).toEqual([]);
      const branch = `ai-office/skill-seed-database-${String(id)}`;
      expect(
        await gitIn(remote, "diff", "--name-only", `main...${branch}`),
      ).toBe(".agents/skills/seed-database/SKILL.md");
      const pull = await floor.fake
        .repository("adrianeyre/web-shop")
        .getPullRequest(opened.pullRequest.number);
      expect(pull).toMatchObject({
        title: "docs(skills): add the seed-database Skill",
        head: { name: branch },
        base: "main",
        state: "open",
      });
      expect(pull.body).toContain("- #12\n- #19\n- #27");
      expect(pull.body).not.toMatch(/\b(?:closes|fixes|resolves) #/i);
      expect(floor.ofType("skill_proposal.opened")).toMatchObject([
        { name: "seed-database", pullRequest: opened.pullRequest.number },
      ]);

      // Nobody gets it while it is open, nor once merged, until reviewed.
      const given = async () =>
        (await skills.available("web-shop")).skills.some(
          ({ name }) => name === "seed-database",
        );
      expect(await given()).toBe(false);
      await floor.merges(opened.pullRequest.number, "adrianeyre");
      expect(await given()).toBe(false);
      const [awaiting] = (await skills.list("web-shop")).awaitingReview;
      expect(awaiting?.name).toBe("seed-database");
      await skills.reviewRepositorySkill(
        "web-shop",
        awaiting?.folder ?? "",
        awaiting?.digest ?? "",
      );
      expect(await given()).toBe(true);

      // Its text is in no event.
      expect(JSON.stringify(floor.events)).not.toContain("db:reset`");
    },
  ],
  [
    "2. proposes nothing for steps on two issues only",
    async (floor) => {
      await worksAll(floor, [12, 19]);
      // Fewer than three merged: the Model is not even asked.
      await floor.week();
      expect(floor.model.requests).toEqual([]);
      await floor.works(27, { commands: ["pnpm build"] });
      floor.model.answer(floor.manager.id, repeated([12, 19], "seed-database"));
      await floor.week();
      expect(await floor.waiting()).toEqual([]);
      expect(floor.ofType("skill_proposal.run_finished")).toMatchObject([
        { issues: 2, proposed: false },
        { issues: 3, proposed: false },
      ]);
      expect(await notices(floor)).toEqual([]);
    },
  ],
  [
    "3. proposes a change to the repository's verify, not a second Skill",
    async (floor) => {
      const { model, manager, remote } = floor;
      const verify = skillText("verify", "1. Run `pnpm test`.", "Checks it.");
      const changed = skillText(
        "verify",
        "1. Run `pnpm db:seed --orders`.\n2. Run `pnpm test`.",
        "Checks it.",
      );
      await floor.hasSkill("verify", verify);
      await worksAll(floor);
      model.answer(
        manager.id,
        [
          repeated(seeds, "verify", changed),
          repeated(seeds, "seed-database"),
        ].join("\n"),
      );
      await floor.week();
      expect(model.requests[0]?.messages[0]?.content).toContain(
        "1. Run `pnpm test`.",
      );
      const waiting = await floor.waiting();
      // At most one a run.
      expect(waiting).toMatchObject([
        { name: "verify", before: verify, content: changed },
      ]);
      expect(floor.ofType("skill_proposal.proposed")).toMatchObject([
        { name: "verify", new: false },
      ]);
      const { pullRequest } = await floor.proposals.open(
        "web-shop",
        waiting[0]?.id ?? 0,
      );
      const { head, title } = await floor.fake
        .repository("adrianeyre/web-shop")
        .getPullRequest(pullRequest.number);
      expect(title).toBe("docs(skills): change the verify Skill");
      expect(
        await gitIn(remote, "diff", "--name-only", `main...${head.name}`),
      ).toBe(".agents/skills/verify/SKILL.md");
    },
  ],
  [
    "4. never proposes a rejected one from the same issues again, by its name or another",
    async (floor) => {
      const { model, manager, proposals } = floor;
      await worksAll(floor);
      model.answer(manager.id, repeated(seeds, "seed-database"));
      await floor.week();
      const [proposal] = await floor.waiting();
      const id = proposal?.id ?? 0;
      expect(await proposals.reject("web-shop", id)).toEqual({ proposals: [] });
      expect(floor.ofType("skill_proposal.rejected")).toMatchObject([
        { name: "seed-database", issues: seeds },
      ]);
      // It is settled once.
      await expect(proposals.open("web-shop", id)).rejects.toMatchObject({
        code: "settled",
      });
      await expect(proposals.reject("web-shop", 999)).rejects.toMatchObject({
        code: "not_found",
      });

      await floor.works(31);
      model.answer(
        manager.id,
        [
          repeated([...seeds, 31], "seed-database"),
          repeated(seeds, "prepare-database"),
        ].join("\n"),
      );
      await floor.week();
      expect(await floor.waiting()).toEqual([]);

      // Three new ones do count.
      await worksAll(floor, [32, 33]);
      model.answer(
        manager.id,
        repeated([...seeds, 31, 32, 33], "seed-database"),
      );
      await floor.week();
      expect(
        (await floor.waiting()).map(({ issues }) =>
          issues.map(({ number }) => number),
        ),
      ).toEqual([[31, 32, 33]]);
    },
  ],
  [
    "5. looks at Corrections only while the Floor's switch or the Paid Feature is off",
    async (floor) => {
      await worksAll(floor);
      await floor.settings({ skillProposals: false });
      await floor.week();
      await floor.settings({ skillProposals: true });
      await floor.paid.turnAllOff();
      await floor.week();
      expect(floor.model.requests).toEqual([]);
      expect(
        floor.events.filter(({ type }) => type.startsWith("skill_proposal.")),
      ).toEqual([]);
      // The Corrections part ran both weeks, as before.
      expect(floor.ofType("corrections.run_skipped")).toHaveLength(2);
    },
  ],
  [
    "runs with Learn from Corrections off, which has its own switch",
    async (floor) => {
      await floor.settings({ learnFromCorrections: false });
      await worksAll(floor);
      floor.model.answer(floor.manager.id, repeated(seeds, "seed-database"));
      await floor.week();
      expect(await floor.waiting()).toHaveLength(1);
      expect(floor.ofType("corrections.run_skipped")).toEqual([]);
    },
  ],
  [
    "leaves out an issue whose merge was reverted, and one merged over 90 days ago",
    async (floor) => {
      const { model, manager, stores, fake } = floor;
      await floor.works(5);
      floor.clock.at += 90 * day;
      await worksAll(floor, [12, 19, 27, 30, 31, 32]);
      // By Merge Watch.
      const broke = await stores.mergeWatch.addBreak({
        floorId: "web-shop",
        branch: "main",
        checks: [],
        brokenAt: new Date(floor.clock.at),
      });
      await stores.mergeWatch.updateBreak(broke.id, {
        choice: "revert",
        revert: {
          status: "merged",
          number: 150,
          reverts: 112,
          branch: "ai-office/revert-112",
          sha: "b".repeat(40),
          url: "https://github.com/adrianeyre/web-shop/pull/150",
        },
        blamedIssues: [12],
      });
      // By `git revert`, and by GitHub's button.
      for (const message of [
        `Revert "Totals"\n\nThis reverts commit ${(19).toString(16).padStart(40, "a")}.`,
        'Revert "Basket"\n\nReverts adrianeyre/web-shop#127',
      ]) {
        fake.pushCommit("adrianeyre/web-shop", "main", {
          message,
          authoredAt: new Date(floor.clock.at),
        });
      }
      model.answer(manager.id, repeated(seeds, "seed-database"));
      await floor.week();
      const shown = [
        ...(model.requests[0]?.messages[0]?.content ?? "").matchAll(
          /<merged-issue number="(\d+)">/g,
        ),
      ].map(([, number]) => Number(number));
      expect(shown).toEqual([32, 31, 30]);
      expect(await floor.waiting()).toEqual([]);
    },
  ],
  [
    "never takes the place of a Skill it may not change, and proposes the next that repeats",
    async (floor) => {
      await floor.hasSkill("deploy", skillText("deploy"), false);
      await worksAll(floor);
      await floor.works(28);
      floor.model.answer(
        floor.manager.id,
        [
          repeated([...seeds, 28], "deploy", skillText("deploy", "Differs.")),
          repeated(seeds, "seed-database"),
        ].join("\n"),
      );
      await floor.week();
      expect((await floor.waiting()).map(({ name }) => name)).toEqual([
        "seed-database",
      ]);
      expect(floor.ofType("skill_proposal.run_finished")).toMatchObject([
        { proposed: true, dropped: 1 },
      ]);
    },
  ],
  [
    "is skipped, as an event, with nothing merged since, a paused Manager or the monthly limit reached",
    async (floor) => {
      const { model, manager, stores } = floor;
      const reasons = () =>
        floor.ofType("skill_proposal.run_skipped").map(({ reason }) => reason);
      await floor.week();
      expect(reasons()).toEqual(["nothing_new"]);
      await worksAll(floor);
      const current = (await stores.agents.list("web-shop")).find(
        ({ id }) => id === manager.id,
      );
      if (current === undefined) {
        throw new Error("The Floor has a Manager.");
      }
      await stores.agents.update({ ...current, enabled: false });
      await floor.week();
      await stores.agents.update({ ...current, enabled: true });
      model.answer(manager.id, "<nothing-repeats/>");
      await floor.week();
      // Read already, and nothing merged since.
      await floor.week();
      await floor.works(40);
      await floor.paid.count("skill_proposals", {
        at: new Date(floor.clock.at + 7 * day),
        tokens: 1_000_000,
        usd: 0,
      });
      await floor.week();
      expect(reasons()).toEqual([
        "nothing_new",
        "manager_paused",
        "nothing_new",
        "monthly_limit",
      ]);
      expect(model.requests).toHaveLength(1);
    },
  ],
  [
    "stops at its own Token Cap, and reads the same issues the next week",
    async (floor) => {
      const { model, manager, usage } = floor;
      await floor.settings({
        skillProposalsTokenCap: 50_000,
        correctionsTokenCap: 1,
      });
      await worksAll(floor);
      usage.tokens = 50_000;
      await floor.week();
      expect(model.requests).toEqual([]);
      expect(floor.ofType("skill_proposal.run_failed")).toMatchObject([
        { reason: "it reached its Token Cap of 50,000 tokens", tokens: 50_000 },
      ]);
      // The cap for Corrections, of one token, does not stop it.
      usage.tokens = 0;
      model.answer(manager.id, repeated(seeds, "seed-database"));
      await floor.week();
      expect(await floor.waiting()).toHaveLength(1);
      expect(model.requests[0]?.maxTokens).toBeLessThanOrEqual(8192);
    },
  ],
];

describe("Skill Proposals", () => {
  for (const [name, check] of cases) {
    it(`in memory ${name}`, async () => {
      const floor = await repeatingFloor(memoryStores(), (now) =>
        createEventBus({ store: memoryEventStore(), now }),
      );
      try {
        await check(floor);
      } finally {
        await floor.close();
      }
    });

    postgresTest(`in Postgres 18 ${name}`, async ({ database }) => {
      const floor = await repeatingFloor(databaseStores(database.db), (now) =>
        createEventBus({ store: databaseEventStore(database.db), now }),
      );
      try {
        await check(floor);
      } finally {
        await floor.close();
      }
    });
  }
});
