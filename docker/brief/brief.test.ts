// `brief`, the command in every sandbox image (Brief Output PRD, FR-778 to
// FR-784, scenarios 2 to 5). The samples are what each tool really printed
// for a small project with one failure in it.
import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createKeeper, printed } from "./brief.ts";
import { cut, mostCharacters, mostLines, shorten } from "./shorten.ts";

const program = join(import.meta.dirname, "brief.ts");
const file = "/tmp/brief-abcdef/output.txt";
const run = promisify(execFile);

const made: string[] = [];
let clone = "";
beforeAll(async () => {
  clone = await mkdtemp(join(tmpdir(), "brief-test-"));
  made.push(clone);
});
afterAll(async () => {
  for (const each of made) {
    await rm(each, { recursive: true, force: true });
  }
});

/** The file an end note names, which this test then removes. */
const fileOf = (output: string): string => {
  const path = /The whole output is in (\S+)\]\s*$/.exec(output)?.[1] ?? "";
  expect(path).toMatch(/^\/tmp\/brief-\w{6}\/output\.txt$/);
  made.push(dirname(path));
  return path;
};

const brief = (
  args: readonly string[],
  env: Record<string, string> = {},
): { code: number | null; signal: string | null; out: string; err: string } => {
  const { status, signal, stdout, stderr } = spawnSync(
    process.execPath,
    [program, ...args],
    {
      cwd: clone,
      encoding: "utf8",
      env: { ...process.env, ...env },
      maxBuffer: 256 * 1024 * 1024,
    },
  );
  return { code: status, signal, out: stdout, err: stderr };
};

const manyLines = (count: number, text = "line") =>
  Array.from({ length: count }, (_, at) => `${text} ${String(at + 1)}`);
const shortened = (output: string): string => {
  const found = shorten(output, file);
  if (found === undefined) {
    throw new Error("It was not shortened.");
  }
  return found;
};

