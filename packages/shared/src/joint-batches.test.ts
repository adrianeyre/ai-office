import { describe, expect, it } from "vitest";

import {
  asksForJointBatch,
  jointBatchActions,
  noticeActionSchema,
  readJointGoal,
} from "./index.ts";

// Reading "/goal across <Floor>, <Floor>: <Goal>" (Joint Batches PRD,
// FR-323).

describe("a Goal across Floors", () => {
  it("is read as the names typed and the Goal", () => {
    expect(readJointGoal("across web-shop: add gift cards")).toEqual({
      names: ["web-shop"],
      goal: "add gift cards",
    });
    expect(readJointGoal("Across Web Shop ,mobile,: fix: the\nbasket")).toEqual(
      { names: ["Web Shop", "mobile"], goal: "fix: the\nbasket" },
    );
    expect(readJointGoal("across web-shop:")).toEqual({
      names: ["web-shop"],
      goal: "",
    });
  });

  it("is told from a Goal of one Floor", () => {
    for (const words of [
      "add gift cards",
      "use the new button across all pages",
      "across all pages, use the new button",
      "acrosstic: tidy",
      "",
    ]) {
      expect(readJointGoal(words)).toBeUndefined();
    }
    expect(asksForJointBatch("/goal across api: tidy")).toBe(true);
    expect(asksForJointBatch("across api: tidy")).toBe(true);
    expect(asksForJointBatch("/goal tidy")).toBe(false);
  });

  it("offers actions the Notice Board can take", () => {
    for (const id of Object.values(jointBatchActions)) {
      expect(noticeActionSchema.parse({ id, label: "Do it" }).id).toBe(id);
    }
  });
});
