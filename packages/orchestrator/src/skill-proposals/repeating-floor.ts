import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import type { EventBus, OfficeEvent } from "@ai-office/events";
import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import {
  proposedSkillFolder,
  type FloorSettings,
  type SkillProposal,
} from "@ai-office/shared";

import type { AgentRecord } from "../agents/store.ts";
import { createCorrectionRuns } from "../corrections/weekly-run.ts";
import { createFloors } from "../floors/floors.ts";
import { createFakeModel, type FakeModel } from "../models/fake-model.ts";
import { createNotices, type Notices } from "../notices/notices.ts";
import { createOfficeSettings } from "../office/settings.ts";
import {
  createPaidFeatures,
  type PaidFeatures,
} from "../paid-features/paid-features.ts";
import {
  gitBackedGitHub,
  gitIn,
  mergeOnRemote,
} from "../sandbox/git-backed-github.ts";
import { createFloorSkills, type FloorSkills } from "../skills/floor.ts";
import type { OfficeStores } from "../stores.ts";
import { createSkillProposals, type SkillProposals } from "./proposals.ts";
import { createSkillProposalRuns } from "./run.ts";

// A Floor whose Agents repeat themselves, for the Skill Proposal tests: the
// weekly run with a fake Model for its Manager, the Paid Feature on, and a
// local bare repository standing in for GitHub's remote. Its clock starts
// on a Friday; the run comes round on Mondays at 09:00 in London.

const exec = promisify(execFile);
export const webShop = "adrianeyre/web-shop";
const friday = new Date("2027-01-01T12:00:00.000Z");
export const day = 24 * 60 * 60 * 1000;

