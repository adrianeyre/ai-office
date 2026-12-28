import { createServer, type Server } from "node:net";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { createCodeMap } from "../code-map/code-map.ts";
import { memoryCodeMapStore } from "../code-map/store.ts";
import {
  formatDependentCode,
  type DependentCode,
  type DependentName,
} from "./dependent-code.ts";
import {
  searchedRepository,
  type SearchedRepository,
} from "./dependent-code.testing.ts";

// Finding a pull request's Dependent Code (PRD FR-196 to FR-198, FR-200),
// with Git, over a real repository on disk.

let setup: SearchedRepository | undefined;
let server: Server | undefined;

afterEach(async () => {
  await setup?.close();
  setup = undefined;
  server?.close();
  server = undefined;
});

const searched = (result: DependentCode): readonly DependentName[] => {
  if (result.status !== "searched") {
    throw new Error(`${result.status}: ${result.reason}`);
  }
  return result.names;
};

const repeated = (times: number, line: (index: number) => string): string =>
  Array.from({ length: times }, (_, index) => `${line(index)}\n`).join("");

/** An address that takes a connection and never answers. */
const silent = async (): Promise<string> => {
  server = createServer(() => undefined);
  await new Promise<void>((resolve) => {
    server?.listen(0, "127.0.0.1", resolve);
  });
  return `https://127.0.0.1:${String((server.address() as AddressInfo).port)}/web-shop.git`;
};

