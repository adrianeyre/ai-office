import { describe, expect, it } from "vitest";

import {
  eventTypes,
  matchesFilter,
  officeEventSchema,
  subjectOf,
  type OfficeEvent,
} from "./schema.ts";
import { exampleEvents } from "./test-support.ts";

describe("officeEventSchema", () => {
  it("covers Floor, Agent, Contractor, Correction run, issue, Manager decision, Batch, Joint Batch, Merge Watch, Deployment, Staged Rollout, Outcome Check, Production Watch, Production Error, Plan Check, Sweep, Status update, memory, Guideline, sandbox, Grilling Session fact-finding, documents and issues, Security Alert, Request Inbox, Reviewer Trial, repository, branch, pull request, review, QA, design review, Visual Evidence, Test Strength, Regression Budgets, flaky test, exploration, Preview, Handoff, model call, New Product, Notice, Owner Comment, refused push, cap, AI Account, config, Connection, Telegram, Texts and calls, Google sign-in, Backup, Runner, MCP Server, Skill, Role, Floor Template, sign-in and Gateway Key events", () => {
    const families = new Set(eventTypes.map((type) => type.split(".")[0]));
    expect([...families].sort()).toEqual(
      [
        "agent",
        "ai_account",
        "backup",
        "batch",
        "branch",
        "cap",
        "config",
        "connection",
        "contractor",
        "corrections",
        "deployment",
        "design",
        "exploration",
        "flaky_test",
        "floor",
        "floor_template",
        "gateway_key",
        "google",
        "grilling",
        "guideline",
        "handoff",
        "hook",
        "issue",
        "joint_batch",
        "manager",
        "mcp_server",
        "memory",
        "merge_watch",
        "model_call",
        "model_recommendation",
        "new_product",
        "notice",
        "outcome",
        "owner",
        "phone",
        "plan",
        "preview",
        "production_error",
        "production_watch",
        "pull_request",
        "push",
        "qa",
        "recurring_goal",
        "regression_budgets",
        "release",
        "repository",
        "request",
        "review",
        "role",
        "runner",
        "rollout",
        "sandbox",
        "coder_trial",
        "reviewer_trial",
        "bottleneck_report",
        "competing_attempts",
        "dependency_upkeep",
        "campaign",
        "security_alert",
        "sign_in",
        "signed_out",
        "skill",
        "skill_proposal",
        "status_update",
        "sweep",
        "telegram",
        "test_strength",
        "visual_evidence",
      ].sort(),
    );
    expect(Object.keys(exampleEvents).sort()).toEqual([...eventTypes].sort());
  });

  it.each(Object.values(exampleEvents))("parses a $type event", (event) => {
    expect(officeEventSchema.parse(event)).toEqual(event);
  });

  it("refuses an unknown type, another version, or an unknown field", () => {
    const base = exampleEvents["floor.archived"];
    expect(
      officeEventSchema.safeParse({ ...base, type: "floor.flooded" }).success,
    ).toBe(false);
    expect(officeEventSchema.safeParse({ ...base, version: 2 }).success).toBe(
      false,
    );
    expect(
      officeEventSchema.safeParse({ ...base, password: "hunter2" }).success,
    ).toBe(false);
  });

  it("refuses a malformed field", () => {
    expect(
      officeEventSchema.safeParse({
        ...exampleEvents["agent.fresh_start"],
        contextUsage: 1.5,
      }).success,
    ).toBe(false);
    expect(
      officeEventSchema.safeParse({
        ...exampleEvents["floor.created"],
        repository: "not a repository",
      }).success,
    ).toBe(false);
  });
});

describe("Floor Templates in events", () => {
  it("still reads a floor.created from before Floor Templates, without one", () => {
    const { template, ...before } = exampleEvents["floor.created"];
    expect(template).toEqual({ id: "development", name: "Development" });
    expect(officeEventSchema.safeParse(before).success).toBe(true);
  });

  it("names the template a role.created came from, or none", () => {
    const made = exampleEvents["role.created"];
    expect(officeEventSchema.safeParse(made).success).toBe(true);
    expect(
      officeEventSchema.safeParse({
        ...made,
        template: { id: "online-store", name: "Online store" },
      }).success,
    ).toBe(true);
    expect(
      officeEventSchema.safeParse({
        ...made,
        template: { id: "Online store", name: "Online store" },
      }).success,
    ).toBe(false);
  });
});