/** A `SKILL.md` as the Model would write it. */
export const skillText = (
  name: string,
  steps = "1. Run `pnpm db:reset`.\n2. Run `pnpm db:seed --orders`.",
  description = "Seeds the test database before a test that reads orders.",
): string =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n${steps}\n`;

/** One group of the Model's answer. */
export const repeated = (
  issues: readonly number[],
  name: string,
  content = skillText(name),
): string =>
  [
    `<repeated issues="${issues.join(", ")}">`,
    `<skill name="${name}">`,
    content.trimEnd(),
    "</skill>",
    "</repeated>",
  ].join("\n");

export interface RepeatingFloor {
  readonly stores: OfficeStores;
  readonly bus: EventBus;
  readonly model: FakeModel;
  readonly manager: AgentRecord;
  readonly fake: FakeGitHub;
  readonly remote: string;
  readonly paid: PaidFeatures;
  readonly skills: FloorSkills;
  readonly proposals: SkillProposals;
  readonly notices: Notices;
  readonly clock: { at: number };
  /** The tokens the Gateway counts for the Manager. */
  readonly usage: { tokens: number };
  readonly events: OfficeEvent[];
  settings(changes: Partial<FloorSettings>): Promise<void>;
  /** An issue is worked: a Handoff, its Agent's commands, and its merge. */
  works(
    issue: number,
    options?: {
      readonly handoff?: string;
      readonly commands?: readonly string[];
      readonly sha?: string;
    },
  ): Promise<void>;
  /** A week goes by, and the run comes round. */
  week(): Promise<void>;
  waiting(): Promise<readonly SkillProposal[]>;
  /** Commits a Skill on the default branch, reviewed by the Owner or not. */
  hasSkill(name: string, content: string, reviewed?: boolean): Promise<void>;
  /** Merges a pull request on GitHub, as `actor`. */
  merges(pullRequest: number, actor: string): Promise<void>;
  ofType<Type extends OfficeEvent["type"]>(
    type: Type,
  ): Extract<OfficeEvent, { type: Type }>[];
  close(): Promise<void>;
}

export async function repeatingFloor(
  stores: OfficeStores,
  makeBus: (now: () => Date) => EventBus,
): Promise<RepeatingFloor> {
  const clock = { at: friday.getTime() };
  const now = () => new Date(clock.at);
  const bus = makeBus(now);
  const root = await mkdtemp(join(tmpdir(), "ai-office-skill-proposals-"));
  const remote = join(root, "web-shop.git");
  const seed = join(root, "seed");
  await exec("git", ["init", "--quiet", "--bare", "-b", "main", remote]);
  await exec("git", ["init", "--quiet", "-b", "main", seed]);
  const commit = async (path: string, content: string) => {
    await mkdir(dirname(join(seed, path)), { recursive: true });
    await writeFile(join(seed, path), content);
    await gitIn(seed, "add", "-A");
    await gitIn(seed, "commit", "--quiet", "-m", `chore: write ${path}`);
    await gitIn(seed, "push", "--quiet", remote, "main");
  };
  await commit("README.md", "# Web shop\n");

  const fake = createFakeGitHub();
  fake.installRepository(webShop);
  const github = gitBackedGitHub(fake, remote);
  // The remote is copied to the fake as it changes, so that what only reads
  // the default branch need not run Git.
  const catchUp = () => github.repository(webShop).getBranch("main");
  await catchUp();
  await createFloors({
    store: stores.floors,
    github: fake,
    events: bus,
    now,
  }).add(webShop);
  const manager = (await stores.agents.list("web-shop")).find(
    ({ role }) => role === "manager",
  );
  if (manager === undefined) {
    throw new Error("The Floor has no Manager.");
  }
  await stores.agents.update({ ...manager, modelOverride: "claude-opus-5-6" });
  const events: OfficeEvent[] = [];
  bus.subscribe(({ event }) => {
    events.push(event);
  });
  const onError = (error: unknown) => {
    throw error;
  };
  const notices = createNotices({ store: stores.notices, events: bus, now });
  const paid = createPaidFeatures({
    store: stores.paidFeatures,
    notices,
    events: bus,
    timeZone: () => Promise.resolve("Europe/London"),
    usdPer: () => Promise.resolve(1),
    publicUrl: "https://office.example",
    now,
  });
  paid.register("skill_proposals", {});
  await paid.set("skill_proposals", {
    enabled: true,
    limit: { unit: "tokens", tokens: 1_000_000 },
  });
  const skills = createFloorSkills({
    floors: stores.floors,
    library: stores.skills,
    toggles: stores.floorSkills,
    reviews: stores.repositorySkillReviews,
    events: bus,
    github: fake,
    now,
  });
  const office = createOfficeSettings({
    store: stores.office,
    floors: stores.floors,
    events: bus,
  });
  const proposals = createSkillProposals({
    floors: stores.floors,
    agents: stores.agents,
    store: stores.skillProposals,
    events: bus,
    github,
    gitIdentity: (floorId) => office.floorGitIdentity(floorId),
    scratchDir: root,
    pushUrl: () => remote,
    now,
  });
  const model = createFakeModel();
  const usage = { tokens: 0 };
  const shared = {
    agents: stores.agents,
    models: model,
    notices,
    events: bus,
    officeTokenCap: () => Promise.resolve(5_000_000),
    tokensUsed: () => Promise.resolve(usage.tokens),
    now,
    onError,
  };
  const runs = createCorrectionRuns({
    ...shared,
    store: stores.corrections,
    floors: stores.floors,
    proposals: {
      propose: () => Promise.resolve(undefined),
      list: () => Promise.resolve({ proposals: [] }),
    },
    guidelines: { approved: () => Promise.resolve([]) },
    timeZone: () => Promise.resolve("Europe/London"),
    skillProposals: createSkillProposalRuns({
      ...shared,
      store: stores.skillProposals,
      paidFeatures: paid,
      reviews: stores.reviews,
      mergeWatch: stores.mergeWatch,
      skills,
      github: fake,
      publicUrl: "https://office.example/",
    }),
  });
  const floor: RepeatingFloor = {
    stores,
    bus,
    model,
    manager,
    fake,
    remote,
    paid,
    skills,
    proposals,
    notices,
    clock,
    usage,
    events,
    async settings(changes) {
      await stores.floors.update("web-shop", changes);
    },
    async works(issue, options = {}) {
      const commands = options.commands ?? [
        "pnpm db:reset",
        "pnpm db:seed --orders",
      ];
      await stores.reviews.recordHandoff({
        floorId: "web-shop",
        issue,
        stage: "needs-review",
        fromAgentId: manager.id,
        summary: {
          changed:
            options.handoff ??
            "The order totals. The test database had to be seeded first.",
          check: "The totals.",
          risks: "None.",
        },
        createdAt: now(),
      });
      for (const args of commands) {
        await bus.publish({
          type: "sandbox.tool_call",
          version: 1,
          floorId: "web-shop",
          agentId: manager.id,
          issue,
          sandboxId: `sandbox-${String(issue)}`,
          name: "Bash",
          args,
        });
      }
      await bus.publish({
        type: "pull_request.merged",
        version: 1,
        floorId: "web-shop",
        issue,
        pullRequest: issue + 100,
        url: `https://github.com/${webShop}/pull/${String(issue + 100)}`,
        sha: options.sha ?? issue.toString(16).padStart(40, "a"),
        by: "app",
      });
      clock.at += 60_000;
    },
    async week() {
      clock.at += 7 * day;
      await runs.runDue();
      // What is merged next is merged after the run.
      clock.at += 60_000;
    },
    waiting: async () => (await proposals.list("web-shop")).proposals,
    async hasSkill(name, content, reviewed = true) {
      const folder = `${proposedSkillFolder}/${name}`;
      await gitIn(seed, "pull", "--quiet", remote, "main");
      await commit(`${folder}/SKILL.md`, content);
      await catchUp();
      if (reviewed) {
        const { digest } = await skills.repositorySkill("web-shop", folder);
        await skills.reviewRepositorySkill("web-shop", folder, digest);
      }
    },
    async merges(pullRequest, actor) {
      await mergeOnRemote(fake, remote, webShop, pullRequest, { actor });
    },
    ofType: <Type extends OfficeEvent["type"]>(type: Type) =>
      events.filter(
        (event): event is Extract<OfficeEvent, { type: Type }> =>
          event.type === type,
      ),
    close: () => rm(root, { recursive: true, force: true }),
  };
  await floor.settings({ skillProposals: true });
  // The first look only plans the run.
  await runs.runDue();
  return floor;
}
