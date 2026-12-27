import type { GrillingAnswer, GrillingQuestion } from "@ai-office/shared";
import { create } from "zustand";

// What the Owner has answered in each Grilling round and not sent yet
// (Manager Screen PRD, FR-498, FR-504): kept outside any component, so another
// layout, or leaving the page and coming back, shows the same answers and
// the same question. It is this page's alone, and goes when it is closed.

/** What the Owner has written or accepted for a question, not yet sent. */
export interface AnswerDraft {
  readonly text: string;
  readonly accepted: boolean;
}

export interface RoundDraft {
  /** By question number. */
  readonly answers: ReadonlyMap<number, AnswerDraft>;
  /** The question shown, one at a time; null for the first still open. */
  readonly question: number | null;
  /** Whether every answer is being reviewed before it is sent. */
  readonly reviewing: boolean;
}

const none: RoundDraft = {
  answers: new Map(),
  question: null,
  reviewing: false,
};

const keyOf = (floorId: string, sessionId: number, round: number): string =>
  `${floorId}/${String(sessionId)}/${String(round)}`;

const useStore = create<{ readonly rounds: ReadonlyMap<string, RoundDraft> }>()(
  () => ({ rounds: new Map() }),
);

/** One round's answers so far, and changing or forgetting them. */
export function useRoundDraft(
  floorId: string,
  sessionId: number,
  round: number,
) {
  const key = keyOf(floorId, sessionId, round);
  const draft = useStore((state) => state.rounds.get(key)) ?? none;
  const change = (part: Partial<RoundDraft>) => {
    useStore.setState(({ rounds }) => ({
      rounds: new Map(rounds).set(key, {
        ...(rounds.get(key) ?? none),
        ...part,
      }),
    }));
  };
  return {
    draft,
    change,
    answer: (number: number, answer: AnswerDraft) => {
      const now = useStore.getState().rounds.get(key) ?? none;
      change({ answers: new Map(now.answers).set(number, answer) });
    },
    forget: () => {
      useStore.setState(({ rounds }) => {
        const next = new Map(rounds);
        next.delete(key);
        return { rounds: next };
      });
    },
  };
}

/** The drafts worth sending, as answers. */
export const answersOf = (
  drafts: ReadonlyMap<number, AnswerDraft>,
  open: readonly GrillingQuestion[],
): GrillingAnswer[] =>
  open.flatMap(({ number }): GrillingAnswer[] => {
    const draft = drafts.get(number);
    if (draft?.accepted === true) {
      return [{ number, answer: null }];
    }
    const text = draft?.text.trim() ?? "";
    return text === "" ? [] : [{ number, answer: text }];
  });

/** Forgets every round's answers, as closing the page does: for tests. */
export const resetRoundDrafts = (): void => {
  useStore.setState({ rounds: new Map() });
};
