import { createEventBus, memoryEventStore } from "@ai-office/events";
import { encryptorFromKey } from "@ai-office/shared/crypto";
import { describe, expect, it } from "vitest";

import {
  createLoadBalancer,
  ForcedAccountError,
} from "../balancing/balancing.ts";
import { createAiAccounts } from "./accounts.ts";
import { accountAvailable } from "./available.ts";
import { memoryAiAccountStore } from "./store.ts";

// Whether an AI Account can serve a Model now (Capacity and forecasts PRD,
// FR-232), asked without sending anything or taking a turn.

const now = new Date("2026-12-26T12:00:00Z");
const asked = { agentTool: "Claude Code", model: "claude-opus-5-5" } as const;

async function setUp() {
  const served: string[] = [];
  const balancer = createLoadBalancer();
  const accounts = createAiAccounts({
    store: memoryAiAccountStore(),
    encryptor: encryptorFromKey(Buffer.alloc(32, 9)),
    events: createEventBus({ store: memoryEventStore() }),
    now: () => now,
    balancer: {
      ...balancer,
      served(account, ...rest) {
        served.push(account.id);
        balancer.served(account, ...rest);
      },
    },
  });
  const work = await accounts.add({
    name: "Work",
    aiProvider: "Claude",
    accountType: "api_key",
    credential: "sk-ant-api03-availableaccountsecret-0123456789",
  });
  return { accounts, work, served };
}

describe("whether an AI Account can serve a Model now", () => {
  it("says yes while one can, and the strategy never hears of it", async () => {
    const { accounts, served } = await setUp();
    expect(await accountAvailable(accounts, asked)).toEqual({
      available: true,
    });
    expect(served).toEqual([]);
    await accounts.select(asked);
    expect(served).toHaveLength(1);
  });

  it("says no, and until when, while each is held back", async () => {
    const { accounts, work } = await setUp();
    const chosen = await accounts.select(asked);
    const until = new Date("2026-12-26T14:30:00Z");
    if (chosen === undefined) {
      throw new Error("The account serves it.");
    }
    await accounts.report(chosen, { kind: "rate_limited", until });
    expect(await accountAvailable(accounts, asked)).toEqual({
      available: false,
      why: "Every AI Account that can serve this request is rate-limited.",
      until,
    });
    await accounts.resetLimits(work.id);
    expect(await accountAvailable(accounts, asked)).toEqual({
      available: true,
    });
  });

  it("says no at a Spend Cap while only one billed by use could (FR-246)", async () => {
    const { accounts } = await setUp();
    expect(
      await accountAvailable(accounts, {
        ...asked,
        spendGate: () => ({ kind: "reached", message: "The cap is spent." }),
      }),
    ).toEqual({ available: false, why: "The cap is spent." });
  });

  it("says no when there is none for the Model", async () => {
    const { accounts, work } = await setUp();
    expect(
      await accountAvailable(accounts, {
        agentTool: "opencode",
        model: "gemini-2.5-pro",
      }),
    ).toEqual({ available: false, why: "No AI Account is available." });
    await accounts.update(work.id, { paused: true });
    expect(await accountAvailable(accounts, asked)).toMatchObject({
      available: false,
    });
  });

  it("passes on what it cannot explain", async () => {
    const failing = (error: Error) => ({
      select: () => Promise.reject(error),
    });
    await expect(
      accountAvailable(failing(new Error("The database is down.")), asked),
    ).rejects.toThrow("The database is down.");
    expect(
      await accountAvailable(failing(new ForcedAccountError("Paused.")), asked),
    ).toEqual({ available: false, why: "Paused." });
  });
});
