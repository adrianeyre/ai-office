import type { CommunicationsStore } from "@ai-office/communications";
import type { EventStore } from "@ai-office/events";
import type {
  AiAccountStore,
  McpServerStore,
  RequestHistoryStore,
} from "@ai-office/gateway";
import type {
  ChatAttachmentStore,
  CompetitionStore,
  CorrectionStore,
  NoticeStore,
  RetentionTargets,
  ScorecardStore,
  VisualEvidenceStore,
  ExplorationStore,
} from "@ai-office/orchestrator";

import type { AuthStore } from "./auth/store.ts";

// What each retention rule deletes (PRD §7), from where AI Office keeps it.

/** Where the records retention deletes are kept. */
export interface RetentionStores {
  readonly requests: RequestHistoryStore;
  readonly aiAccounts: AiAccountStore;
  readonly events: EventStore;
  readonly notices: NoticeStore;
  readonly auth: AuthStore;
  readonly communications: CommunicationsStore;
  /** Manager chat attachments, whose unsent ones go after a day (FR-24). */
  readonly chatAttachments?: Pick<ChatAttachmentStore, "deleteUnsentBefore">;
  /** The Scorecard's records (Scorecards PRD, FR-127). */
  readonly scorecards?: Pick<ScorecardStore, "deleteBefore">;
  /** Corrections, kept 90 days (Learning from corrections PRD, FR-222). */
  readonly corrections?: Pick<CorrectionStore, "deleteBefore">;
  /** Competing Attempts, kept 90 days (its PRD, FR-645). */
  readonly competitions?: Pick<CompetitionStore, "deleteBefore">;
  /** Visual Evidence (Seeing the change PRD, FR-256). */
  readonly visualEvidence?: Pick<VisualEvidenceStore, "deleteBefore">;
  /** What Exploratory QA found, once decided (its PRD, FR-577). */
  readonly explorations?: Pick<ExplorationStore, "deleteDecidedBefore">;
  /** Calls to MCP Servers (MCP Servers PRD, FR-298). */
  readonly mcpServers?: Pick<McpServerStore, "deleteCallsBefore">;
}

export function retentionTargets(stores: RetentionStores): RetentionTargets {
  const attachments = stores.chatAttachments;
  const scorecards = stores.scorecards;
  const corrections = stores.corrections;
  const competitions = stores.competitions;
  const visualEvidence = stores.visualEvidence;
  const explorations = stores.explorations;
  return {
    // Bodies first, by their own (shorter) period; the requests stay.
    requestBodies: (before) => stores.requests.deleteBodiesBefore(before),
    // Requests' records, once what they used is kept a day at a time for
    // Token Caps, AI Accounts' usage-window readings, and calls to MCP
    // Servers.
    async requestMetadata(before) {
      const requests = await stores.requests.deleteBefore(before);
      const readings = await stores.aiAccounts.deleteUsageBefore(before);
      const calls = (await stores.mcpServers?.deleteCallsBefore(before)) ?? 0;
      return requests + readings + calls;
    },
    // The Activity Feed, Notices closed before the cutoff (an open one stays
    // until the Owner closes it), and the sign-ins the feed records.
    async activity(before) {
      const events = await stores.events.deleteBefore(before);
      const notices = await stores.notices.deleteClosedBefore(before);
      const signIns = await stores.auth.deleteSignInEventsBefore(before);
      return events + notices + signIns;
    },
    // Connections' delivery logs; deliveries still waiting to go stay.
    connectionDeliveries: (before) =>
      stores.communications.deleteDeliveriesBefore(before),
    // The Scorecard's records, by when their work ended.
    ...(scorecards === undefined
      ? {}
      : { scorecards: (before: Date) => scorecards.deleteBefore(before) }),
    // Visual Evidence, by when QA took it; its images go with it.
    ...(visualEvidence === undefined
      ? {}
      : {
          visualEvidence: (before: Date) => visualEvidence.deleteBefore(before),
        }),
    // Exploratory QA's findings, by when the Owner decided them.
    ...(explorations === undefined
      ? {}
      : {
          explorations: (before: Date) =>
            explorations.deleteDecidedBefore(before),
        }),
    // Manager chat attachments never sent, after a day.
    ...(attachments === undefined
      ? {}
      : {
          unsentChatAttachments: (before: Date) =>
            attachments.deleteUnsentBefore(before),
        }),
    // Corrections, after 90 days.
    ...(corrections === undefined
      ? {}
      : { corrections: (before: Date) => corrections.deleteBefore(before) }),
    // Competing Attempts, with what each did, after 90 days.
    ...(competitions === undefined
      ? {}
      : {
          competingAttempts: (before: Date) =>
            competitions.deleteBefore(before),
        }),
  };
}
