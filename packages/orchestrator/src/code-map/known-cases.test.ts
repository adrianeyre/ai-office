import { afterEach, describe, expect, it } from "vitest";

import type { DependentCode } from "../review/dependent-code.ts";
import {
  searchedRepository,
  type SearchedRepository,
} from "../review/dependent-code.testing.ts";
import { createCodeMap } from "./code-map.ts";
import { knownCases, type KnownCase } from "./known-cases.testing.ts";
import { memoryCodeMapStore } from "./store.ts";

// The Code Map against text matching, on the known cases (Code Map PRD,
// FR-535): more of the true uses, and fewer false ones.

let setup: SearchedRepository | undefined;
afterEach(async () => {
  await setup?.close();
  setup = undefined;
});

interface Score {
  readonly right: number;
  readonly wrong: number;
  readonly missed: number;
}

const score = (found: DependentCode, { uses }: KnownCase): Score => {
  if (found.status !== "searched") {
    throw new Error(found.reason);
  }
  expect(found.notes).toBeUndefined();
  const places = found.names.flatMap(({ lines, matches }) => {
    // Every match is shown, so every match is counted.
    expect(lines).toHaveLength(matches);
    return lines.map(({ path, line }) => `${path}:${String(line)}`);
  });
  const right = places.filter((place) => uses.includes(place)).length;
  return {
    right,
    wrong: places.length - right,
    missed: uses.length - right,
  };
};

/** Both methods over one case. */
const both = async (
  known: KnownCase,
): Promise<{ readonly text: Score; readonly map: Score }> => {
  setup = await searchedRepository(known.files);
  const text = score(await setup.find(known.change), known);
  const map = score(
    await setup.find(
      known.change,
      { floorId: "web-shop" },
      { codeMap: createCodeMap({ store: memoryCodeMapStore() }) },
    ),
    known,
  );
  await setup.close();
  setup = undefined;
  return { text, map };
};

describe("the known cases", () => {
  it.each(knownCases)("$name", async (known) => {
    const { text, map } = await both(known);
    expect(map).toEqual({ right: known.uses.length, wrong: 0, missed: 0 });
    // Each case is one text matching gets wrong.
    expect(text.wrong + text.missed).toBeGreaterThan(0);
  });

  it("have more true uses found by the map than by text, and fewer false ones", async () => {
    const total = { text: [0, 0, 0], map: [0, 0, 0] };
    for (const known of knownCases) {
      const scores = await both(known);
      for (const method of ["text", "map"] as const) {
        const { right, wrong, missed } = scores[method];
        total[method] = [right, wrong, missed].map(
          (value, index) => value + (total[method][index] ?? 0),
        );
      }
    }
    // Right, wrong and missed.
    expect(total).toMatchInlineSnapshot(`
      {
        "map": [
          24,
          0,
          0,
        ],
        "text": [
          17,
          26,
          7,
        ],
      }
    `);
    expect(total.map[0]).toBeGreaterThan(total.text[0] ?? 0);
    expect(total.map[1]).toBeLessThan(total.text[1] ?? 0);
  });
});
