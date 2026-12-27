// Spend Caps in the AI Gateway (Capacity and forecasts PRD, FR-244 to
// FR-247). Before each request, and each retry of one, the Gateway asks for
// the gate in force for its caller. The gate says, of a Model an AI Account
// billed by use would be sent, why it may not be: a Spend Cap is reached,
// or the Model has no known price to count. Accounts so refused are left
// out as the AI Account is chosen, so a subscription serves where one can;
// otherwise the request is refused as at a Token Cap. What each request
// cost is counted as it finishes, before the next is let through, so those
// already running are all that can go past a cap.

import type { GatewayRequestRecord, RequestLog } from "./request-log.ts";

/** Why an AI Account billed by use may not serve. */
export interface SpendRefusal {
  /**
   * A Spend Cap is reached, the Model has no known price (FR-247), or Spend
   * Caps could not be read.
   */
  readonly kind: "reached" | "unpriced" | "unread";
  /** What the caller is told: no credential, no secret. */
  readonly message: string;
}

/** Asked with the Model an AI Account billed by use would be sent. */
export type SpendGate = (model: string | null) => SpendRefusal | undefined;

/** What the Gateway asks of Spend Caps. */
export interface GatewaySpendCaps {
  /**
   * The gate for work of `floorId`'s (null for the Owner's tools and the
   * Communications Agent, which only the Office's caps cover); undefined
   * while no Spend Cap applies.
   */
  gate(floorId: string | null): SpendGate | undefined;
  /** Told that an Agent's call was refused at a Spend Cap, to pause it. */
  refused(subject: {
    readonly floorId: string;
    readonly agentId: string;
    readonly issue: number | undefined;
  }): Promise<void>;
}

/**
 * Only AI Accounts billed by use could serve a request, and a Spend Cap (or
 * a missing price) stops them.
 */
export class SpendRefusedError extends Error {
  readonly refusal: SpendRefusal;

  constructor(refusal: SpendRefusal) {
    super(refusal.message);
    this.name = "SpendRefusedError";
    this.refusal = refusal;
  }
}

/**
 * `log`, with each request counted against Spend Caps at the moment it is
 * recorded, before it is stored: the next request is checked against it.
 */
export const countingSpend = (
  log: RequestLog,
  count: (request: GatewayRequestRecord) => void,
): RequestLog => ({
  record(entry) {
    count(entry);
    return log.record(entry);
  },
});
