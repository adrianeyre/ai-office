import { describe, expect, it } from "vitest";

import { shorten } from "../../../../docker/brief/shorten.ts";
import { bareCommand, watchBrief } from "./watch.ts";

// What Brief Output saved, counted from each agent tool's stream (its PRD,
// FR-786), with the note `brief` itself writes.

const commands = ["pnpm install", "pnpm test"];
const folder = (name: string) => `/tmp/brief-${name}`;
const whole = Array.from(
  { length: 4_000 },
  (_, at) => `line ${String(at)}`,
).join("\n");
const briefOf = (name: string, output = whole) =>
  shorten(output, `${folder(name)}/output.txt`) ?? output;

const claude = {
  call: (id: string, command: string) =>
    JSON.stringify({
      type: "assistant",
      message: {
        content: [
          { type: "text", text: "Running it." },
          { type: "tool_use", id, name: "Bash", input: { command } },
        ],
      },
    }),
  result: (id: string, output: string, blocks = false) =>
    JSON.stringify({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: id,
            content: blocks ? [{ type: "text", text: output }] : output,
          },
        ],
      },
    }),
};
const codex = (command: string, output: string) =>
  JSON.stringify({
    type: "item.completed",
    item: {
      type: "command_execution",
      command: `/bin/bash -lc "${command}"`,
      aggregated_output: output,
    },
  });
const opencode = (command: string, output: string) =>
  JSON.stringify({
    type: "tool_use",
    part: {
      type: "tool",
      tool: "bash",
      state: { status: "completed", input: { command }, output },
    },
  });
const saved = (output: string) =>
  Math.round(
    (Math.min(whole.length, 30_000) -
      output.trimEnd().split("\n").slice(0, -1).join("\n").length) /
      4,
  );

const testing = "brief -c 'pnpm test'";

