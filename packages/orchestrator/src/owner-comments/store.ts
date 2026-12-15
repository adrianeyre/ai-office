import { ownerCommentPolls, ownerComments, type Database } from "@ai-office/db";
import type { OwnerCommentKind } from "@ai-office/shared";
import { eq } from "drizzle-orm";

// Where Owner Comments are remembered (Steering work in flight PRD,
// FR-182; ADR 0022): each one acted on, by its Floor, kind and GitHub's
// id, so it is acted on once whether a webhook delivery, intake's poll or
// both saw it; and when intake's poll last read each Floor's comments. The
// `owner_comments` and `owner_comment_polls` tables, or memory for tests.

/** One Owner Comment, as AI Office claims it. */
export interface OwnerCommentClaim {
  readonly floorId: string;
  readonly kind: OwnerCommentKind;
  /** GitHub's id for it, within its kind. */
  readonly commentId: number;
  /** The issue it steers. */
  readonly issue: number;
}

export interface OwnerCommentStore {
  /**
   * Claims the comment to act on: true the first time, false ever after,
   * however many callers ask at once.
   */
  claim(claim: OwnerCommentClaim, at: Date): Promise<boolean>;
  /** When intake's poll last read the Floor's comments; undefined if never. */
  polledAt(floorId: string): Promise<Date | undefined>;
  setPolledAt(floorId: string, at: Date): Promise<void>;
}

const key = ({ floorId, kind, commentId }: OwnerCommentClaim): string =>
  `${floorId}\n${kind}\n${String(commentId)}`;

/** Keeps Owner Comments in memory: for tests. */
export function memoryOwnerCommentStore(): OwnerCommentStore & {
  readonly claimed: Map<string, OwnerCommentClaim & { readonly at: Date }>;
  readonly polls: Map<string, Date>;
} {
  const claimed = new Map<string, OwnerCommentClaim & { readonly at: Date }>();
  const polls = new Map<string, Date>();
  return {
    claimed,
    polls,
    claim(claim, at) {
      // Checked and kept with nothing awaited between, as the database's
      // primary key does it.
      if (claimed.has(key(claim))) {
        return Promise.resolve(false);
      }
      claimed.set(key(claim), { ...claim, at });
      return Promise.resolve(true);
    },
    polledAt: (floorId) => Promise.resolve(polls.get(floorId)),
    setPolledAt(floorId, at) {
      polls.set(floorId, at);
      return Promise.resolve();
    },
  };
}

/** Keeps Owner Comments in the `owner_comments` and `owner_comment_polls` tables. */
export function databaseOwnerCommentStore(db: Database): OwnerCommentStore {
  return {
    async claim(claim, at) {
      const inserted = await db
        .insert(ownerComments)
        .values({ ...claim, handledAt: at })
        .onConflictDoNothing()
        .returning({ commentId: ownerComments.commentId });
      return inserted.length > 0;
    },

    async polledAt(floorId) {
      const [row] = await db
        .select({ polledAt: ownerCommentPolls.polledAt })
        .from(ownerCommentPolls)
        .where(eq(ownerCommentPolls.floorId, floorId));
      return row?.polledAt;
    },

    async setPolledAt(floorId, at) {
      await db
        .insert(ownerCommentPolls)
        .values({ floorId, polledAt: at })
        .onConflictDoUpdate({
          target: ownerCommentPolls.floorId,
          set: { polledAt: at },
        });
    },
  };
}
