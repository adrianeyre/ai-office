import { describe, expect, it } from "vitest";

import type { BatchRecord, PlanRecord } from "../batches/store.ts";
import type { GrillingSessionRecord } from "../grilling/session.ts";
import { relatedIssues, type RelatedIssuesOptions } from "./related-issues.ts";

// Which issues were made together (Duplicate check PRD, FR-314).

const batch = (id: number, changes: Partial<BatchRecord>): BatchRecord =>
  ({ id, issues: [], chatMessageId: null, ...changes }) as BatchRecord;

const session = (
  id: number,
  slug: string | null,
  filed: readonly (number | null)[],
): GrillingSessionRecord =>
  ({
    id,
    spec: slug === null ? null : { slug },
    issues: {
      drafts: filed.map((number) => ({
        filed: number === null ? null : { number },
      })),
    },
  }) as unknown as GrillingSessionRecord;

const options = (given: {
  batches?: BatchRecord[];
  plans?: Record<number, Pick<PlanRecord, "filed">[]>;
  sessions?: GrillingSessionRecord[];
  groups?: number[][];
}): RelatedIssuesOptions => ({
  batches: {
    list: () => Promise.resolve(given.batches ?? []),
    plans: (id) => Promise.resolve((given.plans?.[id] ?? []) as PlanRecord[]),
  },
  grilling: { list: () => Promise.resolve(given.sessions ?? []) },
  groups: () => Promise.resolve(given.groups ?? []),
});

const of = async (given: Parameters<typeof options>[0], issue: number) =>
  [...(await relatedIssues(options(given), "web-shop", issue))].sort(
    (a, b) => a - b,
  );

describe("the issues made together with one", () => {
  it("are those split from one issue, and that issue, whichever version split it", async () => {
    const given = {
      batches: [batch(1, { issues: [20, 9, 21, 22, 30] })],
      plans: {
        1: [
          { filed: [{ issue: 21, replaces: 20 }] },
          {
            filed: [
              { issue: 21, replaces: 20 },
              { issue: 22, replaces: 20 },
              { issue: 30, replaces: null },
            ],
          },
        ],
      },
    };
    expect(await of(given, 21)).toEqual([20, 22]);
    expect(await of(given, 20)).toEqual([21, 22]);
    // The Owner picked these by command: they may still be duplicates.
    expect(await of(given, 9)).toEqual([]);
  });

  it("are one Spec's, across the sessions that amended it, and one Grilling Session's", async () => {
    const given = {
      sessions: [
        session(1, "saved-cards", [4, null, 5]),
        session(2, "saved-cards", [6]),
        session(3, null, [7, 8]),
        session(4, null, [9]),
      ],
    };
    expect(await of(given, 4)).toEqual([5, 6]);
    expect(await of(given, 7)).toEqual([8]);
    expect(await of(given, 9)).toEqual([]);
  });

  it("are one chat request's or Recurring Goal's, and those of any further group", async () => {
    const given = {
      batches: [
        batch(1, { issues: [1, 2], chatMessageId: 5 }),
        batch(2, { issues: [2, 3], scheduled: true }),
      ],
      groups: [
        [2, 40],
        [50, 51],
      ],
    };
    expect(await of(given, 2)).toEqual([1, 3, 40]);
  });
});