describe("what Brief Output did in a run", () => {
  const shown = briefOf("aaaaaa");

  it.each([
    [
      "Claude Code",
      [claude.call("1", testing), claude.result("1", shown)],
      [claude.call("2", `grep -n FAIL ${folder("aaaaaa")}/output.txt`)],
      [claude.call("3", "pnpm test 2>&1 | tail -50")],
    ],
    [
      "Claude Code's blocks",
      [claude.call("1", testing), claude.result("1", shown, true)],
      [claude.call("2", `cat ${folder("aaaaaa")}/output.txt`)],
      [claude.call("3", "cd /home/agent/workspace && pnpm test")],
    ],
    [
      "Codex",
      [codex(testing, shown)],
      [codex(`sed -n 1,9p ${folder("aaaaaa")}/output.txt`, "line")],
      [codex("pnpm test", whole)],
    ],
    [
      "opencode",
      [opencode(testing, shown)],
      [opencode(`tail ${folder("aaaaaa")}/output.txt`, "line")],
      [opencode("pnpm test", whole)],
    ],
  ])("is counted from %s's stream", (_, runs, opens, again) => {
    const watch = watchBrief(commands);
    runs.forEach(watch.read);
    const once = {
      shortened: 1,
      tokensSaved: saved(shown),
      opened: 0,
      runAgain: 0,
    };
    expect(watch.uses()).toEqual(once);
    opens.forEach(watch.read);
    expect(watch.uses()).toEqual({ ...once, opened: 1 });
    again.forEach(watch.read);
    expect(watch.uses()).toEqual({ ...once, opened: 1, runAgain: 1 });
  });

  it("counts each output once, however often it is read", () => {
    const watch = watchBrief(commands);
    watch.read(codex(testing, shown));
    watch.read(codex(testing, shown));
    watch.read(codex(testing, briefOf("bbbbbb")));
    expect(watch.uses().shortened).toBe(2);
  });

  it("takes a command run before `brief`, or another command, for no second run", () => {
    const watch = watchBrief(commands);
    watch.read(codex("pnpm test", whole));
    watch.read(codex(testing, shown));
    watch.read(codex("pnpm test src/cart.test.ts", "ok"));
    watch.read(codex("pnpm install", "ok"));
    expect(watch.uses().runAgain).toBe(0);
  });

  it("knows the command however the shell around it is quoted, and one with a pipe of its own", () => {
    const piped = "pnpm test | tee out.txt";
    const watch = watchBrief([...commands, piped]);
    watch.read(codex(`bash -lc 'brief -c '"'"'pnpm test'"'"''`, shown));
    watch.read(codex("pnpm test", whole));
    expect(watch.uses().runAgain).toBe(1);
    const own = watchBrief([piped]);
    own.read(codex(`brief -c '${piped}'`, shown));
    own.read(codex(piped, whole));
    expect(own.uses().runAgain).toBe(1);
  });

  it("counts nothing for a short output", () => {
    const watch = watchBrief(commands);
    watch.read(codex(testing, "all good"));
    expect(watch.uses().shortened).toBe(0);
  });

  it("does not believe what a command prints: a note but for brief's own last line, or a saving beyond what an agent tool shows", () => {
    const note = (characters: string, name = "cccccc") =>
      `[brief: 9 lines, ${characters} characters; 1 line, 1 characters shown. The whole output is in ${folder(name)}/output.txt]`;
    const watch = watchBrief(commands);
    watch.read(codex("cat notes.txt", note("9,000")));
    watch.read(codex(testing, `${note("9,000")}\nmore`));
    watch.read(codex(testing, note("9".repeat(400))));
    expect(watch.uses().shortened).toBe(0);
    watch.read(codex(testing, note("999,999,999,999")));
    expect(watch.uses()).toMatchObject({ shortened: 1, tokensSaved: 7_500 });
    // More shown than there was saves nothing, rather than less than that.
    const odd = watchBrief(commands);
    odd.read(
      codex(
        testing,
        `[brief: 9 lines, 10 characters; 1 line, 900 characters shown. The whole output is in ${folder("dddddd")}/output.txt]`,
      ),
    );
    expect(odd.uses().tokensSaved).toBe(0);
  });

  it("reads any line without failing", () => {
    const watch = watchBrief(commands);
    for (const line of [
      "",
      "not JSON",
      "{",
      "{}",
      '{"type":"item.completed","item":null}',
      '{"type":"item.completed","item":{"type":"command_execution"}}',
      '{"type":"tool_use","part":{"state":{}}}',
      '{"type":"assistant","message":{"content":[null,1,{"type":"tool_use"}]}}',
      '{"type":"user","message":{"content":[{"type":"tool_result","content":[null,{"text":4}]}]}}',
    ]) {
      watch.read(line);
    }
    expect(watch.uses()).toEqual({
      shortened: 0,
      tokensSaved: 0,
      opened: 0,
      runAgain: 0,
    });
  });
});

describe("the bare command", () => {
  it.each([
    ["pnpm test", "pnpm test"],
    ["cd /home/agent/workspace && pnpm test 2>&1 | tail -20", "pnpm test"],
    ["pnpm test > /tmp/out.txt 2>&1", "pnpm test"],
    ["pnpm test >> out.txt | cat", "pnpm test"],
    ["pnpm lint && pnpm test", "pnpm lint && pnpm test"],
    ["pnpm lint || pnpm test", "pnpm lint || pnpm test"],
    [`/bin/bash -lc 'pnpm test'`, "pnpm test"],
    [`bash -c "pnpm test 2>&1"`, "pnpm test"],
    ["pnpm test src/a.test.ts", "pnpm test src/a.test.ts"],
  ])("of %s", (line, bare) => {
    expect(bareCommand(line)).toBe(bare);
  });

  it("reads a long line an Agent made to be slow to read, quickly", () => {
    const from = performance.now();
    for (const each of [" >", ">", " 2>&1", " |", "| ", " "]) {
      bareCommand(`pnpm test${each.repeat(50_000)}x`);
    }
    expect(performance.now() - from).toBeLessThan(2_000);
  });
});