describe("what is shown of an output", () => {
  it.each([
    [
      "vitest",
      "FAIL  v/cart17.test.js > cart 17 > adds VAT to a basket of two",
    ],
    ["jest", "● cart 17 › adds VAT to a basket of two"],
    ["pytest", "FAILED test_cart_11.py::test_adds_vat_to_a_basket"],
    ["go", "--- FAIL: TestAddsVatToABasket"],
    ["typescript", "ts/m31.ts(1,43): error TS2322"],
    ["docker", "cart.c:41: undefined reference to vat_rate"],
  ])(
    "names the failure in %s's failing output (scenario 2)",
    async (name, failure) => {
      const sample = await readFile(
        join(import.meta.dirname, "samples", `${name}-failing.txt`),
        "utf8",
      );
      const shown = shortened(sample);
      expect(shown).toContain(failure);
      expect(shown.length).toBeLessThanOrEqual(mostCharacters);
      expect(shown.split("\n").length - 1).toBeLessThanOrEqual(mostLines);
      expect(shown.length).toBeLessThan(sample.length / 2);
    },
  );

  it.each([
    ["vitest", "Tests  468 passed (468)"],
    ["jest", "468 passed, 468 total"],
    ["pytest", "399 passed, 1 deselected in "],
    ["go", "PASS"],
    ["typescript", "/ts/m99.ts"],
    ["docker", "DONE"],
  ])(
    "gives the end of %s's passing output, and no failure in it",
    async (name, end) => {
      const sample = await readFile(
        join(import.meta.dirname, "samples", `${name}-passing.txt`),
        "utf8",
      );
      const shown = shortened(sample);
      expect(shown).toContain(end);
      expect(shown).not.toMatch(/adds VAT|adds_vat|AddsVat|TS2322/);
      expect(shown.length).toBeLessThan(sample.length / 2);
    },
  );

  it("is all of it up to 200 lines and 16,000 characters (FR-780)", () => {
    expect(shorten(`${manyLines(200).join("\n")}\n`, file)).toBeUndefined();
    expect(shorten("x".repeat(16_000), file)).toBeUndefined();
    expect(shorten("", file)).toBeUndefined();
    expect(shorten(manyLines(201).join("\n"), file)).toBeDefined();
    expect(shorten("x y ".repeat(4_001), file)).toBeDefined();
  });

  it("is the first 20 lines, the last 80, and each failure with 3 lines either side", () => {
    const lines = manyLines(1_000);
    lines[499] = "Error: it broke";
    const shown = shortened(lines.join("\n")).trimEnd().split("\n");
    expect(shown).toEqual([
      ...lines.slice(0, 20),
      "[brief: 476 lines left out]",
      ...lines.slice(496, 503),
      "[brief: 417 lines left out]",
      ...lines.slice(920),
      expect.stringMatching(
        /^\[brief: 1,000 lines, [\d,]+ characters; 107 lines, [\d,]+ characters shown\. The whole output is in \/tmp\/brief-abcdef\/output\.txt\]$/,
      ),
    ]);
  });

  it("puts errors before warnings, and earlier before later, when they do not all fit", () => {
    const lines = manyLines(3_000);
    for (let at = 100; at < 1_000; at += 10) {
      lines[at] = `warning number ${String(at)}`;
    }
    for (let at = 1_000; at < 2_900; at += 10) {
      lines[at] = `error number ${String(at)}`;
    }
    const shown = shortened(lines.join("\n"));
    expect(shown).toContain("error number 1000\n");
    expect(shown).not.toContain("error number 2890\n");
    expect(shown).not.toContain("warning number");
  });

  it("gives a line repeated in a row once with its count, and a redrawn line as it ended", () => {
    const shown = shortened(
      [
        ...Array.from({ length: 500 }, () => "waiting"),
        "10%\r50%\r\u001b[32m100%\u001b[0m",
        "done",
      ].join("\n"),
    );
    expect(shown.split("\n").slice(0, 3)).toEqual([
      "waiting [brief: 500 times]",
      "100%",
      "done",
    ]);
  });

  it("does not take a passing test, or a count of none, for a failure", () => {
    const lines = manyLines(1_000);
    lines[300] = "✓ shows an error when the network failed";
    lines[400] = "Found 0 errors";
    lines[500] = "ok 12 - handles an exception";
    const shown = shortened(lines.join("\n"));
    expect(shown).not.toMatch(/network failed|0 errors|exception/);
  });

  it("shows part of one enormous line, around what went wrong in it", () => {
    const words = "abc ".repeat(500_000);
    const shown = shortened(`${words}Error: the basket broke ${words}`);
    expect(shown).toContain("Error: the basket broke");
    expect(shown).toMatch(/\[brief: [\d,]+ characters left out\]/);
    expect(shown.length).toBeLessThanOrEqual(mostCharacters);
  });

  it("cuts a line only between words, and says how much is cut", () => {
    expect(cut("one two three", 50)).toBe("one two three");
    expect(cut("one two three four", 9)).toBe(
      "one two [brief: 11 characters left out]",
    );
    expect(cut("x".repeat(600), 500)).toBe("[brief: 600 characters left out]");
  });

  it("survives any text at all within its bounds", () => {
    // The same pieces every time, in an order that has none.
    const pieces = [
      "error ",
      "\n",
      "\r",
      "\u001b[31m",
      "\u001b]0;",
      "\u0007",
      "warning ",
      "é😀 ",
      "\0",
      "x".repeat(700),
      " ",
      "-----BEGIN PRIVATE KEY-----\n",
      "\ufffd",
    ];
    let seed = 7;
    for (let round = 0; round < 50; round += 1) {
      let text = "";
      for (let at = 0; at < 2_000; at += 1) {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        text += pieces[Math.floor(seed / 65_536) % pieces.length] ?? "";
      }
      const shown = shorten(text, file);
      expect(shown?.length ?? 0).toBeLessThanOrEqual(mostCharacters);
      expect((shown ?? "").split("\n").length - 1).toBeLessThanOrEqual(
        mostLines,
      );
    }
  });
});

describe("when it goes wrong", () => {
  const output = Buffer.from(manyLines(1_000).join("\n"));

  it("prints the output as it is when shortening fails (scenario 4)", () => {
    const failing = () => {
      throw new Error("No.");
    };
    expect(printed(output, file, failing)).toEqual({
      text: output,
      shortened: false,
    });
  });

  it("prints it as it is when there is no file to hold the whole", () => {
    expect(printed(output, undefined)).toEqual({
      text: output,
      shortened: false,
    });
  });
});

describe("the whole output's file", () => {
  it("holds 50 MB at most: its start, its end, and how much is missing", async () => {
    const keeper = createKeeper(1_000, 100);
    for (let at = 0; at < 50; at += 1) {
      keeper.add(
        Buffer.from(`${String(at).padStart(2, "0")} ${"y".repeat(96)}\n`),
      );
    }
    const kept = keeper.finish().toString();
    const path = keeper.path() ?? "";
    made.push(dirname(path));
    expect(await readFile(path, "utf8")).toBe(kept);
    expect(kept).toMatch(/^00 y/);
    expect(kept).toMatch(/y\n$/);
    expect(kept).toContain(`49 ${"y".repeat(96)}\n`);
    expect(kept).toContain(
      "[brief: 4,000 bytes are left out here, and not kept",
    );
  });

  it("keeps an output of just the most it may hold whole", () => {
    const keeper = createKeeper(1_000, 100);
    keeper.add(Buffer.alloc(1_000, "z"));
    expect(keeper.finish().toString()).toBe("z".repeat(1_000));
    keeper.remove();
    expect(existsSync(keeper.path() ?? "/none")).toBe(false);
  });
});

