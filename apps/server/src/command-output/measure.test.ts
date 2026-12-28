import {
  floors,
  gatewayRequestBodies,
  gatewayRequests,
  scorecardRecords,
  type Database,
} from "@ai-office/db";
import { postgresTest } from "@ai-office/db/testing";
import { bodyContext } from "@ai-office/gateway";
import { encryptorFromKey } from "@ai-office/shared/crypto";
import { describe, expect, it } from "vitest";

import {
  contentsOf,
  isFloorCommand,
  measureCommandOutput,
  report,
  type Measured,
} from "./measure.ts";

// How much of what coders are sent is commands' output (Brief Output PRD,
// FR-776), from requests kept already.

const encryptor = encryptorFromKey(Buffer.alloc(32, 7));

/** A Messages request that sent one command's output, 100 characters long. */
const sent = (command: string, call = "toolu_1", output = "x".repeat(100)) =>
  JSON.stringify({
    model: "claude-opus-5-6",
    messages: [
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: call, name: "Bash", input: { command } },
        ],
      },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: call, content: output }],
      },
    ],
  });

describe("a request's contents", () => {
  it.each([
    ["Claude's Messages", sent("pnpm test")],
    [
      "OpenAI's Responses",
      JSON.stringify({
        input: [
          {
            type: "function_call",
            call_id: "toolu_1",
            name: "shell",
            arguments: JSON.stringify({ command: "pnpm test" }),
          },
          {
            type: "function_call_output",
            call_id: "toolu_1",
            output: "x".repeat(100),
          },
        ],
      }),
    ],
    [
      "Chat Completions",
      JSON.stringify({
        messages: [
          {
            role: "assistant",
            tool_calls: [
              {
                id: "toolu_1",
                type: "function",
                function: { name: "bash", arguments: '{"cmd":"pnpm test"}' },
              },
            ],
          },
          { role: "tool", tool_call_id: "toolu_1", content: "x".repeat(100) },
        ],
      }),
    ],
  ])("find a command's output in %s", (_format, body) => {
    const contents = contentsOf(body);
    expect(contents?.outputs).toEqual([
      { call: "toolu_1", command: "pnpm test", characters: 100 },
    ]);
    expect(contents?.characters).toBeGreaterThan(100);
  });

  it("count no other tool's output, and no picture's bytes", () => {
    const contents = contentsOf(
      JSON.stringify({
        messages: [
          {
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: "a",
                name: "Read",
                input: { file_path: "README.md" },
              },
            ],
          },
          {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: "a", content: "words" },
              {
                type: "image",
                source: { type: "base64", data: "A".repeat(5_000) },
              },
            ],
          },
        ],
      }),
    );
    expect(contents?.outputs).toEqual([]);
    expect(contents?.characters).toBeLessThan(200);
  });

  it("cannot be read once cut short", () => {
    expect(contentsOf(sent("pnpm test").slice(0, 80))).toBeUndefined();
    expect(contentsOf('"text"')).toBeUndefined();
    expect(contentsOf("{}")).toBeUndefined();
  });
});

it.each([
  ["pnpm lint && pnpm test", true],
  ["cd /work && pnpm test 2>&1 | tail -50", true],
  ["pnpm lint", true],
  ["brief -c 'pnpm lint && pnpm test'", true],
  ["pnpm install", true],
  ["pnpm test:e2e", false],
  ["git diff", false],
  ["cd apps", false],
])("%s is the Floor's own command: %s", (command, own) => {
  expect(
    isFloorCommand(command, {
      setupCommand: "cd apps && pnpm install",
      testCommand: "pnpm lint && pnpm test",
    }),
  ).toBe(own);
});

const nothing: Measured = {
  issues: 0,
  measuredIssues: 0,
  byFloor: [],
  requests: 0,
  measuredRequests: 0,
  cutRequests: 0,
  unkeptRequests: 0,
  inputTokens: 0,
  measuredTokens: 0,
  cachedTokens: 0,
  outputTokens: 0,
  floorOutputTokens: 0,
  outputs: 0,
  outputSends: 0,
  floorOutputs: 0,
  floorOutputSends: 0,
};

