import { postgresTest } from "@ai-office/db/testing";
import { describe, expect, it } from "vitest";

import type { GatewayRequestRecord } from "../request-log.ts";
import { isUncounted, spendingSince } from "./spending.ts";
import { databaseRequestHistoryStore } from "./store.ts";

// What requests billed by use cost (Capacity and forecasts PRD, FR-245),
// read back from the request history to start Spend Caps counting after a
// restart.

const record = (
  startedAt: string,
  fields: Partial<GatewayRequestRecord> = {},
): GatewayRequestRecord => ({
  startedAt: new Date(startedAt),
  account: "Console",
  accountId: null,
  endpoint: "messages",
  model: "claude-opus-5-5",
  streamed: false,
  status: 200,
  latencyMs: 100,
  inputTokens: 1,
  outputTokens: 1,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
  upstreamRequestId: null,
  gatewayKeyId: null,
  agentId: null,
  floorId: null,
  ownerTool: "test-tool",
  issue: null,
  pullRequest: null,
  estimatedCostUsd: 1.5,
  timeToFirstByteMs: 50,
  requestHeaders: null,
  responseHeaders: null,
  billedByUse: true,
  ...fields,
});

const none = {
  estimatedCostUsd: null,
  inputTokens: null,
  outputTokens: null,
  cacheReadInputTokens: null,
  cacheCreationInputTokens: null,
} as const;

const at = "2026-10-09T12:20:00.000Z";
/** Requests with no known cost, and whether each is uncounted. */
const unknown: [
  what: string,
  uncounted: boolean,
  fields: Partial<GatewayRequestRecord>,
][] = [
  ["a Model with no price", true, { estimatedCostUsd: null }],
  ["served without saying what it used", true, none],
  [
    "left before the end, some tokens used",
    true,
    { ...none, inputTokens: 5, status: 499 },
  ],
  ["an error, which uses nothing", false, { ...none, status: 500 }],
  [
    "counting tokens, which is free",
    false,
    { ...none, endpoint: "count_tokens" },
  ],
  ["a subscription's", false, { estimatedCostUsd: null, billedByUse: false }],
];

describe("spending billed by use", () => {
  it.each(unknown)(
    "tells of %s whether it is uncounted",
    (_what, is, fields) => {
      expect(isUncounted(record(at, fields))).toBe(is);
    },
  );

  it("is counted when its cost is known", () => {
    expect(isUncounted(record(at))).toBe(false);
  });

  postgresTest(
    "is added up from the request history by quarter hour and Floor, leaving out subscriptions",
    async ({ database }) => {
      const store = databaseRequestHistoryStore(database.db);
      const add = (entry: GatewayRequestRecord) => store.insert(entry);
      await add(record("2026-10-09T11:59:59.999Z"));
      await add(record("2026-10-09T12:00:00.000Z"));
      await add(record("2026-10-09T12:14:59.999Z", { estimatedCostUsd: 2 }));
      await add(record("2026-10-09T12:15:00.000Z", { floorId: "web-shop" }));
      await add(record("2026-10-09T12:15:00.000Z", { billedByUse: false }));
      for (const [, , fields] of unknown) {
        await add(record(at, fields));
      }
      const rows = await spendingSince(
        database.db,
        new Date("2026-10-09T12:00:00.000Z"),
      );
      expect(rows).toHaveLength(3);
      expect(rows).toEqual(
        expect.arrayContaining([
          {
            at: new Date("2026-10-09T12:00:00.000Z"),
            floorId: null,
            usd: 3.5,
            uncounted: 0,
          },
          {
            at: new Date("2026-10-09T12:15:00.000Z"),
            floorId: "web-shop",
            usd: 1.5,
            uncounted: 0,
          },
          {
            at: new Date("2026-10-09T12:15:00.000Z"),
            floorId: null,
            usd: 0,
            uncounted: unknown.filter(([, is]) => is).length,
          },
        ]),
      );
    },
  );
});
