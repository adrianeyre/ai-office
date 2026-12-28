import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import { coderPrompt, type CoderPromptInput } from "../coder/prompt.ts";
import { designPrompt } from "../design/prompt.ts";
import { docsPrompt } from "../docs/prompt.ts";
import { qaPrompt } from "../qa/prompt.ts";
import { builtIn } from "../roles/testing.ts";
import { briefCommands, briefLines, throughBrief } from "./prompt.ts";

// Brief Output in the prompts (its PRD, FR-785): the Floor's own commands
// through `brief` where it is on, and every prompt as it was where it is off.

const run = promisify(execFile);
const floor = {
  name: "Web shop",
  repository: "adrianeyre/web-shop",
  defaultBranch: "main",
  setupCommand: "pnpm install",
  testCommand: "pnpm lint && pnpm test",
};
const agent = {
  name: "Ada",
  role: "coder",
  aiProvider: "Claude",
  model: "claude-opus-5-5",
  extraInstructions: "",
} as const;
const issue = { number: 4, title: "Add a basket", body: "Shoppers need one." };
const branch = "ai-office/4-add-a-basket";

const prompts: Record<string, (on?: boolean) => string> = {
  coder: (on) => coderPrompt({ ...withBrief(on), role: builtIn("coder") }),
  qa: (on) =>
    qaPrompt({
      ...withBrief(on),
      role: builtIn("qa"),
      pullRequest: 5,
      round: { number: 1, cap: 3 },
    }),
  designer: (on) =>
    designPrompt({
      ...withBrief(on),
      pullRequest: 5,
      afterQa: true,
      round: { number: 1, cap: 3 },
    }),
  docs: (on) =>
    docsPrompt({ ...withBrief(on), role: builtIn("docs"), pullRequest: 5 }),
};
function withBrief(
  on: boolean | undefined,
): Pick<CoderPromptInput, "floor" | "agent" | "issue" | "branch"> {
  return {
    floor: on === undefined ? floor : { ...floor, briefOutput: on },
    agent,
    issue,
    branch,
  };
}

describe.each(Object.keys(prompts))("the %s's prompt", (name) => {
  const prompt = prompts[name] ?? (() => "");

  it("is as it was while Brief Output is off", () => {
    expect(prompt(false)).toBe(prompt());
    expect(prompt(false)).not.toContain("brief -c");
    expect(prompt(false)).toContain(
      "- The setup command has already run: `pnpm install`\n",
    );
  });

  it("gives the Floor's commands through brief while it is on, and says where the whole output is", () => {
    const on = prompt(true);
    expect(on).toContain(
      "- The setup command has already run. If you need it again: `brief -c 'pnpm install'`\n",
    );
    expect(on).toContain("its last line names the file with the whole output");
    expect(on).toContain("You may run any command without `brief`.");
    if (name === "coder" || name === "qa") {
      expect(on).toContain("`brief -c 'pnpm lint && pnpm test'`");
      expect(on).not.toContain("`pnpm lint && pnpm test`");
    }
    // Nothing else of it changes.
    const kept = (text: string) =>
      text
        .split("\n")
        .filter((line) => !/brief|setup command|the tests/i.test(line));
    expect(kept(on)).toEqual(kept(prompt(false)));
  });
});

describe("a command through brief", () => {
  it("reaches it whole, whatever it holds", async () => {
    for (const text of [
      `echo 'a b' "$HOME" \`id\` $(id)`,
      "it's; rm -rf x",
      "one\ntwo && three",
    ]) {
      const { stdout } = await run("bash", [
        "-c",
        `brief() { printf '%s' "$1|$2"; }; ${throughBrief(text)}`,
      ]);
      expect(stdout).toBe(`-c|${text}`);
    }
  });

  it("is none, and nothing is said of it, on a Floor with no commands", () => {
    const none = { setupCommand: " ", testCommand: "", briefOutput: true };
    expect(briefCommands(none)).toEqual([]);
    expect(briefLines(none)).toEqual([]);
    expect(briefCommands({ ...floor, briefOutput: true })).toEqual([
      "pnpm install",
      "pnpm lint && pnpm test",
    ]);
    expect(briefCommands(floor)).toEqual([]);
  });
});
