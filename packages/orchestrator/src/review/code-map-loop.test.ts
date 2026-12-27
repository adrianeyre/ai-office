import { afterEach, describe, expect, it } from "vitest";

import { approve, scenario, type Scenario } from "../work/scenario.ts";

// The Code Map in the Review Loop (Code Map PRD, §5): the issue pipeline
// end to end, whose coder changes `add` in `src/basket.ts`, and what its
// reviewers are shown to use it.

let setup: Scenario | undefined;
afterEach(async () => {
  await setup?.close();
  setup = undefined;
});

const basket = "export const add = (sku: string) => [sku];\n";

/** What the first reviewer was asked, once the pipeline has run. */
const reviewed = async (
  startingFiles: Readonly<Record<string, string>>,
  options: Parameters<typeof scenario>[0] = {},
): Promise<{ readonly system: string; readonly user: string }> => {
  setup = await scenario({
    startingFiles: { "src/basket.ts": basket, ...startingFiles },
    written: ["export const add = (sku: string, size: number) => [sku];\n"],
    dependentCode: "real",
    ...options,
  });
  const { model, grace, quinta } = setup;
  model.answer(grace.id, approve());
  model.answer(quinta.id, approve());
  await setup.run();
  const [request] = model.requestsOf(grace.id);
  return {
    system: request?.system ?? "",
    user: request?.messages[0]?.content ?? "",
  };
};

/** The Dependent Code quoted in a prompt. */
const quoted = (user: string): string =>
  /<dependent-code>\n([\s\S]*?)\n<\/dependent-code>/.exec(user)?.[1] ?? "";

describe("the Code Map in the Review Loop", () => {
  it("1: shows only the uses of the one that changed, not of others of the same name", async () => {
    const { system, user } = await reviewed({
      "src/checkout.ts":
        'import { add } from "./basket";\n\nexport function checkout() {\n  return add("tea");\n}\n',
      "src/sums.ts":
        "export const add = (a: number) => a;\nexport const two = add(2);\n",
      "src/set.ts": 'const add = 1;\nnew Set().add("tea");\nadd;\n',
    });
    expect(quoted(user)).toBe(
      '`add`: 2 matches\n- src/checkout.ts:4 (in `export function checkout() {`): return add("tea");\n- src/checkout.ts:1: import { add } from "./basket";',
    );
    expect(system).toContain("were found by parsing the code");
  }, 60_000);

  it("2: finds a use under another name", async () => {
    const { user } = await reviewed({
      "src/checkout.ts":
        'import { add as put } from "./basket";\nput("tea");\n',
    });
    expect(quoted(user)).toContain('- src/checkout.ts:2: put("tea");');
  }, 60_000);

  it("3: follows an index file to where it is used", async () => {
    const { user } = await reviewed({
      "src/index.ts": 'export * from "./basket.ts";\n',
      "app/page.ts": 'import { add } from "../src";\nadd("tea");\n',
    });
    expect(quoted(user)).toBe(
      '`add`: 2 matches\n- app/page.ts:2: add("tea");\n- app/page.ts:1: import { add } from "../src";',
    );
  }, 60_000);

  it("4: searches for a Python file's names as text, as before", async () => {
    const { user } = await reviewed(
      {
        "tools/tax.py": "def rate():\n    return 1\n",
        "tools/bill.py": "from tax import rate\nprint(rate())\n",
        "docs/tax.md": "The rate is 1.\n",
      },
      { coderFiles: { "tools/tax.py": "def rate():\n    return 2\n" } },
    );
    expect(quoted(user)).toContain("`rate`: 3 matches");
    expect(quoted(user)).toContain("- docs/tax.md:1: The rate is 1.");
  }, 60_000);

  it("5: goes on by text, and says so, when a file nests too deep to parse", async () => {
    const { system, user } = await reviewed({
      "src/checkout.ts": 'import { add } from "./basket";\nadd("tea");\n',
      "src/deep.ts": `export const deep = ${"(\n".repeat(200_000)}\n`,
      "src/sums.ts": "const add = 1;\n",
    });
    expect(quoted(user)).toContain('- src/checkout.ts:2: add("tea");');
    // Text finds the other of its name too.
    expect(quoted(user)).toContain("- src/sums.ts:1: const add = 1;");
    expect(user).toContain(
      "(The Code Map could not be used, so every match is by text: a file could not be parsed, as it nests too deep.)",
    );
    expect(user).not.toContain("src/deep.ts");
    expect(system).toContain("The matches are by text");
  }, 60_000);
});
