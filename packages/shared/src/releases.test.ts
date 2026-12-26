import { describe, expect, it } from "vitest";

import {
  maxReleaseNotesLength,
  parseReleaseVersion,
  releaseApprovalSchema,
  releaseTag,
  releaseVersionText,
} from "./releases.ts";

// A release's version (Releases PRD, FR-346, FR-348): three numbers, in the
// form the last release's tag has.

describe("a release's version", () => {
  it.each(["v1.2.3", "1.2.3", "v0.1.0", "10.20.30"])("reads %s", (text) => {
    const version = parseReleaseVersion(text);
    expect(version).toBeDefined();
    if (version !== undefined) {
      expect(releaseVersionText(version)).toBe(text);
    }
  });

  it.each([
    "",
    "1.2",
    "v1",
    "1.2.3.4",
    "01.2.3",
    "1.2.3-rc.1",
    "1.2.3+build",
    "V1.2.3",
    "web-shop@1.2.3",
    "v1.2.3\nv1.2.4",
    "../v1.2.3",
    "1.2.99999999999999999999",
  ])("does not read %j", (text) => {
    expect(parseReleaseVersion(text)).toBeUndefined();
  });

  it("keeps the last release's form, whichever way it is typed", () => {
    expect(releaseTag("2.0.0", "v1.4.2")).toBe("v2.0.0");
    expect(releaseTag(" v2.0.0 ", "1.4.2")).toBe("2.0.0");
    expect(releaseTag("1.0.0", null)).toBe("1.0.0");
    expect(releaseTag("v1.0.0", null)).toBe("v1.0.0");
  });
});

describe("approving", () => {
  const approval = { version: "v1.5.0", notes: "", releaseAnyway: false };

  it("takes a version, notes and whether to release anyway", () => {
    expect(releaseApprovalSchema.parse(approval)).toEqual(approval);
  });

  it("refuses a pre-release, saying what to give", () => {
    const result = releaseApprovalSchema.safeParse({
      ...approval,
      version: "v1.5.0-rc.1",
    });
    expect(result.error?.issues[0]?.message).toContain("such as v1.5.0");
  });

  it("refuses notes longer than GitHub takes", () => {
    expect(
      releaseApprovalSchema.safeParse({
        ...approval,
        notes: "x".repeat(maxReleaseNotesLength + 1),
      }).success,
    ).toBe(false);
  });
});