describe("a Plan's approval in events", () => {
  it("reads one on the whiteboard, without a message, and one by a chat request, with it (ADR 0012)", () => {
    const approved = exampleEvents["batch.approved"];
    expect(officeEventSchema.safeParse(approved).success).toBe(true);
    expect(
      officeEventSchema.safeParse({ ...approved, messageId: 41 }).success,
    ).toBe(true);
    expect(
      officeEventSchema.safeParse({ ...approved, messageId: 0 }).success,
    ).toBe(false);
  });

  it("reads one by a Spec's confirmed tasks, naming its session (FR-115)", () => {
    const approved = exampleEvents["batch.approved"];
    expect(
      officeEventSchema.safeParse({ ...approved, specSessionId: 7 }).success,
    ).toBe(true);
    expect(
      officeEventSchema.safeParse({ ...approved, specSessionId: 0 }).success,
    ).toBe(false);
  });
});

describe("subjectOf", () => {
  it("finds the Floor, every Agent and the issue", () => {
    expect(subjectOf(exampleEvents.handoff)).toEqual({
      floorId: "web-shop",
      agentIds: ["ada", "grace"],
      issue: 4,
    });
    expect(subjectOf(exampleEvents["sign_in.failed"])).toEqual({
      floorId: null,
      agentIds: [],
      issue: null,
    });
  });
});

describe("matchesFilter", () => {
  const handoff: OfficeEvent = exampleEvents.handoff;

  it("matches everything without a filter", () => {
    expect(matchesFilter(handoff)).toBe(true);
    expect(matchesFilter(handoff, { types: [] })).toBe(true);
  });

  it("narrows by Floor, Agent, issue and type together", () => {
    expect(matchesFilter(handoff, { floorId: "web-shop" })).toBe(true);
    expect(matchesFilter(handoff, { floorId: "blog" })).toBe(false);
    expect(matchesFilter(handoff, { agentId: "grace" })).toBe(true);
    expect(matchesFilter(handoff, { agentId: "linus" })).toBe(false);
    expect(matchesFilter(handoff, { issue: 4 })).toBe(true);
    expect(matchesFilter(handoff, { issue: 5 })).toBe(false);
    expect(matchesFilter(handoff, { types: ["handoff", "cap.warning"] })).toBe(
      true,
    );
    expect(matchesFilter(handoff, { types: ["cap.warning"] })).toBe(false);
    expect(
      matchesFilter(handoff, { floorId: "web-shop", issue: 4, agentId: "x" }),
    ).toBe(false);
  });
});

describe("Guideline events", () => {
  it("name a Guideline and its version, never its text", () => {
    const approved = exampleEvents["guideline.approved"];
    expect(officeEventSchema.parse(approved)).toEqual(approved);
    // A Floor admin approval has no commit or pull request.
    expect(
      officeEventSchema.safeParse({
        type: "guideline.approved",
        version: 1,
        floorId: "web-shop",
        name: "tech",
        contentHash: "a".repeat(64),
        approval: "owner_admin",
      }).success,
    ).toBe(true);
    for (const wrong of [
      { name: "Tech.md" },
      { contentHash: "not-a-hash" },
      { approval: "app_merge" },
      { content: "Use pnpm." },
    ]) {
      expect(
        officeEventSchema.safeParse({ ...approved, ...wrong }).success,
      ).toBe(false);
    }
    expect(subjectOf(exampleEvents["guideline.awaiting"])).toEqual({
      floorId: "web-shop",
      agentIds: [],
      issue: null,
    });
  });

  it("name a proposed Guideline by its hash, with its Agent and issue, never its text", () => {
    const proposed = exampleEvents["guideline.proposed"];
    expect(officeEventSchema.parse(proposed)).toEqual(proposed);
    expect(subjectOf(proposed)).toEqual({
      floorId: "web-shop",
      agentIds: ["ada"],
      issue: 4,
    });
    for (const wrong of [
      { name: "Migrations.md" },
      { contentHash: "not-a-hash" },
      { content: "Use pnpm." },
      { new: "yes" },
    ]) {
      expect(
        officeEventSchema.safeParse({ ...proposed, ...wrong }).success,
      ).toBe(false);
    }
  });

  it("name the Guidelines a prompt left out over its budget, for the task's Agent and issue, never their text", () => {
    const over = exampleEvents["guideline.over_budget"];
    expect(officeEventSchema.parse(over)).toEqual(over);
    expect(subjectOf(over)).toEqual({
      floorId: "web-shop",
      agentIds: ["ada"],
      issue: 12,
    });
    // The Manager's chat is for no issue.
    expect(
      officeEventSchema.safeParse({
        type: "guideline.over_budget",
        version: 1,
        floorId: "web-shop",
        task: "chat",
        budget: 12_000,
        characters: 13_000,
        leftOut: ["structure"],
      }).success,
    ).toBe(true);
    for (const wrong of [
      { leftOut: [] },
      { leftOut: ["Migrations.md"] },
      { task: "merge" },
      { content: "Use pnpm." },
    ]) {
      expect(officeEventSchema.safeParse({ ...over, ...wrong }).success).toBe(
        false,
      );
    }
  });
});
