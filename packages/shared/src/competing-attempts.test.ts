import { describe, expect, it } from "vitest";

import {
  attemptChoiceSchema,
  competingAttemptsSettingsSchema,
  defaultCompetingAttempts,
} from "./competing-attempts.ts";
import { configurationFloorSchema } from "./configuration.ts";
import { floorSettingsSchema } from "./floors.ts";

// A Floor's Competing Attempts setting (its PRD, FR-537): off by default,
// two attempts by default and three at most, each by another Model.

const opus = { aiProvider: "Claude", model: "claude-opus-5-6" };
const gpt = { aiProvider: "ChatGPT", model: "gpt-5.5" };
const sonnet = { aiProvider: "Claude", model: "claude-sonnet-5-6" };

const problemOf = (settings: object): string | undefined =>
  competingAttemptsSettingsSchema.safeParse(settings).error?.issues[0]?.message;

describe("the Competing Attempts setting", () => {
  it("is off, with two attempts, until the Owner changes it", () => {
    expect(defaultCompetingAttempts).toEqual({
      mode: "off",
      attempts: 2,
      models: [],
    });
    expect(problemOf(defaultCompetingAttempts)).toBeUndefined();
  });

  it("is off for a Floor of a configuration file from before it", () => {
    expect(
      configurationFloorSchema.shape.competingAttempts.parse(undefined),
    ).toEqual(defaultCompetingAttempts);
  });

  it.each([
    { mode: "large", attempts: 2, models: [opus, gpt] },
    { mode: "picked", attempts: 3, models: [opus, gpt, sonnet] },
    // Off, it keeps what was chosen before.
    { mode: "off", attempts: 3, models: [opus, gpt] },
  ])("takes %j", (settings) => {
    expect(problemOf(settings)).toBeUndefined();
  });

  it.each([
    [
      { mode: "large", attempts: 4, models: [opus, gpt, sonnet] },
      "Make at most 3 attempts.",
    ],
    [
      { mode: "large", attempts: 1, models: [opus] },
      "Make at least 2 attempts.",
    ],
    [
      { mode: "large", attempts: 2, models: [opus] },
      "Choose a Model for each attempt.",
    ],
    [
      { mode: "picked", attempts: 2, models: [opus, opus] },
      "Give each Model once.",
    ],
    [
      { mode: "always", attempts: 2, models: [opus, gpt] },
      "Competing Attempts are off, large or picked.",
    ],
  ])("refuses %j", (settings, problem) => {
    expect(problemOf(settings)).toBe(problem);
    expect(
      floorSettingsSchema.partial().safeParse({ competingAttempts: settings })
        .success,
    ).toBe(false);
  });
});

it("reads a choice only with a letter and a reason", () => {
  expect(
    attemptChoiceSchema.safeParse({ choice: "A", reason: "Simpler." }).success,
  ).toBe(true);
  expect(
    attemptChoiceSchema.safeParse({ choice: "D", reason: "Simpler." }).success,
  ).toBe(false);
  expect(attemptChoiceSchema.safeParse({ choice: "A" }).success).toBe(false);
});
