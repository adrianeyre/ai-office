import { createFakeGitHub } from "@ai-office/github/testing";
import { verificationIssueTitle, verifySkillPath } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import type { AgentRecord } from "../agents/store.ts";
import type { FloorRecord } from "../floors/store.ts";
import type { RequestInput, CheckedRequest } from "../manager/requests.ts";
import {
  approve,
  labelsOf,
  repository,
  scenario,
  type Scenario,
} from "../work/scenario.ts";
import {
  createVerificationSkill,
  verificationIssue,
} from "./verification-skill.ts";

// `/verification-skill` (Proofs, Plan Checks and Sweeps PRD, FR-149 and
// FR-150): it files one issue, "Add a Verification Skill", started as a
// Batch whose coder writes `.agents/skills/verify/SKILL.md`; a Skill that
// looks like it holds a secret is never pushed, and its pull request
// always comes to the Owner.

type BatchInput = RequestInput<Extract<CheckedRequest, { decision: "batch" }>>;

const floor = {
  id: "web-shop",
  name: "web-shop",
  repository,
  defaultBranch: "main",
} as FloorRecord;
const manager = { id: "manager-1", name: "Mo" } as AgentRecord;

describe("running /verification-skill", () => {
  const run = async (files: Record<string, string> = {}) => {
    const github = createFakeGitHub();
    github.installRepository(repository);
    if (Object.keys(files).length > 0) {
      github.pushCommit(repository, "main", { files });
    }
    const batches: BatchInput[] = [];
    const verification = createVerificationSkill({
      github,
      requests: {
        workRoles: () =>
          Promise.resolve([
            {
              id: "reviewer",
              name: "Reviewer",
              description: "Reviews.",
              agents: 2,
            },
            { id: "coder", name: "Coder", description: "Codes.", agents: 1 },
          ]),
        batch: (input) => {
          batches.push(input);
          return Promise.resolve({ batchId: 1, filed: [7] });
        },
      },
    });
    await verification({
      floor,
      manager,
      message: { id: 3, text: "/verification-skill" },
      say: () => Promise.resolve(),
      signal: new AbortController().signal,
    });
    return batches;
  };

  it("files one issue, Add a Verification Skill, and starts it as a Batch for the coder", async () => {
    const [batch, ...others] = await run();
    expect(others).toEqual([]);
    expect(batch?.chosen).toBe(true);
    expect(batch?.recurring).toBeUndefined();
    expect(batch?.decision.issues).toEqual([
      expect.objectContaining({
        title: verificationIssueTitle,
        files: [verifySkillPath],
        role: "Coder",
      }),
    ]);
    expect(batch?.decision.resolved).toMatchObject([
      { kind: "library", role: { id: "coder" } },
    ]);
    expect(batch?.decision.issues[0]?.body).toContain(
      `Add the repository's \`verify\` Skill at \`${verifySkillPath}\`.`,
    );
    expect(batch?.decision.issues[0]?.acceptanceCriteria).toContain(
      "It names the environment variables to set for signing in, and never their values.",
    );
  });

  it("updates the repository's verify Skill rather than adding another when it has one", async () => {
    const [batch] = await run({
      [verifySkillPath]: "---\nname: verify\ndescription: Check it.\n---\n",
    });
    expect(batch?.decision.issues[0]?.body).toContain(
      "update it, keeping what still holds, rather than adding another",
    );
    expect(verificationIssue(true).acceptanceCriteria[0]).toContain(
      "is updated",
    );
  });
});

let setup: Scenario | undefined;

afterEach(async () => {
  await setup?.close();
  setup = undefined;
});

const verifySkill = [
  "---",
  "name: verify",
  "description: Start the web shop and check it works.",
  "---",
  "",
  "1. Run `pnpm install`, then `pnpm dev`.",
  "2. Sign in as the email in `SHOP_TEST_EMAIL` with the password in `SHOP_TEST_PASSWORD`.",
  "3. Add a sku to the basket: the basket shows one item.",
  "",
].join("\n");

describe("the coder writing the verify Skill", () => {
  it("opens a pull request adding it, which comes to the Owner even on a Floor that merges automatically", async () => {
    setup = await scenario({
      mergePolicy: "auto_merge",
      coderFiles: { [verifySkillPath]: verifySkill },
      ci: [{ conclusion: "success" }],
    });
    setup.model.answer(setup.grace.id, approve());
    setup.model.answer(setup.quinta.id, approve());
    await setup.run();

    const pullRequest = await setup.fake
      .repository(repository)
      .getPullRequest(2);
    const files = await setup.fake
      .repository(repository)
      .listPullRequestFiles(2);
    expect(files.map(({ path }) => path)).toContain(verifySkillPath);
    // Never merged by AI Office: it changes what later Agents read.
    expect(pullRequest.merged).toBe(false);
    expect(await labelsOf(setup, 1)).toContain("ready-to-merge");
    expect(
      (await setup.notices.open()).map(({ kind, title }) => [kind, title]),
    ).toContainEqual([
      "action",
      "PR #2 awaiting your approval: not merged automatically, as it changes what later Agents read as memory, Skills or instructions.",
    ]);
  });

  it("pushes nothing when the Skill looks like it holds a secret's value", async () => {
    setup = await scenario({
      coderFiles: {
        [verifySkillPath]: verifySkill.replace(
          "with the password in `SHOP_TEST_PASSWORD`",
          "with password: Sup3rS3cretPassw0rdValue1234",
        ),
      },
    });
    await setup.run();
    // No pull request, and the Skill is nowhere on GitHub.
    const client = setup.fake.repository(repository);
    expect(await client.listPullRequests({ state: "all" })).toEqual([]);
    for (const { name } of await client.listBranches("")) {
      expect(
        await client
          .getFileContent(verifySkillPath, name)
          .catch(() => undefined),
      ).toBeUndefined();
    }
    expect(
      (await setup.events())
        .flatMap((event) =>
          "reason" in event && typeof event.reason === "string"
            ? [event.reason]
            : [],
        )
        .join("\n"),
    ).toContain(`${verifySkillPath} looks like it holds a secret (line 7)`);
  });
});
