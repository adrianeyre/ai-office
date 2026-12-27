import type { ComparedFile } from "@ai-office/github";
import {
  createRedactor,
  maxCorrectionLength,
  redactedText,
  secretLikeLines,
  type Redactor,
} from "@ai-office/shared";

import { commentSimilarity, repeatSimilarity } from "../review/stall.ts";
import type { VerdictRecord } from "../review/store.ts";
import type { CorrectionStore, NewCorrection } from "./store.ts";

// Recording Corrections (Learning from corrections PRD, FR-221, FR-222):
// each time the Owner or a reviewer has something put right, what they said
// is kept for the Floor's weekly run to look for what repeats. The four
// places it happens (the Owner's send-backs from AI Office and by an Owner
// Comment, a request for changes to a Plan, and a review round that finds a
// blocking comment fixed) each call `record`, which never fails their work.
//
// The text is redacted before it is kept. One that still looks like it holds
// a credential, or that was nothing but one, is not kept at all.

/** Records what the Owner or a reviewer had to put right. Never throws. */
export interface Corrections {
  record(correction: NewCorrection): Promise<void>;
}

export interface CorrectionsOptions {
  readonly store: Pick<CorrectionStore, "add">;
  readonly redactor?: Redactor;
  readonly onError?: (error: unknown) => void;
}

/**
 * What is kept of a Correction's text: redacted and cut to length; undefined
 * when it is empty, was only a credential, or still looks like one.
 */
export function correctionText(
  text: string,
  redactor: Redactor = createRedactor(),
): string | undefined {
  const redacted = redactor.redactText(text).trim();
  // Without the marks of what was taken out, which say nothing themselves.
  const rest = redacted.replaceAll(redactedText, " ");
  if (
    !/[\p{L}\p{N}]/u.test(rest) ||
    secretLikeLines(rest, redactor).length > 0
  ) {
    return undefined;
  }
  return redacted.length <= maxCorrectionLength
    ? redacted
    : `${redacted.slice(0, maxCorrectionLength - 1)}…`;
}

export function createCorrections(options: CorrectionsOptions): Corrections {
  const redactor = options.redactor ?? createRedactor();
  return {
    async record(correction) {
      try {
        const text = correctionText(correction.text, redactor);
        if (text === undefined) {
          return;
        }
        const path = correction.path;
        await options.store.add({
          ...correction,
          path: path === null ? null : redactor.redactText(path).slice(0, 500),
          text,
        });
      } catch (error) {
        options.onError?.(error);
      }
    },
  };
}

/**
 * How far from a comment's line the coder's change may be and still be its
 * fix: further away, the reviewer more likely withdrew it.
 */
export const fixReach = 20;

/** Whether the coder's change to `file` reaches `line`, as it was reviewed. */
const reaches = (file: ComparedFile, line: number): boolean => {
  if (file.patch === null) {
    // GitHub shows no change this large: the file changed, is all we know.
    return true;
  }
  return [...file.patch.matchAll(/^@@ -(\d+)(?:,(\d+))? /gm)].some((hunk) => {
    const from = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    return line >= from - fixReach && line <= from + count + fixReach;
  });
};

/** A blocking comment the coder fixed, and which of its verdict's it was. */
export interface FixedComment {
  readonly agentId: string;
  readonly round: number;
  readonly index: number;
  readonly path: string;
  readonly body: string;
  readonly createdAt: Date;
}

/**
 * The previous round's blocking comments the coder fixed (FR-221): the same
 * reviewer reviewed again and does not repeat it, and the coder changed the
 * file near its line since. One no longer made where nothing changed was
 * withdrawn. An Unproven comment is kept as a nit, so it is never one.
 */
export function fixedComments(input: {
  readonly previous: readonly VerdictRecord[];
  readonly current: readonly VerdictRecord[];
  /** What the coder changed between the two rounds' head commits. */
  readonly changed: readonly ComparedFile[];
}): FixedComment[] {
  return input.previous.flatMap((before) => {
    const again = input.current.find(
      ({ agentId }) => agentId === before.agentId,
    );
    if (again === undefined) {
      return [];
    }
    return before.verdict.comments.flatMap((comment, index) => {
      const file = input.changed.find(({ path }) => path === comment.path);
      const repeated = again.verdict.comments.some(
        ({ path, body }) =>
          path === comment.path &&
          commentSimilarity(body, comment.body) >= repeatSimilarity,
      );
      return comment.severity === "blocking" &&
        !repeated &&
        file !== undefined &&
        reaches(file, comment.line)
        ? [
            {
              agentId: before.agentId,
              round: before.round,
              index,
              path: comment.path,
              body: comment.body,
              createdAt: before.createdAt,
            },
          ]
        : [];
    });
  });
}
