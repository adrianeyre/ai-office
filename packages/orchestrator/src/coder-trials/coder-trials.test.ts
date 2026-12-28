import {
  coderTrialErrorCodes,
  defaultCoderTrialTokens,
  floorErrorCodes,
} from "@ai-office/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  cheapModel,
  cheapSetup,
  liveModel,
  partFile,
  setUpTrials,
  type TrialSetUp,
} from "./testing.ts";

// Coder Trials (Coder Trials PRD, §5 and §7) over a real Git repository, in
// fake sandboxes with fake Models: the five scenarios, a restart, and what a
// trial leaves alone.

const open: TrialSetUp[] = [];
const setUp = async (...given: Parameters<typeof setUpTrials>) => {
  const made = await setUpTrials(...given);
  open.push(made);
  return made;
};
afterEach(async () => {
  await Promise.all(open.splice(0).map((each) => each.close()));
});
// Each runs real Git in many sandboxes, which a busy machine takes long over.
vi.setConfig({ testTimeout: 300_000 });

const numbers = async (s: TrialSetUp) =>
  (await s.trials.list("web-shop")).issues
    .filter(({ qualifies }) => qualifies)
    .map(({ issue }) => issue)
    .sort((a, b) => a - b);

const agentOf = async (s: TrialSetUp) => {
  const agent = (await s.stores.agents.list("web-shop")).find(
    ({ id }) => id === s.agentId,
  );
  if (agent === undefined) {
    throw new Error("The coder is on the Floor.");
  }
  return agent;
};

/** What every published event is, but the Agent's own changes. */
const typesOf = (s: TrialSetUp) => s.published.map(({ type }) => type);

const scenario1 = async (s: TrialSetUp) => {
  await s.check();
  const issues = await numbers(s);
  // The cheaper Model does all but one, for less.
  s.coder = async ({ issue, model, seal, solve, commit }) => {
    seal.record(1000, model === cheapModel ? 0.02 : 0.1);
    await (model === cheapModel && issue === issues[0]
      ? commit({ [partFile(issue)]: "wrong\n" })
      : solve());
  };
  const trial = await s.trial(issues);
  expect(trial).toMatchObject({
    status: "finished",
    reason: "",
    compared: 6,
    tooFew: true,
    tokensUsed: 12_000,
    leftOut: [],
    results: [
      { setup: 0, passed: 6, issues: 6, tokens: 6000 },
      { setup: 1, passed: 5, issues: 6, tokens: 6000 },
    ],
  });
  expect(trial.setups).toEqual([
    {
      aiProvider: "Claude",
      model: liveModel,
      instructions: "Keep it short.",
      skills: null,
      briefOutput: false,
    },
    { ...cheapSetup, briefOutput: false },
  ]);
  expect(trial.results[0]?.cost).toBeCloseTo(0.6);
  expect(trial.results[1]?.cost).toBeCloseTo(0.12);
  expect(trial.results[1]?.bySize).toEqual(
    [
      { size: "small", passed: 3, passedWithUnfair: 3, issues: 3 },
      { size: "large", passed: 2, passedWithUnfair: 2, issues: 3 },
    ].map((each) =>
      // Issue 1 is small: the first of the two Sizes in turn.
      each.size === "small"
        ? { ...each, passed: 2, passedWithUnfair: 2 }
        : { ...each, passed: 3, passedWithUnfair: 3 },
    ),
  );

  // For small issues only, as the Owner says; and back.
  const before = await agentOf(s);
  const used = await s.trials.use("web-shop", trial.id, {
    setup: 1,
    sizes: ["small"],
  });
  expect(used.use).toMatchObject({ setup: 1, sizes: ["small"] });
  const after = await agentOf(s);
  expect(after.setups).toEqual({ small: cheapSetup });
  expect(after.modelOverride).toBe(liveModel);
  await expect(
    s.trials.use("web-shop", trial.id, { setup: 1, sizes: null }),
  ).rejects.toMatchObject({ code: coderTrialErrorCodes.cannotUse });
  const back = await s.trials.putBack("web-shop", trial.id);
  expect(back.use?.putBackAt).not.toBeNull();
  expect((await agentOf(s)).setups).toEqual(before.setups ?? {});
  return trial;
};

