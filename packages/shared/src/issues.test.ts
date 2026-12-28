import { describe, expect, it } from "vitest";

import { issuesPath, issuesPlaceOf, type IssuesPlace } from "./issues.ts";

const read = (path: string): IssuesPlace =>
  issuesPlaceOf(
    Object.fromEntries(new URL(path, "http://office.test").searchParams),
  );

describe("the Issues page's address (Issues page PRD, FR-788, FR-795)", () => {
  it("is /issues with nothing chosen", () => {
    expect(issuesPath()).toBe("/issues");
    expect(read("/issues")).toEqual({ filters: {} });
  });

  it("keeps the Floor, the search, every filter, the order and the panel", () => {
    const place: IssuesPlace = {
      floorId: "web-shop",
      filters: {
        text: "basket & total",
        state: "not_started",
        stage: "needs-qa",
        agent: "ada",
        label: "good first issue",
        size: "small",
        batch: 4,
        openedBy: "someone",
      },
      sort: "changed",
      descending: true,
      open: { floorId: "web-shop", issue: 41 },
    };
    expect(read(issuesPath(place))).toEqual(place);
  });

  it("leaves out whatever is not right in an address", () => {
    expect(
      read("/issues?state=soon&stage=x&size=huge&batch=-1&sort=y&issue=web"),
    ).toEqual({ filters: {} });
  });
});