describe("the command", () => {
  it("prints a short output as it is, both streams in order, and leaves no file", () => {
    const { code, out, err } = brief([
      "-c",
      "echo one; echo two >&2; printf '\\033[31mthree\\033[0m'",
    ]);
    expect({ code, out, err }).toEqual({
      code: 0,
      out: "one\ntwo\n\u001b[31mthree\u001b[0m",
      err: "",
    });
  });

  it("runs the command once, and keeps all it printed in a file outside the clone (scenario 3)", async () => {
    const { code, out } = brief([
      "-c",
      'echo ran >> runs.txt; for i in $(seq 1 5000); do echo "line $i"; done; exit 3',
    ]);
    expect(code).toBe(3);
    expect(await readFile(join(clone, "runs.txt"), "utf8")).toBe("ran\n");
    const path = fileOf(out);
    expect(await readFile(path, "utf8")).toBe(
      `${manyLines(5_000).join("\n")}\n`,
    );
    // Its user's alone.
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(dirname(path))).mode & 0o777).toBe(0o700);
    const { stdout } = await run("ls", ["-A"], { cwd: clone });
    expect(stdout).toBe("runs.txt\n");
  });

  it.each([0, 1, 2, 42, 126, 127, 255])(
    "exits with %i when the command does",
    (code) => {
      expect(brief(["-c", `exit ${String(code)}`]).code).toBe(code);
    },
  );

  it("exits as a shell would when there is no such command", () => {
    const { code, out } = brief(["no-such-command-at-all"]);
    expect(code).toBe(127);
    expect(out).toContain("not found");
  });

  it("ends by the signal that ended the command", () => {
    expect(brief(["-c", "echo before; kill -TERM $$"])).toMatchObject({
      signal: "SIGTERM",
      out: "before\n",
    });
  });

  it("prints what there was when it is stopped part way (scenario 5)", async () => {
    const child = spawn(
      process.execPath,
      [program, "-c", "echo started; exec sleep 60"],
      { cwd: clone, stdio: ["ignore", "pipe", "inherit"] },
    );
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString();
    });
    // There is nothing to see until it ends: long enough to have begun.
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    child.kill("SIGTERM");
    const signal = await new Promise((resolve) => {
      child.on("close", (_, by) => {
        resolve(by);
      });
    });
    expect({ signal, out }).toEqual({ signal: "SIGTERM", out: "started\n" });
  });

  it("does not wait for what the command left running", () => {
    const began = Date.now();
    const { code, out } = brief(["-c", "sleep 60 & echo done; exit 4"]);
    expect({ code, out }).toEqual({ code: 4, out: "done\n" });
    expect(Date.now() - began).toBeLessThan(50_000);
  });

  it("passes bytes that are not text through as they are when they are few", () => {
    const { stdout } = spawnSync(process.execPath, [
      program,
      "-c",
      "printf '\\377\\000\\376'",
    ]);
    expect(stdout).toEqual(Buffer.from([0xff, 0x00, 0xfe]));
  });

  it("survives a lot that is not text", () => {
    const { code, out } = brief([
      "-c",
      "head -c 3000000 /dev/urandom; echo; echo last; exit 5",
    ]);
    expect(code).toBe(5);
    expect(out.length).toBeLessThanOrEqual(mostCharacters);
    expect(out).toContain("last\n");
    fileOf(out);
  });

  it("gives the command its own arguments, input and NODE_OPTIONS", () => {
    expect(brief(["printf", "%s|", "a b", "$HOME", "*"], {}).out).toBe(
      "a b|$HOME|*|",
    );
    expect(
      brief(["-c", 'echo "$NODE_OPTIONS|$BRIEF_NODE_OPTIONS"'], {
        BRIEF_NODE_OPTIONS: "--no-warnings",
      }).out,
    ).toBe("--no-warnings|\n");
    const { stdout } = spawnSync(process.execPath, [program, "cat"], {
      input: "from input",
      encoding: "utf8",
    });
    expect(stdout).toBe("from input");
  });

  it("says how it is used when it is given nothing to run", () => {
    for (const args of [[], ["-c"], ["-c", "a", "b"]]) {
      const { code, err } = brief(args);
      expect(code).toBe(2);
      expect(err).toContain("Usage: brief -c '<command>'");
    }
  });
});