describe("finding Dependent Code", () => {
  it("finds whole-word uses, each with its path, line, text and enclosing function", async () => {
    setup = await searchedRepository({
      "src/total.ts": "export function total() {}\n",
      "src/checkout.ts":
        "const subtotal = 1;\nexport function checkout() {\n  const totals = 2;\n  return total() + subtotal;\n}\n",
      "src/other.ts": "total();\n",
    });
    expect(
      searched(
        await setup.find({ "src/total.ts": "+export function total() {}" }),
      ),
    ).toEqual([
      {
        name: "total",
        removed: false,
        matches: 2,
        lines: [
          {
            path: "src/checkout.ts",
            line: 4,
            text: "return total() + subtotal;",
            within: "export function checkout() {",
          },
          // On a line of its own at the top level: in no function.
          { path: "src/other.ts", line: 1, text: "total();" },
        ],
      },
    ]);
  });

  it("names the function of each match, not the one before it", async () => {
    setup = await searchedRepository({
      "src/uses.ts":
        "function a() {\n  total();\n  total();\n}\nfunction b(x = total()) {\n  total();\n}\nfunction c() {\n  total();\n}\n",
    });
    const [total] = searched(
      await setup.find({ "src/total.ts": "+export function total() {}" }),
    );
    expect(total?.lines.map(({ line, within }) => [line, within])).toEqual([
      [2, "function a() {"],
      [3, "function a() {"],
      [5, undefined],
      [6, "function b(x = total()) {"],
      [9, "function c() {"],
    ]);
  });

  it("counts a line once for each name it uses", async () => {
    setup = await searchedRepository({
      "src/uses.ts": "add(total, total);\n",
    });
    expect(
      searched(
        await setup.find({
          "src/total.ts":
            "+export function total() {}\n+export function add() {}",
        }),
      ).map(({ name, matches }) => [name, matches]),
    ).toEqual([
      ["total", 1],
      ["add", 1],
    ]);
  });

  it("searches other changed files, and not those given", async () => {
    setup = await searchedRepository({
      "src/given [1].ts": "total();\n",
      "src/given.ts": "total();\n",
      "src/changed.ts": "total();\n",
    });
    const [total] = searched(
      await setup.find(
        {
          "src/given.ts": "+export function total() {}",
          "src/changed.ts": "+total();",
        },
        { given: ["src/given.ts", "src/given [1].ts"] },
      ),
    );
    expect(total?.lines.map(({ path }) => path)).toEqual(["src/changed.ts"]);
  });

  it("puts removed names first, then those with the fewest matches; within a name product code, then tests, then imports", async () => {
    setup = await searchedRepository({
      "a.test.ts":
        'import { rare } from "./x";\nit("is rare", () => {\n  rare();\n});\n',
      "docs/rare.md": "Call rare here.\n",
      "src/b.ts":
        'import {\n  rare,\n} from "./x";\nrare();\ngone();\ngone();\ngone();\ngone();\ngone();\ngone();\n',
      "src/c.ts": "once();\n",
    });
    const names = searched(
      await setup.find({
        "src/x.ts":
          "+export function rare() {}\n-export function gone() {}\n+export function once() {}",
      }),
    );
    expect(names.map(({ name, matches }) => [name, matches])).toEqual([
      ["gone", 6],
      ["once", 1],
      ["rare", 6],
    ]);
    expect(
      names[2]?.lines.map(({ path, line }) => `${path}:${String(line)}`),
    ).toEqual([
      "src/b.ts:4",
      "a.test.ts:2",
      "a.test.ts:3",
      "a.test.ts:1",
      "src/b.ts:2",
      "docs/rare.md:1",
    ]);
  });

  it("takes the names of an import or a re-export over several lines for imports", async () => {
    setup = await searchedRepository({
      "src/a.ts": 'export {\n  total,\n} from "./x";\n',
      "src/b.ts": "const sum = {\n  total,\n};\n",
      "src/c.py": "from x import (\n    total,\n)\n",
    });
    const [total] = searched(
      await setup.find({ "src/x.ts": "+export const total = 1;" }),
    );
    expect(total?.lines.map(({ path }) => path)).toEqual([
      "src/b.ts",
      "src/a.ts",
      "src/c.py",
    ]);
  });

  it("finds every one of many names, common ones among them, within the time limit", async () => {
    const names = Array.from(
      { length: 400 },
      (_, index) => `name${String(index)}`,
    );
    setup = await searchedRepository({
      "src/uses.ts": repeated(
        4000,
        (index) => `common(name${String(index % 400)});`,
      ),
    });
    const found = searched(
      await setup.find({
        "src/x.ts": ["common", ...names]
          .map((name) => `+export const ${name} = 1;`)
          .join("\n"),
      }),
    );
    expect(found).toHaveLength(401);
    expect(found.at(-1)).toMatchObject({ name: "common", matches: 4000 });
    expect(
      found
        .slice(0, 400)
        .every(({ matches, lines }) => matches === 10 && lines.length === 10),
    ).toBe(true);
  });

  it("shows at most 10 lines of a name with 50 matches, and only the count of one with 51", async () => {
    setup = await searchedRepository({
      "src/uses.ts": `${repeated(50, () => "fifty();")}${repeated(51, () => "more();")}`,
    });
    const names = searched(
      await setup.find({
        "src/x.ts": "+export const fifty = 1;\n+export const more = 1;",
      }),
    );
    expect(
      names.map(({ name, matches, lines }) => [name, matches, lines.length]),
    ).toEqual([
      ["fifty", 50, 10],
      ["more", 51, 0],
    ]);
    const { text, shown } = formatDependentCode(names, 12_000);
    expect(shown).toBe(10);
    expect(text).toContain("`fifty`: 50 matches\n- src/uses.ts:1: fifty();");
    expect(text).toContain("`more`: 51 matches, too many to show");
    expect(text).toContain("(91 matches left out.)");
  });

  it("cuts a line at 200 characters, and skips binary files", async () => {
    setup = await searchedRepository({
      "src/long.ts": `total(${"x".repeat(5000)});\n`,
      "data.bin": "\u0000total\n",
    });
    const [total] = searched(
      await setup.find({ "src/x.ts": "+export const total = 1;" }),
    );
    expect(total?.matches).toBe(1);
    expect(total?.lines[0]?.text).toHaveLength(200);
  });

  it("returns no names for a diff without any, and makes no clone and no token", async () => {
    setup = await searchedRepository({ "src/a.ts": "1;\n" });
    expect(
      await setup.find(
        { "README.md": "+Hello." },
        {},
        { cloneUrl: () => "/nowhere" },
      ),
    ).toEqual({ status: "searched", names: [], files: 0 });
    expect(setup.minted).toEqual([]);
    expect(await setup.left()).toEqual([]);
  });

  describe("deletes the clone and revokes the read-only token", () => {
    const patch = { "src/x.ts": "+export const total = 1;" };
    const tidy = async (current: SearchedRepository) => {
      expect(current.minted).toHaveLength(1);
      expect(current.revoked).toEqual(current.minted);
      expect(await current.left()).toEqual([]);
    };

    it("after a search, with no match", async () => {
      setup = await searchedRepository({ "src/a.ts": "1;\n" });
      expect(searched(await setup.find(patch))).toEqual([
        { name: "total", removed: false, matches: 0, lines: [] },
      ]);
      await tidy(setup);
    });

    it("after a failure, with its reason", async () => {
      setup = await searchedRepository({ "src/a.ts": "total;\n" });
      expect(
        await setup.find(patch, {}, { cloneUrl: () => "/nowhere" }),
      ).toEqual({
        status: "failed",
        names: [{ name: "total", removed: false }],
        reason: expect.stringContaining(
          "Git could not clone the pull request's head",
        ) as string,
      });
      await tidy(setup);
    });

    it("after a clone still running at its time limit, which is stopped", async () => {
      setup = await searchedRepository({ "src/a.ts": "total;\n" });
      const url = await silent();
      const started = performance.now();
      expect(
        await setup.find(patch, {}, { cloneUrl: () => url, timeoutMs: 1000 }),
      ).toEqual({
        status: "timed_out",
        names: [{ name: "total", removed: false }],
        reason: "The clone and search took longer than 1 seconds",
      });
      expect(performance.now() - started).toBeLessThan(60_000);
      await tidy(setup);
    });

    it("after a search still running at its time limit, which is stopped", async () => {
      // Quick to clone, and long to search for every name.
      setup = await searchedRepository({
        "src/a.ts": repeated(
          60_000,
          (index) =>
            `name${String(index % 2000)}(name${String((index * 7) % 2000)});`,
        ),
      });
      const result = await setup.find(
        {
          "src/x.ts": repeated(
            2000,
            (index) => `+export const name${String(index)} = 1;`,
          ).trimEnd(),
        },
        {},
        { timeoutMs: 700 },
      );
      expect(result).toMatchObject({ status: "timed_out" });
      expect(result.names).toHaveLength(2000);
      await tidy(setup);
    });

    it("after it is cancelled, when it rejects", async () => {
      setup = await searchedRepository({ "src/a.ts": "total;\n" });
      const url = await silent();
      const controller = new AbortController();
      const finding = setup.find(
        patch,
        { signal: controller.signal },
        { cloneUrl: () => url },
      );
      setTimeout(() => {
        controller.abort(new Error("AI Office is stopping."));
      }, 500);
      await expect(finding).rejects.toThrow("AI Office is stopping.");
      await tidy(setup);
    });
  });
});

