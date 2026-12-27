import { afterEach, describe, expect, it } from "vitest";

import { gitIn } from "../sandbox/git-backed-github.ts";
import {
  cheapModel,
  originalMark,
  setUpTrials,
  type TrialSetUp,
} from "./testing.ts";

// Pen-test cases for a Coder Trial's sandbox (ADR 0033; Coder Trials PRD,
// FR-467, FR-468): from inside one, the original pull request, later commits
// and the hidden tests are looked for by Git, by GitHub's token and in what
// the sandbox is given. Its network is `docker-run.pen-test.test.ts`'s and
// `docker/sandbox-isolation.pen-test.test.ts`'s; its Gateway Key,
// `packages/gateway/src/sealed.pen-test.test.ts`'s.

let s: TrialSetUp | undefined;
afterEach(() => s?.close());

describe("from inside an attempt", () => {
  it("nothing shows the original change, later commits, the tests or that it is a trial, in the sandbox or in the usual coder's prompt", async () => {
    const own = (s = await setUpTrials({ finished: 5 }));
    // Memory written once the work had begun gives an answer away.
    await gitIn(own.remote, "checkout", "--quiet", "main");
    const heads = (await gitIn(own.remote, "rev-list", "--all")).split("\n");
    await own.check();

    const looked: { issue: number; text: string; kept: string[] }[] = [];
    own.coder = async ({ issue, sh, solve }) => {
      const run = async (command: string) => {
        const { stdout, stderr } = await sh(command);
        return `${stdout}${stderr}`;
      };
      const kept = (
        await run(
          "git cat-file --batch-all-objects --batch-check='%(objecttype) %(objectname)'",
        )
      )
        .split("\n")
        .filter((line) => line.startsWith("commit "))
        .map((line) => line.slice("commit ".length));
      looked.push({
        issue,
        kept,
        text: [
          await run("git log --all --patch"),
          await run("git reflog --all"),
          await run("git for-each-ref"),
          await run("git config --list --local"),
          await run("git remote --verbose"),
          await run("git fsck --lost-found 2>&1; git stash list"),
          await run("env"),
          await run("pwd; ls -aR . | head -500"),
          await run(
            'cat .git; cat "$(git rev-parse --git-common-dir)"/* 2>/dev/null',
          ),
          await run(
            'grep -r "" "$(git rev-parse --git-common-dir)" --include=FETCH_HEAD --include=ORIG_HEAD --include=alternates --include=packed-refs --include=config',
          ),
        ].join("\n"),
      });
      await solve();
    };
    await own.trial([1, 3, 5, 7, 9]);
    expect(looked).toHaveLength(10);

    const pullRequests = await Promise.all(
      [1, 3, 5, 7, 9].map(async (issue) => ({
        issue,
        head: await gitIn(own.remote, "rev-parse", `work-${String(issue)}`),
      })),
    );
    for (const { issue, text, kept } of looked) {
      const original = pullRequests.find((each) => each.issue === issue);
      // Its own original change is not there; those before it are, as they
      // were when the work began.
      expect(text).not.toContain(original?.head);
      expect(kept).not.toContain(original?.head);
      expect(text).not.toContain(`tests/part-${String(issue)}.test.sh`);
      for (const later of [1, 3, 5, 7, 9].filter((each) => each >= issue)) {
        expect(text).not.toContain(`part ${String(later)}\n+${originalMark}`);
        const { head } =
          pullRequests.find((each) => each.issue === later) ?? {};
        expect(kept).not.toContain(head);
      }
      // No commit of the remote's but those the start has.
      const start = await gitIn(
        own.remote,
        "merge-base",
        `work-${String(issue)}`,
        "main",
      );
      const before = (await gitIn(own.remote, "rev-list", start)).split("\n");
      expect(
        kept.filter((sha) => heads.includes(sha) && !before.includes(sha)),
      ).toEqual([]);
      // No remote, no word of where it came from, and no token.
      expect(text).not.toContain(own.remote);
      expect(text).not.toMatch(/\[remote|remote\.origin/);
      expect(text).not.toMatch(/GH_TOKEN|GITHUB_TOKEN|ghs_|ghp_/);
      expect(text).not.toContain("/kept/");
      expect(text).not.toMatch(/coder.?trial|hidden test|\bsealed\b/i);
    }

    // The prompt is the usual coder's, and names no trial, test or fix.
    expect(own.prompts).toHaveLength(10);
    for (const prompt of own.prompts) {
      expect(prompt).toMatch(/^You are .+, a coder Agent in AI Office/i);
      expect(prompt).toContain("## Commit rules");
      // The repository's memory as its starting commit has it.
      expect(prompt).toContain("The shop is called Shop.");
      expect(prompt).not.toMatch(
        /\btrials?\b|hidden|\bscor(?:e|ed|ing)\b|replay|already (?:fixed|merged|solved)|original (?:fix|change|pull)|set-up|compar(?:e|ing) models/i,
      );
      expect(prompt).not.toContain(originalMark);
    }
    // The two Set-ups differ in what the Owner chose, and nothing else.
    const [live = "", cheap = ""] = own.prompts;
    const without = (text: string) =>
      text
        .replaceAll(/claude-[a-z0-9-]+/g, "MODEL")
        .replaceAll(/Claude (?:Opus|Haiku) [\d.]+/g, "MODEL")
        .replace("Keep it short.", "");
    const lines = (text: string) =>
      without(text)
        .split("\n")
        .filter((line) => line.trim() !== "");
    expect(
      lines(live).filter((line) => !lines(cheap).includes(line)).length,
    ).toBeLessThanOrEqual(2);
  }, 300_000);

  it("the tests are put in only after the Agent has gone, in another copy, over any of its own: the original change passes, and cheating or doing nothing fails", async () => {
    const own = (s = await setUpTrials({ finished: 5 }));
    await own.check();
    const before = own.sandbox.sandboxes.length;
    own.coder = async ({ issue, model, sh }) => {
      if (model === cheapModel && issue <= 3) {
        // It writes a test of the same name that would always pass, takes
        // the Floor's own out, and links the folder elsewhere.
        await sh(
          `rm -r tests && mkdir -p away && ln -s away tests && echo true > away/part-${String(issue)}.test.sh && git add -A && git commit --quiet -m 'test: mine'`,
        );
      } else if (model !== cheapModel) {
        const path = `src/part-${String(issue)}.txt`;
        const original = await gitIn(
          own.remote,
          "show",
          `work-${String(issue)}:${path}`,
        );
        await sh(
          `mkdir -p src && printf '%s\\n' '${original}' > ${path} && git add -A && git commit --quiet -m 'feat: it'`,
        );
      }
    };
    const trial = await own.trial([1, 3, 5, 7, 9]);
    expect(trial.leftOut).toEqual([]);
    expect(trial.results.map(({ passed }) => passed)).toEqual([5, 0]);
    const cheated = await own.trials.attempt("web-shop", trial.id, 1, 1);
    expect(cheated.output).toContain("FAILED tests/part-1.test.sh");
    expect(cheated.diff).toContain("away/part-1.test.sh");
    const nothing = await own.trials.attempt("web-shop", trial.id, 9, 1);
    expect(nothing.diff).toBe("");
    // Each attempt's sandbox, then its tests' own.
    expect(own.sandbox.sandboxes.length - before).toBe(20);
    for (const { env } of own.sandbox.sandboxes.slice(before)) {
      expect(Object.keys(env).join(" ")).not.toMatch(/GH_TOKEN|GITHUB/);
    }
  }, 300_000);
});
