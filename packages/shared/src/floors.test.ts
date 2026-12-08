import { describe, expect, it } from "vitest";

import {
  defaultFloorSettings,
  defaultRoundCap,
  floorSettingsUpdateSchema,
  maxRoundCap,
} from "./floors.ts";

// A Floor's settings (PRD FR-7, FR-28): the Round Cap's limits and the
// stall detection switch, and what a new Floor starts with.

const problems = (value: unknown): string[] => {
  const parsed = floorSettingsUpdateSchema.safeParse(value);
  return parsed.success
    ? []
    : parsed.error.issues.map(({ message }) => message);
};

describe("a Floor's Round Cap", () => {
  it("is 1 to 100, 10 for a new Floor", () => {
    expect(maxRoundCap).toBe(100);
    expect(defaultRoundCap).toBe(10);
    expect(defaultFloorSettings.roundCap).toBe(10);
    expect(problems({ roundCap: 1 })).toEqual([]);
    expect(problems({ roundCap: 100 })).toEqual([]);
  });

  it("refuses 0, 101 and fractions, saying why", () => {
    expect(problems({ roundCap: 0 })).toEqual(["The Round Cap is at least 1."]);
    expect(problems({ roundCap: 101 })).toEqual([
      "The Round Cap is at most 100.",
    ]);
    expect(problems({ roundCap: 2.5 })).toEqual([
      "The Round Cap is a whole number of rounds.",
    ]);
  });
});

describe("a Floor's stall detection", () => {
  it("is on for a new Floor, and can be turned off", () => {
    expect(defaultFloorSettings.stallDetection).toBe(true);
    expect(floorSettingsUpdateSchema.parse({ stallDetection: false })).toEqual({
      stallDetection: false,
    });
    expect(problems({ stallDetection: "off" })).toHaveLength(1);
  });
});
