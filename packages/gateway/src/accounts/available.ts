import type { AgentTool } from "@ai-office/shared";

import {
  AccountsUnavailableError,
  ForcedAccountError,
} from "../balancing/balancing.ts";
import type { AccountSource } from "../gateway.ts";

// Whether an AI Account can serve a Model now (Capacity and forecasts PRD,
// FR-232), asked before an issue's first work starts. It is the AI
// Gateway's own choice of account, so limits, pauses, pacing and Combos all
// count, but it sends nothing and moves no strategy on.

/** Whether a Model can be served now, and if not, why and until when. */
export type Availability =
  | { readonly available: true }
  | {
      readonly available: false;
      readonly why: string;
      /** When an account is next expected; absent when not known. */
      readonly until?: Date;
    };

/** Whether an account can serve `model` to `agentTool` now. */
export async function accountAvailable(
  accounts: Pick<AccountSource, "select">,
  request: { readonly agentTool: AgentTool; readonly model?: string | null },
): Promise<Availability> {
  try {
    const chosen = await accounts.select({ ...request, probe: true });
    return chosen === undefined
      ? { available: false, why: "No AI Account is available." }
      : { available: true };
  } catch (error) {
    if (error instanceof AccountsUnavailableError) {
      return {
        available: false,
        why: error.message,
        ...(error.retryAt === undefined ? {} : { until: error.retryAt }),
      };
    }
    if (error instanceof ForcedAccountError) {
      return { available: false, why: error.message };
    }
    throw error;
  }
}
