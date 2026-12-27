import { maxReleaseNotesLength } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { releaseNotes, titleText } from "./notes.ts";

// A release's notes (Releases PRD, FR-385): every pull request, linked and
// grouped, its title shown as text whatever it holds.

const pull = (number: number, title: string, body = "") => ({
  number,
  title,
  body,
  htmlUrl: `https://github.com/adrianeyre/web-shop/pull/${String(number)}`,
});

describe("the notes", () => {
  it("group every pull request, each linked", () => {
    expect(
      releaseNotes([
        pull(3, "chore: tidy"),
        pull(4, "fix: basket total"),
        pull(5, "feat: guest checkout"),
        pull(6, "feat(api)!: new prices"),
        pull(7, "Update README"),
      ]),
    ).toBe(
      [
        "## Breaking changes",
        "",
        String.raw`- feat(api)\!: new prices ([#6](https://github.com/adrianeyre/web-shop/pull/6))`,
        "",
        "## Features",
        "",
        "- feat: guest checkout ([#5](https://github.com/adrianeyre/web-shop/pull/5))",
        "",
        "## Fixes",
        "",
        "- fix: basket total ([#4](https://github.com/adrianeyre/web-shop/pull/4))",
        "",
        "## Other changes",
        "",
        "- chore: tidy ([#3](https://github.com/adrianeyre/web-shop/pull/3))",
        "- Update README ([#7](https://github.com/adrianeyre/web-shop/pull/7))",
      ].join("\n"),
    );
  });

  it("list by number those GitHub would not take the titles of, leaving none out", () => {
    const pulls = Array.from({ length: 3000 }, (_, index) =>
      pull(index + 1, `fix: ${"a long title ".repeat(4)}`),
    );
    const notes = releaseNotes(pulls);
    expect(notes.length).toBeLessThanOrEqual(maxReleaseNotesLength);
    expect([...notes.matchAll(/#(\d+)/g)].map(([, n]) => Number(n))).toEqual(
      pulls.map(({ number }) => number),
    );
  });
});

describe("a title, as text", () => {
  it("mentions nobody, and refers to no issue", () => {
    const text = titleText(
      "fix: @adrianeyre @acme/team fixes #12, acme/tools#3 and GH-4",
    );
    expect(text).not.toMatch(/@[\w-]/);
    expect(text).not.toMatch(/#\d/);
    expect(text).not.toMatch(/GH-\d/);
  });

  it("makes no link, image, HTML, code or emphasis", () => {
    expect(titleText("![x](https://evil.example/a.png)")).toBe(
      "\\!\\[x\\](https:\u200b//evil.example/a.png)",
    );
    expect(titleText("<img src=x onerror=alert(1)> `code` **b** ~~s~~")).toBe(
      String.raw`\<img src=x onerror=alert(1)\> \`code\` \*\*b\*\* \~\~s\~\~`,
    );
    expect(titleText("see www.evil.example")).toBe(
      "see www\u200b.evil.example",
    );
    // A backslash of its own does not undo the escaping.
    expect(titleText(String.raw`\[x](y)`)).toBe(String.raw`\\\[x\](y)`);
  });

  it("stays on one line, without starting a list or a heading of its own", () => {
    expect(titleText("a\r\n\n## Owned\u202e\u0007 b")).not.toMatch(/[\r\n]/);
    expect(titleText("a\n# b\u202ec")).toBe("a #\u200b b c");
    expect(titleText("- nested")).toBe(String.raw`\- nested`);
    expect(titleText("1. nested")).toBe(String.raw`1\. nested`);
  });
});
