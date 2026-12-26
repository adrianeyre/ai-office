import { describe, expect, it } from "vitest";

import {
  extractOf,
  matchesWords,
  searchWordsOf,
  wordsOf,
} from "./office-search.ts";

describe("the words of a search (FR-328)", () => {
  it("splits on anything but letters and digits, without case", () => {
    expect(wordsOf("Round-Cap: src/basket_total.ts, ÉTÉ #214")).toEqual([
      "round",
      "cap",
      "src",
      "basket",
      "total",
      "ts",
      "été",
      "214",
    ]);
    expect(searchWordsOf("the THE cat")).toEqual(["the", "cat"]);
    expect(searchWordsOf(" '&|!:* ")).toEqual([]);
  });

  it("needs every word, as a word or the start of one, in any order", () => {
    const text = "Rounding the basket's total";
    expect(matchesWords(text, ["tot", "round"])).toBe(true);
    expect(matchesWords(text, ["ounding"])).toBe(false);
    expect(matchesWords(text, ["round", "price"])).toBe(false);
  });
});

describe("a result's extract (FR-330)", () => {
  it("is one line around the first word found", () => {
    expect(extractOf("One\n two  three", ["two"])).toBe("One two three");
    const long = `${"before ".repeat(40)}needle ${"after ".repeat(60)}`;
    const extract = extractOf(long, ["need"]);
    expect(extract).toMatch(/^… (?:before )+needle after/);
    expect(extract.endsWith(" …")).toBe(true);
    expect(extract.length).toBeLessThan(230);
    expect(extractOf("Nothing here", ["zebra"])).toBe("Nothing here");
  });
});
