import { describe, expect, it } from "vitest";

import {
  isWorkTime,
  nextOpening,
  openingText,
  openingsFrom,
  workHoursSchema,
  workHoursText,
  type WorkHours,
} from "./work-hours.ts";

// Work Hours (Capacity and forecasts PRD, FR-236): hours past midnight, and
// across both clock changes, open and close at the right time.

const zone = "Europe/London";
const everyDay = (from: string, to: string): NonNullable<WorkHours> =>
  [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, from, to }));
const utc = (text: string) => new Date(`${text}Z`);

describe("Work Hours", () => {
  it("are any time when there are none", () => {
    expect(isWorkTime(null, utc("2026-12-26T12:00:00"), zone)).toBe(true);
    expect(nextOpening(null, utc("2026-12-26T12:00:00"), zone)).toBeUndefined();
    expect(workHoursText(null)).toBe("Any time");
  });

  it("open at their start and close at their end, to the instant", () => {
    const hours = everyDay("09:00", "17:00");
    expect(isWorkTime(hours, utc("2026-12-26T08:59:59.999"), zone)).toBe(false);
    expect(isWorkTime(hours, utc("2026-12-26T09:00:00"), zone)).toBe(true);
    expect(isWorkTime(hours, utc("2026-12-26T16:59:59.999"), zone)).toBe(true);
    expect(isWorkTime(hours, utc("2026-12-26T17:00:00"), zone)).toBe(false);
    expect(nextOpening(hours, utc("2026-12-26T17:00:00"), zone)).toEqual(
      utc("2026-12-27T09:00:00"),
    );
  });

  it("past midnight stay open into the next day, and belong to the day they start on", () => {
    // Fridays only (2026-12-25 is a Friday).
    const hours: WorkHours = [{ day: 5, from: "19:00", to: "07:00" }];
    expect(isWorkTime(hours, utc("2026-12-25T18:59:00"), zone)).toBe(false);
    expect(isWorkTime(hours, utc("2026-12-25T19:00:00"), zone)).toBe(true);
    expect(isWorkTime(hours, utc("2026-12-26T00:00:00"), zone)).toBe(true);
    expect(isWorkTime(hours, utc("2026-12-26T06:59:00"), zone)).toBe(true);
    expect(isWorkTime(hours, utc("2026-12-26T07:00:00"), zone)).toBe(false);
    // Saturday evening is not Friday's.
    expect(isWorkTime(hours, utc("2026-12-26T20:00:00"), zone)).toBe(false);
    expect(nextOpening(hours, utc("2026-12-26T20:00:00"), zone)).toEqual(
      utc("2027-01-01T19:00:00"),
    );
  });

  it("from a time to the same time are the whole day round", () => {
    const hours = everyDay("00:00", "00:00");
    expect(isWorkTime(hours, utc("2026-12-26T00:00:00"), zone)).toBe(true);
    expect(isWorkTime(hours, utc("2026-12-26T23:59:00"), zone)).toBe(true);
    expect(openingsFrom(hours, utc("2026-12-26T12:00:00"), zone)).toHaveLength(
      1,
    );
  });

  it("keep the wall clock's times when the clocks go forward (2027-03-28, 01:00 to 02:00)", () => {
    const hours = everyDay("19:00", "07:00");
    // Saturday 19:00 GMT to Sunday 07:00 BST: eleven hours.
    expect(openingsFrom(hours, utc("2027-03-27T20:00:00"), zone)[0]).toEqual({
      opens: utc("2027-03-27T19:00:00"),
      closes: utc("2027-03-28T06:00:00"),
    });
    expect(nextOpening(hours, utc("2027-03-28T06:00:00"), zone)).toEqual(
      utc("2027-03-28T18:00:00"),
    );
    // A time the clocks skip opens at the same time after the change.
    expect(
      nextOpening(everyDay("01:30", "05:00"), utc("2027-03-28T00:00:00"), zone),
    ).toEqual(utc("2027-03-28T01:30:00"));
  });

  it("keep the wall clock's times when the clocks go back (2026-10-25, 02:00 to 01:00)", () => {
    const hours = everyDay("19:00", "07:00");
    // Saturday 19:00 BST to Sunday 07:00 GMT: thirteen hours.
    expect(openingsFrom(hours, utc("2026-10-24T20:00:00"), zone)[0]).toEqual({
      opens: utc("2026-10-24T18:00:00"),
      closes: utc("2026-10-25T07:00:00"),
    });
    expect(nextOpening(hours, utc("2026-10-25T07:00:00"), zone)).toEqual(
      utc("2026-10-25T19:00:00"),
    );
    // Of a time the clocks repeat, the first.
    expect(
      nextOpening(everyDay("01:30", "05:00"), utc("2026-10-24T23:00:00"), zone),
    ).toEqual(utc("2026-10-25T00:30:00"));
  });

  it("follow the Office's time zone", () => {
    const hours = everyDay("09:00", "17:00");
    expect(
      isWorkTime(hours, utc("2026-12-26T15:00:00"), "America/New_York"),
    ).toBe(true);
    expect(
      isWorkTime(hours, utc("2026-12-26T12:00:00"), "America/New_York"),
    ).toBe(false);
  });

  it("say when work next starts", () => {
    const now = utc("2026-12-26T12:00:00");
    expect(openingText(utc("2026-12-26T19:00:00"), now, zone)).toBe("19:00");
    expect(openingText(utc("2026-12-27T19:00:00"), now, zone)).toBe(
      "tomorrow at 19:00",
    );
    expect(openingText(utc("2026-12-28T19:00:00"), now, zone)).toBe(
      "Monday at 19:00",
    );
    expect(workHoursText([{ day: 1, from: "19:00", to: "07:00" }])).toBe(
      "Mon 19:00–07:00 (next day)",
    );
  });

  it("refuse a day given twice, no day at all, and a time that is not one", () => {
    const day = { day: 1, from: "19:00", to: "07:00" };
    expect(workHoursSchema.safeParse([day, day]).success).toBe(false);
    expect(workHoursSchema.safeParse([]).success).toBe(false);
    expect(workHoursSchema.safeParse([{ ...day, from: "25:00" }]).success).toBe(
      false,
    );
    expect(
      workHoursSchema.parse([{ ...day, day: 3 }, day])?.map(({ day }) => day),
    ).toEqual([1, 3]);
  });
});
