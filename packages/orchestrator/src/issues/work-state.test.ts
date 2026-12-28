import type { OpenDecision } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import type { WorkItem } from "../work/store.ts";
import {
  compareKeys,
  groupOrder,
  waitReason,
  workStateOf,
  type InBatch,
  type Placed,
  type WaitFacts,
} from "./work-state.ts";

// Work State and the order of each group (Issues page PRD, FR-792, FR-793).

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute));

describe("Work State", () => {
  const nothing = {
    open: true,
    running: false,
    forOwner: false,
    waiting: false,
  };
  it.each([
    ["an open issue nobody has started", {}, "not_started"],
    ["one queued, held or in an open Batch", { waiting: true }, "waiting"],
    ["one an Open Decision is about", { forOwner: true }, "needs_you"],
    ["one an Agent is on", { running: true }, "working"],
    ["a closed one", { open: false }, "closed"],
    [
      "one being worked on that also needs the Owner",
      { running: true, forOwner: true, waiting: true },
      "working",
    ],
    [
      "one that waits, and needs the Owner",
      { forOwner: true, waiting: true },
      "needs_you",
    ],
    [
      "a closed one that is still in an open Batch",
      { open: false, waiting: true },
      "closed",
    ],
    [
      "a closed one that a Notice still asks about",
      { open: false, forOwner: true },
      "needs_you",
    ],
  ] as const)("puts %s in one group", (_name, facts, state) => {
    expect(workStateOf({ ...nothing, ...facts })).toBe(state);
  });
});

const item = (changes: Partial<WorkItem> = {}): WorkItem => ({
  id: 1,
  floorId: "web-shop",
  issue: 1,
  stage: "needs-work",
  agentId: "ada",
  status: "queued",
  priority: "normal",
  createdAt: at(0),
  startedAt: null,
  finishedAt: null,
  ...changes,
});

const batch = (changes: Partial<InBatch> = {}): InBatch => ({
  id: 4,
  awaitingApproval: false,
  onePullRequest: false,
  items: [
    { issue: 1, agentId: "ada", dependsOn: [], reason: "", areas: [] },
    { issue: 2, agentId: "ada", dependsOn: [1], reason: "", areas: [] },
  ] as unknown as InBatch["items"],
  started: new Set([1]),
  ...changes,
});

describe("what a waiting issue waits for", () => {
  const facts: WaitFacts = {
    issue: 2,
    stage: null,
    conflicting: [],
    queued: undefined,
    held: undefined,
    stopped: false,
    behindOwner: false,
    agent: undefined,
    batch: undefined,
    isClosed: () => false,
    now: at(0),
  };
  const ada = { name: "Ada", chosen: false, away: null };
  it.each<[string, Partial<WaitFacts>]>([
    ["Waiting for Ada", { queued: item(), agent: ada }],
    [
      "Waiting for Ada (your choice)",
      { queued: item(), agent: { ...ada, chosen: true } },
    ],
    [
      "Waiting for Ada (your choice), who is paused",
      { queued: item(), agent: { ...ada, chosen: true, away: "is paused" } },
    ],
    [
      "Waiting for Ada. You stopped everything on this Floor",
      { queued: item(), agent: ada, stopped: true },
    ],
    [
      "Waiting for Ada. Your own work goes first",
      { queued: item(), agent: ada, behindOwner: true },
    ],
    [
      "Waiting for Ada. Waiting for headroom: no AI Account can serve it now",
      {
        queued: item(),
        agent: ada,
        held: { by: "headroom", wait: { lacks: "account" } } as never,
      },
    ],
    ["No Agent on this Floor can take it", { queued: item({ agentId: null }) }],
    [
      "Waiting for its review to start",
      { queued: item({ stage: "needs-review", agentId: null }) },
    ],
    [
      "Ready to merge: waiting for its checks, or to be merged",
      { stage: "ready-to-merge" },
    ],
    ["In Batch 4, after #1", { batch: batch() }],
    [
      "In Batch 4, about to start",
      { batch: batch(), isClosed: (issue) => issue === 1 },
    ],
    [
      "In Batch 4, whose Plan waits for you to approve it",
      { batch: batch({ awaitingApproval: true }) },
    ],
    [
      "It has more than one stage label (needs-work, needs-qa). Remove all but one on GitHub.",
      { conflicting: ["needs-work", "needs-qa"] },
    ],
  ])("says: %s", (reason, changes) => {
    expect(waitReason({ ...facts, ...changes })).toBe(reason);
  });
});

describe("the order of a group", () => {
  const placed = (issue: number, changes: Partial<Placed> = {}): Placed => ({
    floorId: "web-shop",
    issue,
    changedAt: at(issue),
    state: "not_started",
    since: null,
    decisions: [],
    stopsOthers: false,
    queued: undefined,
    floorPriority: 0,
    batch: undefined,
    ...changes,
  });
  const order = (...issues: Placed[]) =>
    issues.sort(groupOrder).map(({ issue }) => issue);
  const decision = (minute: number, blocking = false) =>
    ({ since: at(minute).toISOString(), blocking }) as OpenDecision;

  it("has Working now with the longest running first", () => {
    const working = (issue: number, minute: number) =>
      placed(issue, { state: "working", since: at(minute) });
    expect(order(working(1, 30), working(2, 10), working(3, 20))).toEqual([
      2, 3, 1,
    ]);
  });

  it("has Needs you with what stops other work first, then the oldest", () => {
    const needs = (issue: number, minute: number, blocking = false) =>
      placed(issue, {
        state: "needs_you",
        decisions: [decision(minute, blocking)],
      });
    expect(
      order(
        needs(1, 20),
        needs(2, 10),
        needs(3, 30, true),
        placed(4, { state: "needs_you", stopsOthers: true, changedAt: at(40) }),
      ),
    ).toEqual([3, 4, 2, 1]);
  });

  it("has Waiting in the order it should start: the queue's, then Batches'", () => {
    const waits = (issue: number, changes: Partial<Placed>) =>
      placed(issue, { state: "waiting", ...changes });
    expect(
      order(
        waits(2, { batch: batch() }),
        waits(9, {}),
        waits(3, { queued: item({ id: 3, createdAt: at(1) }) }),
        waits(4, { queued: item({ id: 4, createdAt: at(2) }) }),
        waits(5, {
          queued: item({ id: 5, createdAt: at(3), priority: "high" }),
        }),
        waits(6, {
          queued: item({ id: 6, createdAt: at(4), front: true }),
        }),
        waits(7, {
          queued: item({ id: 7, createdAt: at(5) }),
          floorPriority: 2,
        }),
        waits(8, {
          queued: item({ id: 8, createdAt: at(0), scheduled: true }),
          floorPriority: 2,
        }),
      ),
    ).toEqual([7, 6, 5, 3, 4, 8, 2, 9]);
  });

  it("has the others with the latest change first", () => {
    expect(order(placed(1), placed(3), placed(2))).toEqual([3, 2, 1]);
  });

  it("sorts what has no value last, whichever way", () => {
    const keys = [null, 2, 1];
    expect([...keys].sort((a, b) => compareKeys(a, b, false))).toEqual([
      1,
      2,
      null,
    ]);
    expect([...keys].sort((a, b) => compareKeys(a, b, true))).toEqual([
      2,
      1,
      null,
    ]);
  });
});
