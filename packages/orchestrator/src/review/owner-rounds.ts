import type {
  OwnerSendBackRecord,
  QaReportRecord,
  ReviewLoopStore,
  VerdictRecord,
} from "./store.ts";

// The Owner's rounds (Steering work in flight PRD, FR-184, FR-185; ADR
// 0022): when the Owner sends an issue back to its coder, the coder's next
// delivery is reviewed in a round that is the Owner's. It counts toward no
// Round Cap: not the Review Loop's, not QA's, not the overall cap on
// review and QA together. Stall detection ignores it. Token Caps apply to
// it as to any round. A round is the Owner's when a send-back the coder
// delivered is marked with it, as the round starts.

/** The Review Loop rounds that were the Owner's, from an issue's send-backs. */
export const ownerRoundsOf = (
  sendBacks: readonly OwnerSendBackRecord[],
): number[] =>
  [
    ...new Set(
      sendBacks.flatMap(({ round }) => (round === null ? [] : [round])),
    ),
  ].sort((a, b) => a - b);

/** The verdicts of the rounds that count toward the caps: all but the Owner's. */
export const countedVerdicts = (
  verdicts: readonly VerdictRecord[],
  ownerRounds: readonly number[],
): VerdictRecord[] =>
  verdicts.filter(({ round }) => !ownerRounds.includes(round));

/**
 * The rounds of QA that count toward the caps: all but those that followed
 * a round of review that was the Owner's, which are part of the Owner's
 * round. A round of QA follows the latest round of review with a verdict
 * posted before it.
 */
export const countedQaReports = (
  reports: readonly QaReportRecord[],
  verdicts: readonly VerdictRecord[],
  ownerRounds: readonly number[],
): QaReportRecord[] =>
  ownerRounds.length === 0
    ? [...reports]
    : reports.filter((report) => {
        const followed = Math.max(
          0,
          ...verdicts
            .filter(
              ({ createdAt }) =>
                createdAt.getTime() <= report.createdAt.getTime(),
            )
            .map(({ round }) => round),
        );
        return !ownerRounds.includes(followed);
      });

/**
 * How many rounds up to `round`, itself included, count toward the Round
 * Cap: those that were not the Owner's.
 */
export const countedRound = (
  round: number,
  ownerRounds: readonly number[],
): number => round - ownerRounds.filter((owner) => owner <= round).length;

/** The Owner's rounds on an issue so far. */
export const ownerRounds = async (
  reviews: Pick<ReviewLoopStore, "ownerSendBacks">,
  floorId: string,
  issue: number,
): Promise<number[]> =>
  ownerRoundsOf(await reviews.ownerSendBacks(floorId, issue));

/**
 * As a round of review starts: it is the Owner's when the coder delivered
 * it with a send-back no round has taken yet, which is marked with it.
 * Asked again for the same round (after a restart), it answers the same.
 */
export async function claimOwnerRound(
  reviews: Pick<ReviewLoopStore, "ownerSendBacks" | "updateOwnerSendBacks">,
  floorId: string,
  issue: number,
  round: number,
): Promise<{ readonly owner: boolean; readonly ownerRounds: number[] }> {
  const sendBacks = await reviews.ownerSendBacks(floorId, issue);
  const delivered = sendBacks.filter(
    ({ status, round: marked }) => status === "taken" && marked === null,
  );
  if (delivered.length > 0) {
    await reviews.updateOwnerSendBacks(
      delivered.map(({ id }) => id),
      { round },
    );
  }
  const rounds = ownerRoundsOf([
    ...sendBacks,
    ...delivered.map((sendBack) => ({ ...sendBack, round })),
  ]);
  return { owner: rounds.includes(round), ownerRounds: rounds };
}
