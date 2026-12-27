import { gatewayRequests, type Database } from "@ai-office/db";
import { and, eq, gte, sql } from "drizzle-orm";

import type { GatewayRequestRecord } from "../request-log.ts";

// What requests billed by use cost (Capacity and forecasts PRD, FR-245),
// from the request history: where Spend Caps start counting from after a
// restart. Requests' records are kept for at least 32 days (retention), so
// the whole of the current month is always still among them, and never in
// the days rolled up from deleted ones.

/** What one Floor (or, with null, everything else) spent in a quarter hour. */
export interface SpendingRow {
  /** The quarter hour, by its start. */
  readonly at: Date;
  readonly floorId: string | null;
  readonly usd: number;
  /** Requests whose cost is not known. */
  readonly uncounted: number;
}

/**
 * Whether a request billed by use cost something AI Office cannot tell: it
 * used tokens of a Model with no price, or was served without saying what
 * it used. Counting tokens is free, and an error uses nothing.
 */
export const isUncounted = (
  request: Pick<
    GatewayRequestRecord,
    | "billedByUse"
    | "estimatedCostUsd"
    | "endpoint"
    | "status"
    | "inputTokens"
    | "outputTokens"
    | "cacheReadInputTokens"
    | "cacheCreationInputTokens"
  >,
): boolean =>
  request.billedByUse === true &&
  request.estimatedCostUsd === null &&
  request.endpoint !== "count_tokens" &&
  (request.status < 400 ||
    [
      request.inputTokens,
      request.outputTokens,
      request.cacheReadInputTokens,
      request.cacheCreationInputTokens,
    ].some((tokens) => tokens !== null));

/** What requests billed by use, started since `since`, cost. */
export async function spendingSince(
  db: Database,
  since: Date,
): Promise<SpendingRow[]> {
  // Every time zone's midnight falls on a quarter hour.
  const at = sql<Date>`date_bin('15 minutes', ${gatewayRequests.startedAt}, 'epoch'::timestamptz)`;
  const request = gatewayRequests;
  return db
    .select({
      at: at.mapWith((value: string | Date) => new Date(value)),
      floorId: request.floorId,
      usd: sql<string>`coalesce(sum(${request.estimatedCostUsd}), 0)`.mapWith(
        Number,
      ),
      // As `isUncounted` has it.
      uncounted:
        sql<string>`count(*) FILTER (WHERE ${request.estimatedCostUsd} IS NULL
          AND ${request.endpoint} <> 'count_tokens'
          AND (${request.status} < 400 OR coalesce(${request.inputTokens}, ${request.outputTokens}, ${request.cacheReadInputTokens}, ${request.cacheCreationInputTokens}) IS NOT NULL))`.mapWith(
          Number,
        ),
    })
    .from(request)
    .where(and(eq(request.billedByUse, true), gte(request.startedAt, since)))
    .groupBy(sql`1`, request.floorId);
}
