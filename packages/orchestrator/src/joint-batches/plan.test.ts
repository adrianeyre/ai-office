import { maxJointFloors, type JointPlanDraft } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import type { FloorRecord } from "../floors/store.ts";
import {
  checkedJointPlan,
  heldBack,
  jointFloorsOf,
  type JointPlanBasis,
} from "./plan.ts";
import type { JointIssueRecord, JointPlanItem } from "./store.ts";

// What plain code settles of a Joint Batch (its PRD, §8): the Floors named,
// the refusals, whether a combined Plan can be worked, and what waits when
// an issue fails.

const floor = (id: string, name = id, archived = false): FloorRecord =>
  ({
    id,
    name,
    repository: `adrianeyre/${id}`,
    defaultBranch: "main",
    archivedAt: archived ? new Date() : null,
  }) as FloorRecord;

const api = floor("api");
const shop = floor("web-shop", "Web Shop");
const mobile = floor("mobile");
const admin = floor("admin");
const all = [api, shop, mobile, admin, floor("old", "old", true)];

const named = (names: readonly string[], goal = "add gift cards") =>
  jointFloorsOf(api, { names, goal }, all);

describe("the Floors a Goal names (FR-323, FR-324)", () => {
  it("are matched by name or id, whatever their case, the leading one first and once", () => {
    const read = named(["web shop", "WEB-SHOP", "api", "mobile"]);
    expect(read.ok && read.floors.map(({ id }) => id)).toEqual([
      "api",
      "web-shop",
      "mobile",
    ]);
  });

  it.each([
    [["web-shop", "mobile", "admin"], "names 4"],
    [["old"], 'No Floor in use is called "old"'],
    [["web-shp"], 'No Floor in use is called "web-shp"'],
    [[], "Name at least one Floor besides api"],
  ])("refuses %j", (names, why) => {
    const read = named(names);
    expect(read.ok ? "" : read.hint).toContain(why);
  });

  it("asks for the id of one of two Floors of the same name", () => {
    const read = jointFloorsOf(api, { names: ["shop"], goal: "tidy" }, [
      api,
      floor("a", "Shop"),
      floor("b", "Shop"),
    ]);
    expect(read.ok ? "" : read.hint).toContain("by its id, a or b");
  });

  it("allows at most three", () => {
    expect(maxJointFloors).toBe(3);
  });
});

const basis: JointPlanBasis = {
  floors: [api, shop],
  unstarted: [],
  started: [],
  nextKey: 1,
};

const draft = (
  ...issues: readonly {
    id: string;
    floor?: string;
    dependsOn?: string[];
  }[]
): JointPlanDraft => ({
  decision: "plan",
  summary: "The Plan.",
  issues: issues.map((issue) => ({
    title: `Do ${issue.id}`,
    body: "Build it.",
    acceptanceCriteria: ["It works."],
    files: [],
    floor: "api",
    dependsOn: [],
    ...issue,
  })),
});

const problemOf = (plan: JointPlanDraft, on = basis): string => {
  const checked = checkedJointPlan(plan, on);
  return checked.ok ? "" : checked.problem;
};

describe("a combined Plan (FR-326)", () => {
  it("is put in an order where each issue comes after what it depends on", () => {
    const checked = checkedJointPlan(
      draft(
        { id: "page", floor: "Web Shop", dependsOn: ["route"] },
        { id: "route" },
        { id: "footer", floor: "web-shop" },
      ),
      basis,
    );
    expect(
      checked.ok &&
        checked.value.map(({ key, title, floorId, dependsOn }) => ({
          key,
          title,
          floorId,
          dependsOn,
        })),
    ).toEqual([
      { key: 2, title: "Do route", floorId: "api", dependsOn: [] },
      { key: 1, title: "Do page", floorId: "web-shop", dependsOn: [2] },
      { key: 3, title: "Do footer", floorId: "web-shop", dependsOn: [] },
    ]);
  });

  it("is refused with an unnamed Floor, an unknown dependency, an id twice or a circle", () => {
    expect(problemOf(draft({ id: "a", floor: "mobile" }))).toContain(
      "which the Owner did not name: plan only for api, Web Shop",
    );
    expect(problemOf(draft({ id: "a", dependsOn: ["b"] }))).toContain(
      'depends on "b", which is not an issue of the Plan',
    );
    expect(problemOf(draft({ id: "a" }, { id: "A" }))).toContain(
      "planned twice",
    );
    expect(
      problemOf(
        draft(
          { id: "a", dependsOn: ["c"] },
          { id: "b", floor: "web-shop", dependsOn: ["a"] },
          { id: "c", dependsOn: ["b"] },
          { id: "d" },
        ),
      ),
    ).toContain('in a circle: "Do a", "Do b", "Do c"');
    expect(problemOf(draft({ id: "a", dependsOn: ["a"] }))).toContain(
      "in a circle",
    );
  });

  it("keeps an issue filed as it is, and never plans one that started again (FR-333)", () => {
    const filed: JointPlanItem = {
      key: 2,
      floorId: "web-shop",
      title: "As filed",
      body: "As filed.",
      acceptanceCriteria: ["As filed."],
      dependsOn: [1],
      files: [],
    };
    const again = { ...basis, unstarted: [filed], started: [1], nextKey: 3 };
    const checked = checkedJointPlan(
      draft(
        { id: "new", dependsOn: ["J1"] },
        { id: "J2", floor: "web-shop", dependsOn: ["new"] },
      ),
      again,
    );
    expect(checked.ok && checked.value[1]).toEqual({
      ...filed,
      dependsOn: [3],
    });
    expect(problemOf(draft({ id: "J1" }), again)).toContain("has started");
    expect(problemOf(draft({ id: "J2" }), again)).toContain(
      "filed on another Floor",
    );
  });
});

describe("what a failure holds back (FR-332)", () => {
  const item = (key: number, ...dependsOn: number[]): JointPlanItem => ({
    key,
    floorId: "api",
    title: `Issue ${String(key)}`,
    body: "",
    acceptanceCriteria: [],
    dependsOn,
    files: [],
  });
  const issue = (
    key: number,
    state: JointIssueRecord["state"],
    version = 1,
  ): JointIssueRecord => ({
    jointBatchId: 1,
    key,
    version,
    floorId: "api",
    issue: key,
    url: "https://github.com/adrianeyre/api/issues/1",
    batchId: 1,
    state,
    pullRequest: null,
    mergeSha: null,
  });
  const items = [item(1), item(2, 1), item(3, 2), item(4), item(5, 4)];

  it("is what depends on it, directly or not", () => {
    expect(
      heldBack(items, 1, [
        issue(1, "failed"),
        issue(2, "waiting"),
        issue(3, "waiting"),
        issue(4, "working"),
        issue(5, "waiting"),
      ]),
    ).toMatchObject({ failed: [{ key: 1 }], waiting: [2, 3] });
  });

  it("is nothing without a failure, and nothing for one planned around", () => {
    expect(
      heldBack(items, 1, [issue(1, "merged"), issue(2, "waiting")]).failed,
    ).toEqual([]);
    expect(
      heldBack([item(6)], 2, [issue(1, "failed", 1), issue(6, "working", 2)])
        .failed,
    ).toEqual([]);
  });

  it("counts an issue the Owner skipped only while something waits for it", () => {
    expect(
      heldBack(items, 1, [issue(1, "dropped"), issue(2, "waiting")]).waiting,
    ).toEqual([2, 3]);
    expect(heldBack([item(1)], 1, [issue(1, "dropped")]).failed).toEqual([]);
  });
});