describe("the report", () => {
  const enough: Measured = {
    ...nothing,
    issues: 24,
    measuredIssues: 22,
    byFloor: [15, 7],
    requests: 1_000,
    measuredRequests: 900,
    cutRequests: 60,
    unkeptRequests: 40,
    inputTokens: 2_000_000,
    measuredTokens: 1_000_000,
    cachedTokens: 800_000,
    outputTokens: 300_000,
    floorOutputTokens: 120_000,
    outputs: 200,
    outputSends: 2_200,
    floorOutputs: 50,
    floorOutputSends: 350,
  };

  it("gives the shares, and what was not measured", () => {
    const words = report(enough);
    expect(words).toContain(
      "Covers 22 finished issues on 2 Floors (15, 7): at least 20 on at least 2.",
    );
    expect(words).toContain(
      "Command output: 30.0%, and each was sent again 10.0 times on average (200 outputs).",
    );
    expect(words).toContain(
      "The Floors' own commands: 12.0%, which is 40.0% of all command output, and each was sent again 6.0 times on average (50 outputs).",
    );
    expect(words).toContain("are at least a tenth");
    expect(words).toContain("- 40 requests whose contents were not kept");
    expect(words).toContain("- 60 requests whose contents could not be read");
    expect(words).toContain("- 2 finished issues with no request");
  });

  it("says when there are too few issues, and when the share is too small", () => {
    const words = report({
      ...enough,
      issues: 3,
      measuredIssues: 3,
      byFloor: [3],
      floorOutputTokens: 1_000,
    });
    expect(words).toContain(
      "Covers 3 finished issues on 1 Floor (3): fewer than 20 on 2, but all there are.",
    );
    expect(words).toContain("are less than a tenth");
  });

  it("says when nothing could be measured, and what to do", () => {
    expect(report(nothing)).toContain(
      "No finished issue has a coder's request that is still kept.",
    );
    expect(
      report({ ...nothing, issues: 1, requests: 5, unkeptRequests: 5 }),
    ).toContain(
      "1 finished issue has 5 requests by coders, and the contents of none can be read.",
    );
  });
});

async function counts(db: Database): Promise<number[]> {
  const tables = [
    floors,
    gatewayRequests,
    gatewayRequestBodies,
    scorecardRecords,
  ];
  return Promise.all(tables.map((table) => db.$count(table)));
}

postgresTest(
  "measures finished issues' coders' requests in Postgres, and writes nothing",
  async ({ database }) => {
    const { db } = database;
    await db.insert(floors).values({
      id: "web-shop",
      githubRepositoryId: 1,
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
      name: "web-shop",
      repository: "owner/web-shop",
      defaultBranch: "main",
      setupCommand: "pnpm install",
      testCommand: "pnpm test",
    });
    const work = (issue: number, model: string, outcome = "merged") => ({
      floorId: "web-shop",
      issue,
      agentId: "ada",
      agentName: "Ada",
      role: "coder",
      stage: "work",
      contractor: false,
      model,
      outcome,
      endedAt: new Date("2026-12-20T10:00:00.000Z"),
    });
    await db.insert(scorecardRecords).values([
      // Two Models served it: its requests are still counted once.
      work(1, "claude-opus-5-6"),
      work(1, "claude-sonnet-5-6"),
      work(2, "claude-opus-5-6"),
      work(3, "claude-opus-5-6", "closed"),
    ]);
    const request = async (
      issue: number,
      body: string | undefined,
      fields: { agentId?: string; truncated?: boolean } = {},
    ) => {
      const [row] = await db
        .insert(gatewayRequests)
        .values({
          startedAt: new Date("2026-12-20T09:00:00.000Z"),
          account: "Work",
          endpoint: "messages",
          model: "claude-opus-5-6",
          streamed: true,
          status: 200,
          latencyMs: 1,
          floorId: "web-shop",
          issue,
          agentId: fields.agentId ?? "ada",
          session: "s1",
          inputTokens: 100,
          cacheReadInputTokens: 800,
          cacheCreationInputTokens: 100,
          outputTokens: 10,
        })
        .returning({ id: gatewayRequests.id });
      if (row === undefined || body === undefined) {
        return;
      }
      await db.insert(gatewayRequestBodies).values({
        requestId: row.id,
        requestBody: encryptor.encrypt(body, bodyContext(row.id, "request")),
        responseBody: encryptor.encrypt("{}", bodyContext(row.id, "response")),
        truncated: fields.truncated ?? false,
      });
    };
    await request(1, sent("pnpm test"));
    await request(1, sent("pnpm test"));
    await request(1, sent("git diff", "toolu_2"));
    await request(1, sent("pnpm test").slice(0, 60), { truncated: true });
    await request(2, undefined);
    // A closed issue's, and another Agent's: neither is counted.
    await request(3, sent("pnpm test"));
    await request(1, sent("pnpm test"), { agentId: "bob" });

    const before = await counts(db);
    const measured = await measureCommandOutput(db, encryptor);
    expect(await counts(db)).toEqual(before);
    expect(measured).toMatchObject({
      issues: 2,
      measuredIssues: 1,
      byFloor: [1],
      requests: 5,
      measuredRequests: 3,
      cutRequests: 1,
      unkeptRequests: 1,
      inputTokens: 5_000,
      measuredTokens: 3_000,
      cachedTokens: 2_400,
      outputs: 2,
      outputSends: 3,
      floorOutputs: 1,
      floorOutputSends: 2,
    });
    expect(measured.outputTokens).toBeGreaterThan(measured.floorOutputTokens);
    expect(measured.outputTokens).toBeLessThan(measured.measuredTokens);
    const words = report(measured);
    expect(words).not.toMatch(/web-shop|git diff|pnpm|xxx/);
  },
);
