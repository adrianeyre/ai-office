import { describe, expect, it } from "vitest";

import { ownerCommentText } from "./owner-comments.ts";

// What an Owner Comment starts with (ADR 0022): `@ai-office`, in any case,
// after any whitespace, and not as the start of a longer name.

describe("an Owner Comment's prefix", () => {
  it.each([
    ["@ai-office use GBP", "use GBP"],
    ["@AI-OFFICE use GBP", "use GBP"],
    ["@Ai-Office\n\nuse GBP\n", "use GBP"],
    ["   \n\t@ai-office use GBP", "use GBP"],
    ["@ai-office, use GBP", ", use GBP"],
    ["@ai-office", ""],
  ])("takes %j", (body, text) => {
    expect(ownerCommentText(body)).toBe(text);
  });

  it.each([
    "use GBP",
    "Please @ai-office use GBP",
    "@ai-officer use GBP",
    "@ai-office-bot use GBP",
    "@ai-office_bot use GBP",
    "ai-office use GBP",
    "> @ai-office use GBP",
    "From the Owner, via AI Office:\n\n@ai-office use GBP",
    "",
  ])("passes over %j", (body) => {
    expect(ownerCommentText(body)).toBeUndefined();
  });
});
