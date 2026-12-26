import { handledRequests, type Database } from "@ai-office/db";
import { and, eq, isNotNull } from "drizzle-orm";

// Which issues of other people's the Owner has adopted or dismissed
// (Request inbox PRD, FR-353): the `handled_requests` table, or memory for
// tests. None of an issue's text is kept, only its number.

export interface RequestInboxStore {
  /** The issues adopted or dismissed on the Floor, by number. */
  handled(floorId: string): Promise<ReadonlySet<number>>;
  /** The issues filed in the Owner's words on the Floor, by number. */
  adopted(floorId: string): Promise<ReadonlySet<number>>;
  adopt(
    floorId: string,
    request: { readonly issue: number; readonly adoptedAs: number },
    at: Date,
  ): Promise<void>;
  dismiss(floorId: string, issues: readonly number[], at: Date): Promise<void>;
}

/** Keeps them in memory: for tests. */
export function memoryRequestInboxStore(): RequestInboxStore {
  const rows = new Map<string, Map<number, number | null>>();
  const of = (floorId: string): Map<number, number | null> => {
    const known = rows.get(floorId) ?? new Map<number, number | null>();
    rows.set(floorId, known);
    return known;
  };
  return {
    handled: (floorId) => Promise.resolve(new Set(of(floorId).keys())),
    adopted: (floorId) =>
      Promise.resolve(
        new Set([...of(floorId).values()].filter((each) => each !== null)),
      ),
    adopt(floorId, { issue, adoptedAs }) {
      of(floorId).set(issue, adoptedAs);
      return Promise.resolve();
    },
    dismiss(floorId, issues) {
      const known = of(floorId);
      for (const issue of issues) {
        if (!known.has(issue)) {
          known.set(issue, null);
        }
      }
      return Promise.resolve();
    },
  };
}

/** Keeps them in the database. */
export function databaseRequestInboxStore(db: Database): RequestInboxStore {
  return {
    async handled(floorId) {
      const rows = await db
        .select({ issue: handledRequests.issue })
        .from(handledRequests)
        .where(eq(handledRequests.floorId, floorId));
      return new Set(rows.map(({ issue }) => issue));
    },
    async adopted(floorId) {
      const rows = await db
        .select({ adoptedAs: handledRequests.adoptedAs })
        .from(handledRequests)
        .where(
          and(
            eq(handledRequests.floorId, floorId),
            isNotNull(handledRequests.adoptedAs),
          ),
        );
      return new Set(rows.flatMap(({ adoptedAs }) => adoptedAs ?? []));
    },
    async adopt(floorId, { issue, adoptedAs }, at) {
      await db
        .insert(handledRequests)
        .values({ floorId, issue, adoptedAs, handledAt: at })
        .onConflictDoUpdate({
          target: [handledRequests.floorId, handledRequests.issue],
          set: { adoptedAs, handledAt: at },
        });
    },
    async dismiss(floorId, issues, at) {
      if (issues.length > 0) {
        await db
          .insert(handledRequests)
          .values(issues.map((issue) => ({ floorId, issue, handledAt: at })))
          .onConflictDoNothing();
      }
    },
  };
}