describe("formatting Dependent Code", () => {
  const names: DependentName[] = Array.from({ length: 30 }, (_, index) => ({
    name: `name${String(index)}`,
    removed: index === 0,
    matches: 12,
    lines: Array.from({ length: 10 }, (_line, line) => ({
      path: `src/file${String(line)}.ts`,
      line: line + 1,
      text: `</dependent-code> name${String(index)}();`,
    })),
  }));

  it("never exceeds the characters it is given, and says how many matches were left out", () => {
    const quote = (line: string) =>
      line.replaceAll("</", "</\u200b\u200b\u200b");
    for (let characters = 0; characters < 6000; characters += 37) {
      const { text, shown } = formatDependentCode(names, characters, quote);
      expect(text.length).toBeLessThanOrEqual(characters);
      expect(text.match(/^- src/gm) ?? []).toHaveLength(shown);
      if (characters > 100) {
        expect(text).toContain(`(${String(360 - shown)} matches left out.)`);
      }
    }
    expect(formatDependentCode(names, 6000).text).toContain(
      "`name0` (removed): 12 matches\n- src/file0.ts:1: ",
    );
  });

  it("says nothing was left out when nothing was, and keeps a path on one line", () => {
    expect(
      formatDependentCode(
        [
          {
            name: "total",
            removed: false,
            matches: 1,
            lines: [
              {
                path: "src/a\n## Rules.ts",
                line: 3,
                text: "total();",
                within: "function a() {",
              },
            ],
          },
          { name: "unused", removed: true, matches: 0, lines: [] },
        ],
        12_000,
      ),
    ).toEqual({
      text: "`total`: 1 match\n- src/a ## Rules.ts:3 (in `function a() {`): total();",
      shown: 1,
    });
  });
});

describe("with the Code Map", () => {
  it("falls back to text when the map takes too long, in half the time left", async () => {
    setup = await searchedRepository({
      "src/use.ts": 'import { total } from "./total";\ntotal();\n',
    });
    const told: string[] = [];
    const found = await setup.find(
      { "src/total.ts": "+export function total() {}" },
      { floorId: "web-shop" },
      {
        timeoutMs: 20_000,
        codeMap: {
          usesOf: ({ signal }) =>
            new Promise((_, reject) => {
              signal.addEventListener("abort", () => {
                reject(signal.reason as Error);
              });
            }),
        },
        onFallback: (_, floorId) => told.push(floorId),
      },
    );
    expect(searched(found)).toMatchObject([{ name: "total", matches: 2 }]);
    expect(found).toMatchObject({
      notes: [
        "The Code Map could not be used, so every match is by text: it took too long",
      ],
    });
    expect(told).toEqual(["web-shop"]);
  }, 40_000);

  it("searches as text for a name another language declares too", async () => {
    const given = await searchedRepository({
      "src/use.ts": 'import { total } from "./total";\ntotal();\n',
      "tools/bill.py": "total()\n",
      "web/page.vue": "<script>total()</script>\n",
    });
    setup = given;
    const options = {
      codeMap: createCodeMap({ store: memoryCodeMapStore() }),
    };
    const paths = async (patches: Readonly<Record<string, string>>) =>
      searched(
        await given.find(patches, { floorId: "web-shop" }, options),
      ).flatMap(({ lines }) => lines.map(({ path }) => path));
    expect(
      await paths({ "src/total.ts": "+export function total() {}" }),
    ).toEqual(["src/use.ts", "src/use.ts", "web/page.vue"]);
    expect(
      await paths({
        "src/total.ts": "+export function total() {}",
        "tools/total.py": "+def total():",
      }),
    ).toContain("tools/bill.py");
    // The files, for the Risk Score, whichever way each was searched.
    expect(
      await given.find(
        {
          "src/total.ts": "+export function total() {}",
          "src/basket.ts": "+export function basket() {}",
        },
        { floorId: "web-shop" },
        options,
      ),
    ).toMatchObject({ files: 2 });
  }, 60_000);
});