describe("a Coder Trial", () => {
  it("scenario 1: compares a cheaper Model, which the Owner uses for small issues", async () => {
    await scenario1(await setUp({ finished: 6, sizes: ["small", "large"] }));
  });

  it("scenario 2: new instructions that do worse leave the old in place", async () => {
    const s = await setUp({ finished: 5 });
    await s.check();
    const worse = {
      ...cheapSetup,
      model: liveModel,
      instructions: "Never write files.",
    };
    s.coder = ({ prompt, solve }) =>
      prompt.includes("Never write files.") ? Promise.resolve() : solve();
    const before = await agentOf(s);
    const trial = await s.trial(await numbers(s), { setups: [worse] });
    expect(trial.results.map(({ passed }) => passed)).toEqual([5, 0]);
    expect(await agentOf(s)).toEqual(before);
  });

  it("scenario 3: does not start with fewer than five that qualify, and says why the others do not", async () => {
    const s = await setUp({ finished: 4 });
    const none = await s.finish({ files: { "docs/part.md": "Words\n" } });
    await s.check();
    const { issues, suggested } = await s.trials.list("web-shop");
    expect(issues.filter(({ qualifies }) => qualifies)).toHaveLength(4);
    expect(issues.find(({ issue }) => issue === none)).toMatchObject({
      qualifies: false,
      reason: "Its pull request added or changed no tests.",
    });
    expect(suggested).toHaveLength(4);
    await expect(
      s.begin(issues.map(({ issue }) => issue)),
    ).rejects.toMatchObject({
      code: coderTrialErrorCodes.cannotStart,
      message:
        "A trial needs at least 5 finished issues that qualify. This Floor has 4.",
    });
    expect(s.prompts).toEqual([]);
  });

  it("scenario 4: stops when what is left would not cover an issue for every Set-up, comparing those it finished", async () => {
    const s = await setUp({ finished: 6 });
    await s.check();
    s.coder = async ({ seal, solve }) => {
      seal.record(50_000, null);
      await solve();
    };
    // Two at 50,000 an issue: the fifth would need 100,000 of 60,000 left.
    const trial = await s.trial(await numbers(s), { tokenLimit: 460_000 });
    expect(trial).toMatchObject({
      status: "out_of_tokens",
      compared: 4,
      tokensUsed: 400_000,
    });
    expect(trial.results).toMatchObject([
      { passed: 4, issues: 4, cost: null },
      { passed: 4, issues: 4, cost: null },
    ]);
  });

  it("scenario 5: keeps a different answer's diff and test output, and shows results before and after the Owner calls it unfair", async () => {
    const s = await setUp({ finished: 5 });
    await s.check();
    const [first = 0, ...rest] = await numbers(s);
    const secret = `ghp_${"a1B2".repeat(9)}`;
    s.coder = async ({ issue, model, solve, commit }) =>
      issue === first && model === cheapModel
        ? commit({ [`src/piece-${String(issue)}.txt`]: `part 1 ${secret}\n` })
        : solve();
    const trial = await s.trial([first, ...rest]);
    expect(trial.results[1]).toMatchObject({ passed: 4, passedWithUnfair: 4 });
    const detail = await s.trials.attempt("web-shop", trial.id, first, 1);
    expect(detail.diff).toContain("+++ b/src/piece-1.txt");
    expect(detail.diff).not.toContain(secret);
    expect(detail.output).toContain("FAILED tests/part-1.test.sh");
    const mark = { issue: first, setup: 1, unfair: true };
    const marked = await s.trials.markUnfair("web-shop", trial.id, mark);
    expect(marked.results[1]).toMatchObject({ passed: 4, passedWithUnfair: 5 });
    expect(
      (
        await s.trials.markUnfair("web-shop", trial.id, {
          ...mark,
          unfair: false,
        })
      ).results[1],
    ).toMatchObject({ passedWithUnfair: 4 });
    // Only a failure can be unfair.
    await expect(
      s.trials.markUnfair("web-shop", trial.id, { ...mark, setup: 0 }),
    ).rejects.toMatchObject({ code: coderTrialErrorCodes.notFound });
  });

  it("reports what it finished after a restart", async () => {
    const s = await setUp({ finished: 5 });
    await s.check();
    const issues = await numbers(s);
    let made = 0;
    let killed = (): void => undefined;
    const reached = new Promise<void>((resolve) => {
      killed = resolve;
    });
    s.coder = async ({ seal, solve, killed: gone }) => {
      made += 1;
      seal.record(10, 0);
      if (made === 4) {
        killed();
        await gone;
        return;
      }
      await solve();
    };
    const { id } = await s.begin(issues);
    await reached;
    await s.trials.stop();
    const trial = (await s.trials.list("web-shop")).trials[0];
    expect(trial).toMatchObject({ id, status: "interrupted", compared: 1 });

    // One a crash left running, too.
    const left = await s.stores.coderTrials.start({
      floorId: "web-shop",
      agentId: s.agentId,
      agentName: "Ada",
      setups: [cheapSetup, cheapSetup],
      issues,
      tokenLimit: 1000,
      startedAt: new Date(),
    });
    await s.again().recover();
    expect(
      (await s.trials.list("web-shop")).trials.find(
        (each) => each.id === left?.id,
      ),
    ).toMatchObject({ status: "interrupted" });
  });

  it("leaves out an issue whose sandbox breaks, for every Set-up, and counts none of it", async () => {
    const s = await setUp({ finished: 6 });
    await s.check();
    const issues = await numbers(s);
    s.coder = async ({ issue, model, solve, seal }) => {
      seal.record(100, 0.01);
      if (issue === issues[2] && model === cheapModel) {
        throw new Error("The sandbox went away.");
      }
      await solve();
    };
    const trial = await s.trial(issues);
    expect(trial).toMatchObject({
      status: "finished",
      compared: 5,
      tokensUsed: 1200,
      leftOut: [{ issue: issues[2] }],
    });
    expect(trial.leftOut[0]?.reason).not.toBe("");
    expect(trial.attempts.some(({ issue }) => issue === issues[2])).toBe(false);
  });

  it("stops at the token limit and at a cap, keeping only whole issues", async () => {
    const s = await setUp({ finished: 5 });
    await s.check();
    const issues = await numbers(s);
    let made = 0;
    s.coder = async ({ seal, solve }) => {
      made += 1;
      seal.record(made === 3 ? 900_000 : 100, 0);
      expect(seal.refusal()).toBe(
        made === 3 ? "The token limit is reached." : undefined,
      );
      await solve();
    };
    expect(await s.trial(issues, { tokenLimit: 500_000 })).toMatchObject({
      status: "out_of_tokens",
      compared: 1,
    });
    s.coder = async ({ solve }) => {
      s.capPaused.now = true;
      await solve();
    };
    expect(await s.trial(issues)).toMatchObject({
      status: "capped",
      compared: 0,
    });
  });

  it("runs one at a time on a Floor, behind live work, and stops when the Owner says", async () => {
    const s = await setUp({ finished: 5 });
    await s.check();
    const issues = await numbers(s);
    s.live.waiting = true;
    const { id } = await s.begin(issues);
    await expect(s.begin(issues)).rejects.toMatchObject({
      message: "A trial is running on this Floor already.",
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(s.prompts).toEqual([]);
    expect(await s.trials.halt("web-shop", id)).toMatchObject({
      status: "stopped",
      compared: 0,
    });
    s.live.waiting = false;
    expect(await s.trial(issues)).toMatchObject({ status: "finished" });
    expect(s.prompts).toHaveLength(10);
  });

  it("publishes its start and end, and nothing else anywhere", async () => {
    const s = await setUp({ finished: 5 });
    await s.check();
    const before = await agentOf(s);
    const heads = s.sandbox.sandboxes.length;
    await s.trial(await numbers(s));
    expect(typesOf(s).slice(-2)).toEqual([
      "coder_trial.started",
      "coder_trial.ended",
    ]);
    expect(
      typesOf(s).filter(
        (type) => !type.startsWith("coder_trial.") && type !== "config.changed",
      ),
    ).toEqual([]);
    expect(await agentOf(s)).toEqual(before);
    expect(
      await s.stores.scorecards.list(new Date(0), new Date("2099-01-01")),
    ).toEqual([]);
    // Every sandbox has gone, and so has what was on the disk.
    expect(s.sandbox.sandboxes.length).toBeGreaterThan(heads);
    expect(s.sandbox.sandboxes.every(({ closed }) => closed)).toBe(true);
    const { readdir } = await import("node:fs/promises");
    expect(await readdir(`${s.directory}/runs`)).toEqual([]);
    expect(await readdir(`${s.directory}/kept`)).toEqual([]);
    // Only a token to read with, given back.
    expect(new Set(s.asked)).toEqual(new Set(["readOnlyToken", "revokeToken"]));
  });

  it("uses a whole Set-up, says when the Agent was changed since, and refuses the live one", async () => {
    const s = await setUp({ finished: 5 });
    await s.check();
    const trial = await s.trial(await numbers(s));
    const before = await agentOf(s);
    await s.trials.use("web-shop", trial.id, { setup: 1, sizes: null });
    expect(await agentOf(s)).toMatchObject({
      modelOverride: cheapModel,
      extraInstructions: "",
    });
    await s.trials.putBack("web-shop", trial.id);
    expect(await agentOf(s)).toMatchObject({
      modelOverride: before.modelOverride,
      extraInstructions: before.extraInstructions,
    });
    await expect(
      s.trials.use("web-shop", trial.id, { setup: 0, sizes: null }),
    ).rejects.toMatchObject({ code: coderTrialErrorCodes.cannotUse });
    await s.trials.use("web-shop", trial.id, { setup: 1, sizes: null });
    await s.stores.agents.update({
      ...(await agentOf(s)),
      extraInstructions: "The Owner's new words.",
    });
    await expect(s.trials.putBack("web-shop", trial.id)).rejects.toMatchObject({
      code: coderTrialErrorCodes.cannotUse,
    });
  });

  it("compares Brief Output on with off, which Use turns on for the Floor and Put back turns off (Brief Output PRD, FR-787)", async () => {
    const s = await setUp({ finished: 5 });
    await s.check();
    const issues = await numbers(s);
    const same = {
      aiProvider: "Claude",
      model: liveModel,
      instructions: "Keep it short.",
      skills: null,
    };
    // Neither says so of itself: a Set-up is the live one but for this.
    await expect(s.trial(issues, { setups: [same] })).rejects.toMatchObject({
      code: coderTrialErrorCodes.cannotStart,
    });
    const throughBrief: boolean[] = [];
    s.coder = async ({ prompt, seal, solve }) => {
      const brief = prompt.includes("`brief -c '");
      throughBrief.push(brief);
      seal.record(brief ? 600 : 1000, brief ? 0.06 : 0.1);
      await solve();
    };
    const trial = await s.trial(issues, {
      setups: [{ ...same, briefOutput: true }],
    });
    expect(throughBrief).toEqual(issues.flatMap(() => [false, true]));
    expect(trial.setups.map(({ briefOutput }) => briefOutput)).toEqual([
      false,
      true,
    ]);
    // Issues passed, tokens and cost for each.
    expect(trial.results).toMatchObject([
      { setup: 0, passed: 5, issues: 5, tokens: 5000 },
      { setup: 1, passed: 5, issues: 5, tokens: 3000 },
    ]);
    expect(trial.results[0]?.cost).toBeCloseTo(0.5);
    expect(trial.results[1]?.cost).toBeCloseTo(0.3);
    // The hidden tests are run by AI Office, as they are: all they print is
    // kept.
    const { output } = await s.trials.attempt(
      "web-shop",
      trial.id,
      issues[0] ?? 0,
      1,
    );
    expect(output).not.toContain("[brief:");

    const isOn = async () =>
      (await s.stores.floors.get("web-shop"))?.briefOutput;
    // It is the Floor's, so not for some Sizes only.
    await expect(
      s.trials.use("web-shop", trial.id, { setup: 1, sizes: ["small"] }),
    ).rejects.toThrow("which is for the whole Floor");
    expect(await isOn()).toBe(false);
    await s.trials.use("web-shop", trial.id, { setup: 1, sizes: null });
    expect(await isOn()).toBe(true);
    // Said in the Activity Feed as any setting is.
    expect(typesOf(s)).toContain("config.changed");
    await s.trials.putBack("web-shop", trial.id);
    expect(await isOn()).toBe(false);

    // Changed since by the Owner, it is not put back over.
    await s.trials.use("web-shop", trial.id, { setup: 1, sizes: null });
    await s.stores.floors.update("web-shop", { briefOutput: false });
    await expect(s.trials.putBack("web-shop", trial.id)).rejects.toThrow(
      "Brief Output has been changed since",
    );
  });

  it("refuses what it cannot run", async () => {
    const s = await setUp({ finished: 5 });
    await s.check();
    const issues = await numbers(s);
    const refused = async (promise: Promise<unknown>, message: string) => {
      await expect(promise).rejects.toMatchObject({ message });
    };
    await refused(
      s.begin(issues, { setups: [{ ...cheapSetup, model: "made-up" }] }),
      '"made-up" is not in the Model catalogue.',
    );
    await refused(
      s.begin(issues, {
        setups: [
          { ...cheapSetup, model: liveModel, instructions: "Keep it short." },
        ],
      }),
      "Two of the Set-ups are the same.",
    );
    await refused(
      s.begin([...issues.slice(1), 999]),
      "Issue #999 does not qualify.",
    );
    await expect(s.trials.list("nowhere")).rejects.toMatchObject({
      code: floorErrorCodes.floorNotFound,
    });
    const without = s.again({ sandboxes: undefined } as never);
    expect((await without.list("web-shop")).unavailable).not.toBe("");
    expect(defaultCoderTrialTokens).toBe(2_000_000);
  });
});
