import { describe, expect, it } from "vitest";

import {
  isOwnerNoteFromAiOffice,
  maxOwnerNote,
  ownerCommentText,
  sendBackToCoderRequestSchema,
} from "./owner-comments.ts";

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

describe("a note sent back to the coder from AI Office (FR-189)", () => {
  it("is recognised by its heading, as the App posts it", () => {
    expect(
      isOwnerNoteFromAiOffice("From the Owner, via AI Office:\n\n> Show it"),
    ).toBe(true);
    expect(isOwnerNoteFromAiOffice("\n From the Owner, via AI Office:")).toBe(
      true,
    );
    expect(isOwnerNoteFromAiOffice("@ai-office From the Owner")).toBe(false);
    expect(isOwnerNoteFromAiOffice("> From the Owner, via AI Office:")).toBe(
      false,
    );
  });

  it("takes a note of 1 to 2,000 characters, trimmed", () => {
    expect(
      sendBackToCoderRequestSchema.parse({ note: "  Show the message. " }),
    ).toEqual({ note: "Show the message." });
    expect(
      sendBackToCoderRequestSchema.safeParse({ note: "x".repeat(maxOwnerNote) })
        .success,
    ).toBe(true);
    for (const note of ["", "   ", "x".repeat(maxOwnerNote + 1)]) {
      expect(sendBackToCoderRequestSchema.safeParse({ note }).success).toBe(
        false,
      );
    }
    expect(sendBackToCoderRequestSchema.safeParse({}).success).toBe(false);
  });
});
