import { describe, expect, it } from "vitest";

import { leftOut, outsideParts, pieces, withoutContents } from "./contents.ts";

// What is taken out of what a Manager writes before it leaves AI Office
// (Telegram PRD, FR-716).

const secretLine = "const price = basket.total * rate;";

describe("taking code out of what is sent", () => {
  it.each([
    ["a fenced block", `Here:\n\`\`\`ts\n${secretLine}\n\`\`\`\nDone.`],
    ["a block with tildes", `Here:\n~~~\n${secretLine}\n~~~\nDone.`],
    [
      "a block in a list",
      `- Here:\n  \`\`\`\n  ${secretLine}\n  \`\`\`\nDone.`,
    ],
    ["a quoted block", `> \`\`\`\n> ${secretLine}\n> \`\`\`\nDone.`],
    ["a block nobody closed", `Here:\n\`\`\`ts\n${secretLine}\nmore`],
    ["a fence within a line", `Here: \`\`\`${secretLine}\`\`\` Done.`],
    ["HTML's own", `Here: <pre>${secretLine}\n</pre> Done.`],
    ["an indented block", `Here:\n\n    ${secretLine}\n    more\n\nDone.`],
    ["long code in a line", `Run \`${secretLine} ${secretLine}\` now.`],
    [
      "a diff",
      `Here:\ndiff --git a/x.ts b/x.ts\nindex 1a2b3c4..5d6e7f8 100644\n--- a/x.ts\n+++ b/x.ts\n@@ -1,2 +1,2 @@\n-old\n+${secretLine}\n\nDone.`,
    ],
    ["a diff's part alone", `@@ -1,2 +1,2 @@\n+${secretLine}\nDone.`],
    [
      "a file nobody fenced",
      `The file:\nimport { a } from "./a.ts";\n\nexport function b() {\n  ${secretLine}\n}\nDone.`,
    ],
    [
      "a numbered listing",
      `The file:\n1 | import x\n2 | ${secretLine}\n3 | end\nDone.`,
    ],
    [
      "an environment file",
      `It has:\nAPI_URL=x\nPRICE_RATE=basket.total\nDone.`,
    ],
  ])("takes out %s", (_name, text) => {
    const { text: left, removed } = withoutContents(text);
    expect(removed).toBe(true);
    expect(left).toContain(leftOut);
    expect(left).not.toContain("basket.total");
  });

  it("leaves words, lists, short names and links alone", () => {
    const text = [
      "Two things are in flight:",
      "- #41, the sale banner: Ada works on it;",
      "- #42, `checkout.ts` needs a review",
      "",
      "1. Which currency?",
      "   Recommended: GBP",
      "",
      "https://office.example.com/floors/web-shop/manager",
    ].join("\n");
    expect(withoutContents(text)).toEqual({ text, removed: false });
  });
});

describe("splitting to fit", () => {
  it("cuts at a line or a word, and loses nothing", () => {
    const words = Array.from({ length: 400 }, (_, i) => `word${String(i)}`);
    const parts = pieces(words.join(" "), 500);
    expect(parts.every((part) => part.length <= 500)).toBe(true);
    expect(parts.join(" ").split(" ")).toEqual(words);
  });

  it("begins every message with its Floor's name, and ends with the link", () => {
    const parts = outsideParts(
      "web-shop",
      "word ".repeat(300),
      "https://o.example/x",
      600,
    );
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.startsWith("web-shop\n"))).toBe(true);
    expect(parts.every((part) => part.length <= 600)).toBe(true);
    expect(parts.at(-1)).toContain("AI Office: https://o.example/x");
  });

  it("sends at most five, and says where the rest is", () => {
    const parts = outsideParts("web-shop", "word ".repeat(3000), null, 600);
    expect(parts).toHaveLength(5);
    expect(parts.at(-1)).toContain("The rest is in AI Office");
  });

  it("never splits a character in two", () => {
    expect(pieces("😀".repeat(20), 9).join("")).toBe("😀".repeat(20));
  });
});
