import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { postgresTest } from "@ai-office/db/testing";
import { createEventBus, memoryEventStore } from "@ai-office/events";
import { afterEach, describe, expect, it } from "vitest";

import { createFloors } from "../floors/floors.ts";
import {
  repository,
  searchedRepository,
  type SearchedRepository,
} from "../review/dependent-code.testing.ts";
import { databaseStores } from "../stores.ts";
import { createCodeMap, type CodeMapOptions } from "./code-map.ts";
import { createFileParser, type FileParser } from "./parser.ts";
import { memoryCodeMapStore, type CodeMapStore } from "./store.ts";

// The Code Map over a real repository (Code Map PRD, FR-627 to FR-631,
// FR-634): what it parses, keeps, notes and deletes, in memory and in
// Postgres.

const floorId = "web-shop";
let setup: SearchedRepository | undefined;
afterEach(async () => {
  await setup?.close();
  setup = undefined;
});

const files = {
  "src/dates.ts": "export function parse() {}\nexport class Day { go() {} }\n",
  "src/a.ts": 'import { parse } from "./dates";\nparse();\n',
  "src/b.ts": "const day = make();\nday.go();\n",
  "src/legacy.js": "globalOne();\n",
  "src/globals.d.ts": "declare function globalOne(): void;\n",
  "notes.md": "parse\n",
};

/** The map, counting what it parses, and its requests for the seed. */
async function mapped(
  given: SearchedRepository,
  store: CodeMapStore,
  options: Partial<CodeMapOptions> = {},
) {
  const parsed: string[] = [];
  const counting = (): FileParser => {
    const parser = createFileParser();
    return {
      parse(text, ...rest) {
        parsed.push(text);
        return parser.parse(text, ...rest);
      },
      close: () => parser.close(),
    };
  };
  const at = (commit: string) => ({
    floorId,
    clone: given.seed,
    commit,
    signal: new AbortController().signal,
  });
  return {
    codeMap: createCodeMap({ store, parser: counting, ...options }),
    parsed,
    at,
    head: await given.commit(),
  };
}

/** What every store must do. */
async function followsMerges(store: CodeMapStore): Promise<void> {
  setup = await searchedRepository(files);
  const day = (number: number) =>
    new Date(Date.UTC(2026, 0, 1) + number * 24 * 60 * 60_000);
  let now = day(0);
  const { codeMap, parsed, at, head } = await mapped(setup, store, {
    now: () => now,
  });
  await codeMap.map(at(head), { isDefault: true });
  expect(parsed).toHaveLength(5);
  expect(await codeMap.latest(floorId)).toBe(head);

  const uses = async (commit: string, path: string, name: string) =>
    (await codeMap.usesOf({ ...at(commit), symbols: [{ path, name }] }))
      .symbols[0];
  // Nothing has changed since the first map, as far as it knows.
  expect(await uses(head, "src/dates.ts", "parse")).toEqual({
    path: "src/dates.ts",
    name: "parse",
    uses: [
      { path: "src/a.ts", line: 1, byName: false },
      { path: "src/a.ts", line: 2, byName: false },
    ],
  });
  // A method, on a value whose type is not known, is by name.
  expect((await uses(head, "src/dates.ts", "go"))?.uses).toEqual([
    { path: "src/b.ts", line: 2, byName: true },
  ]);
  // A file that is no module declares what every file sees.
  expect((await uses(head, "src/globals.d.ts", "globalOne"))?.uses).toEqual([
    { path: "src/legacy.js", line: 1, byName: false },
  ]);
  expect(parsed).toHaveLength(5);

  // A merge that changes one file: only it is parsed.
  await writeFile(
    join(setup.seed, "src/dates.ts"),
    "export function parse(zone) {}\nexport class Day { go() {} }\n",
  );
  now = day(1);
  const second = await setup.commit();
  await codeMap.map(at(second), { isDefault: true });
  expect(parsed).toHaveLength(6);
  expect(await codeMap.latest(floorId)).toBe(second);
  expect(await uses(second, "src/dates.ts", "parse")).toMatchObject({
    lastChanged: second,
  });
  expect(await uses(second, "src/dates.ts", "Day")).not.toHaveProperty(
    "lastChanged",
  );

  // A pull request that deletes it: what it was is known from the branch.
  await rm(join(setup.seed, "src/dates.ts"));
  const pull = await setup.commit();
  expect((await uses(pull, "src/dates.ts", "parse"))?.uses).toHaveLength(2);
  expect(await codeMap.latest(floorId)).toBe(second);
  expect(parsed).toHaveLength(6);

  // 30 days on, all but the branch's latest go, with what only they had.
  now = day(40);
  expect(await codeMap.deleteBefore(day(10))).toBe(2);
  expect(await codeMap.latest(floorId)).toBe(second);
  await uses(second, "src/dates.ts", "parse");
  expect(parsed).toHaveLength(6);
  await codeMap.map(at(head));
  expect(parsed).toHaveLength(7);
}

describe("the Code Map", () => {
  it("parses a file once, follows merges and forgets old commits", async () => {
    await followsMerges(memoryCodeMapStore());
  });

  postgresTest(
    "does the same in the database",
    async ({ database: { db } }) => {
      const stores = databaseStores(db);
      const given = await searchedRepository({});
      await createFloors({
        store: stores.floors,
        github: given.fake,
        events: createEventBus({ store: memoryEventStore() }),
      }).add(repository);
      await given.close();
      await followsMerges(stores.codeMap);
    },
    120_000,
  );

  it("leaves out node_modules, large and minified files and those past the limit, and says how many", async () => {
    setup = await searchedRepository({
      ...files,
      "node_modules/x/index.js": 'import { parse } from "../../src/dates";\n',
      "src/large.ts": `// ${"x".repeat(1024 * 1024)}\n`,
      "public/app.min.js": "parse();\n",
      "public/bundle.js": `parse();${"a;".repeat(4000)}`,
    });
    const { codeMap, at, head } = await mapped(setup, memoryCodeMapStore());
    const symbols = [{ path: "src/dates.ts", name: "parse" }];
    const found = await codeMap.usesOf({ ...at(head), symbols });
    expect(found.leftOut).toBe(3);
    expect(found.symbols[0]?.uses).toHaveLength(2);

    const few = await mapped(setup, memoryCodeMapStore(), { maxFiles: 2 });
    expect(
      (await few.codeMap.usesOf({ ...few.at(few.head), symbols })).leftOut,
    ).toBe(7);
  });

  it("keeps what it parsed when it is stopped part-way", async () => {
    setup = await searchedRepository(files);
    const store = memoryCodeMapStore();
    const stop = new AbortController();
    const parser = createFileParser();
    let count = 0;
    const { at, head } = await mapped(setup, store);
    await expect(
      createCodeMap({
        store,
        parser: () => ({
          async parse(text, dialect, signal) {
            const facts = await parser.parse(text, dialect, signal);
            count += 1;
            if (count === 3) {
              stop.abort(new Error("stopped"));
            }
            return facts;
          },
          close: () => parser.close(),
        }),
      }).map({ ...at(head), signal: stop.signal }),
    ).rejects.toThrow("stopped");
    const again = await mapped(setup, store);
    await again.codeMap.map(at(head));
    expect(again.parsed).toHaveLength(2);
  });
});
