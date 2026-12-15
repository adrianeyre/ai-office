import { describeComment, type BlockingComment } from "../review/handoff.ts";
import type { HandoffSummary, OwnerSendBackRecord } from "../review/store.ts";

// What the coder is given when the Owner sends work back (Steering work in
// flight PRD, FR-184; ADR 0022): each thing the Owner asked is a blocking
// comment from the Owner, ahead of the reviewers', needing no Proof (ADR
// 0021), an inline one on its file and line. The Owner's Handoff to the
// coder says so, and that the round counts toward no Round Cap.

/** Who the Owner's Handoff is from, in its `handoff` event: no Agent. */
export const ownerHandoffFrom = "owner";

/** How a blocking comment names the Owner. */
export const theOwner = "the Owner";

/** The send-backs waiting for the coder: applied, not yet delivered. */
export const sendBacksToTake = (
  sendBacks: readonly OwnerSendBackRecord[],
): OwnerSendBackRecord[] =>
  sendBacks.filter(({ status }) => status === "applied");

/** A send-back as a blocking comment from the Owner, with no Proof. */
export const ownerComment = (
  sendBack: OwnerSendBackRecord,
): BlockingComment => ({
  reviewer: theOwner,
  path: sendBack.path ?? "",
  line: sendBack.line ?? 0,
  body: sendBack.text,
});

/** The Owner's Handoff to the coder, for the send-backs it takes. */
export function ownerHandoff(
  sendBacks: readonly OwnerSendBackRecord[],
): HandoffSummary {
  const [first] = sendBacks;
  const where =
    first === undefined ||
    first.fromStage === null ||
    first.fromStage === "needs-work"
      ? ""
      : ` from \`${first.fromStage}\``;
  const how = sendBacks.every(({ source }) => source === "ai-office")
    ? "from AI Office"
    : "on GitHub";
  return {
    changed:
      `The Owner sent it back${where}, ${how}. This is the Owner's round: it counts toward no Round Cap.`.slice(
        0,
        2000,
      ),
    check:
      `Do what the Owner asked, first: ${sendBacks.map((sendBack) => describeComment(ownerComment(sendBack))).join("; ")}`.slice(
        0,
        2000,
      ),
    risks: "None reported.",
  };
}

/** "Nothing to send back: #14 is ready to merge" (FR-186). */
export const nothingToSendBack = (
  number: number,
  stage: "ready-to-merge" | "merged" | "closed",
): string =>
  `Nothing to send back: #${String(number)} is ${stage === "ready-to-merge" ? "ready to merge" : stage}`;
