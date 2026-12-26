import { describe, expect, it } from "vitest";

import {
  durationText,
  forecastText,
  timeRangeText,
  tokenRangeText,
  type Forecast,
} from "./forecast.ts";

const minute = 60_000;
const hour = 60 * minute;

const known = (
  time: [number, number],
  tokens: [number, number],
  delays: ("work_hours" | "token_cap")[] = [],
): Forecast => ({
  known: true,
  time: { low: time[0], high: time[1] },
  tokens: { low: tokens[0], high: tokens[1] },
  delays,
  unsized: [],
});

describe("a Forecast in words", () => {
  it("reads as scenario 4 has it", () => {
    const plan = known([3.1 * hour, 4.9 * hour], [2_020_000, 3_960_000]);
    expect(forecastText(plan, false)).toBe(
      "3 to 5 hours of work, 2M to 4M tokens",
    );
    const left = known([0.96 * hour, 1.3 * hour], [400_000, 700_000]);
    expect(forecastText(left, true)).toBe(
      "about 1 hour left, 400k to 700k tokens",
    );
  });

  it.each([
    [2 * minute, 12 * minute, "5 to 10 minutes"],
    [30 * minute, 2 * hour, "30 minutes to 2 hours"],
    [59 * minute, 61 * minute, "about 1 hour"],
    [26 * hour, 72 * hour, "26 hours to 3 days"],
  ])("puts %i to %i ms as %s", (low, high, text) => {
    expect(timeRangeText({ low, high })).toBe(text);
  });

  it.each([
    [900, 900, "about 900 tokens"],
    [1234, 45_678, "1.2k to 46k tokens"],
    [999_999, 1_250_000, "1M to 1.3M tokens"],
  ])("puts %i to %i tokens as %s", (low, high, text) => {
    expect(tokenRangeText({ low, high })).toBe(text);
  });

  it("does not call time that Work Hours or a cap lengthen work", () => {
    expect(
      forecastText(
        known([10 * hour, 14 * hour], [1000, 1000], ["work_hours"]),
        false,
      ),
    ).toBe("10 to 14 hours, about 1k tokens");
  });

  it("gives no numbers without history", () => {
    expect(
      forecastText(
        { known: false, why: "little_history", sizes: ["large"] },
        false,
      ),
    ).toBe("Not enough history yet");
  });

  it("puts a length of time in words", () => {
    expect(durationText(20_000)).toBe("less than a minute");
    expect(durationText(3 * minute)).toBe("3 minutes");
    expect(durationText(2.2 * hour)).toBe("2 hours");
  });
});
