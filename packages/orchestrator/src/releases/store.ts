import { releaseProposals, type Database } from "@ai-office/db";
import { and, eq, inArray } from "drizzle-orm";

// Where each Floor's release proposals are kept (Releases PRD, FR-310,
// FR-319, FR-320): the `release_proposals` table, or memory for tests. A
// Floor has at most one open or publishing, and each change of state is
// made only from the states it may follow, so one approved, replaced or
// discarded in the meantime is never approved again.

export const releaseStates = [
  "open",
  "publishing",
  "published",
  "replaced",
  "discarded",
] as const;
export type ReleaseState = (typeof releaseStates)[number];

/** The states a Floor's one proposal may be in. */
const current = ["open", "publishing"] as const;

export interface ReleaseRecord {
  readonly id: number;
  readonly floorId: string;
  /** `owner/name`, as it was when proposed. */
  readonly repository: string;
  readonly state: ReleaseState;
  /** Its tag: as proposed, then as approved. */
  readonly version: string;
  /** The last release's tag; null for a first release. */
  readonly lastVersion: string | null;
  readonly commitSha: string;
  readonly branch: string;
  readonly notes: string;
  /** How many pull requests it covers. */
  readonly pullRequests: number;
  /** The workflows its tag starts, by path. */
  readonly workflows: readonly string[];
  /** Approved though a check had failed or was running. */
  readonly anyway: boolean;
  /** The Owner's message that asked for it. */
  readonly messageId: number | null;
  /** The release's page, once published. */
  readonly url: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** What a proposal is made with. */
export type ReleaseFields = Omit<
  ReleaseRecord,
  "id" | "state" | "anyway" | "url" | "createdAt" | "updatedAt"
>;

/** What the Owner approved. */
export type ReleaseApproved = Pick<
  ReleaseRecord,
  "version" | "notes" | "anyway"
>;

export interface ReleaseStore {
  /** The Floor's proposal, open or publishing, if it has one. */
  current(floorId: string): Promise<ReleaseRecord | undefined>;
  get(floorId: string, id: number): Promise<ReleaseRecord | undefined>;
  /** Keeps a new proposal, open, in place of the Floor's current one. */
  propose(fields: ReleaseFields, at: Date): Promise<ReleaseRecord>;
  /**
   * Keeps what the Owner approved, publishing from here; undefined unless
   * it was open or publishing.
   */
  approve(
    id: number,
    approved: ReleaseApproved,
    at: Date,
  ): Promise<ReleaseRecord | undefined>;
  /** Opens it again, as nothing of it is on GitHub. */
  reopen(id: number, at: Date): Promise<void>;
  /** Its release is on GitHub, at `url`. */
  published(id: number, url: string, at: Date): Promise<ReleaseRecord>;
  /** Closes the Floor's current one, if it has one; answers it as it was. */
  close(
    floorId: string,
    state: "replaced" | "discarded",
    at: Date,
  ): Promise<ReleaseRecord | undefined>;
}

const isCurrent = ({ state }: ReleaseRecord): boolean =>
  current.some((each) => each === state);

/** Keeps release proposals in memory: for tests. */
export function memoryReleaseStore(): ReleaseStore & {
  readonly proposals: Map<number, ReleaseRecord>;
} {
  const proposals = new Map<number, ReleaseRecord>();
  let nextId = 1;
  const currentOf = (floorId: string) =>
    [...proposals.values()].find(
      (proposal) => proposal.floorId === floorId && isCurrent(proposal),
    );
  const change = (
    proposal: ReleaseRecord,
    changes: Partial<ReleaseRecord>,
    at: Date,
  ): ReleaseRecord => {
    const changed = { ...proposal, ...changes, updatedAt: at };
    proposals.set(proposal.id, changed);
    return changed;
  };
  const close: ReleaseStore["close"] = (floorId, state, at) => {
    const proposal = currentOf(floorId);
    if (proposal !== undefined) {
      change(proposal, { state }, at);
    }
    return Promise.resolve(proposal);
  };
  return {
    proposals,
    current: (floorId) => Promise.resolve(currentOf(floorId)),
    get(floorId, id) {
      const proposal = proposals.get(id);
      return Promise.resolve(
        proposal?.floorId === floorId ? proposal : undefined,
      );
    },
    async propose(fields, at) {
      await close(fields.floorId, "replaced", at);
      const proposal: ReleaseRecord = {
        ...fields,
        id: nextId++,
        state: "open",
        anyway: false,
        url: null,
        createdAt: at,
        updatedAt: at,
      };
      proposals.set(proposal.id, proposal);
      return proposal;
    },
    approve(id, approved, at) {
      const proposal = proposals.get(id);
      return Promise.resolve(
        proposal === undefined || !isCurrent(proposal)
          ? undefined
          : change(proposal, { ...approved, state: "publishing" }, at),
      );
    },
    reopen(id, at) {
      const proposal = proposals.get(id);
      if (proposal?.state === "publishing") {
        change(proposal, { state: "open" }, at);
      }
      return Promise.resolve();
    },
    published(id, url, at) {
      const proposal = proposals.get(id);
      return proposal?.state === "publishing"
        ? Promise.resolve(change(proposal, { state: "published", url }, at))
        : Promise.reject(
            new Error(`Release proposal ${String(id)} is not publishing.`),
          );
    },
    close,
  };
}

const toRecord = (
  row: typeof releaseProposals.$inferSelect,
): ReleaseRecord => ({
  ...row,
  state: releaseStates.find((each) => each === row.state) ?? "discarded",
});

/** Keeps release proposals in `release_proposals`. */
export function databaseReleaseStore(db: Database): ReleaseStore {
  const isOpen = inArray(releaseProposals.state, [...current]);
  return {
    async current(floorId) {
      const [row] = await db
        .select()
        .from(releaseProposals)
        .where(and(eq(releaseProposals.floorId, floorId), isOpen));
      return row === undefined ? undefined : toRecord(row);
    },
    async get(floorId, id) {
      const [row] = await db
        .select()
        .from(releaseProposals)
        .where(
          and(
            eq(releaseProposals.floorId, floorId),
            eq(releaseProposals.id, id),
          ),
        );
      return row === undefined ? undefined : toRecord(row);
    },
    propose: (fields, at) =>
      db.transaction(async (tx) => {
        await tx
          .update(releaseProposals)
          .set({ state: "replaced", updatedAt: at })
          .where(and(eq(releaseProposals.floorId, fields.floorId), isOpen));
        const [row] = await tx
          .insert(releaseProposals)
          .values({
            ...fields,
            workflows: [...fields.workflows],
            state: "open",
            createdAt: at,
            updatedAt: at,
          })
          .returning();
        if (row === undefined) {
          throw new Error("The release proposal was not kept.");
        }
        return toRecord(row);
      }),
    async approve(id, approved, at) {
      const [row] = await db
        .update(releaseProposals)
        .set({ ...approved, state: "publishing", updatedAt: at })
        .where(and(eq(releaseProposals.id, id), isOpen))
        .returning();
      return row === undefined ? undefined : toRecord(row);
    },
    async reopen(id, at) {
      await db
        .update(releaseProposals)
        .set({ state: "open", updatedAt: at })
        .where(
          and(
            eq(releaseProposals.id, id),
            eq(releaseProposals.state, "publishing"),
          ),
        );
    },
    async published(id, url, at) {
      const [row] = await db
        .update(releaseProposals)
        .set({ state: "published", url, updatedAt: at })
        .where(
          and(
            eq(releaseProposals.id, id),
            eq(releaseProposals.state, "publishing"),
          ),
        )
        .returning();
      if (row === undefined) {
        throw new Error(`Release proposal ${String(id)} is not publishing.`);
      }
      return toRecord(row);
    },
    async close(floorId, state, at) {
      const [row] = await db
        .select()
        .from(releaseProposals)
        .where(and(eq(releaseProposals.floorId, floorId), isOpen));
      if (row === undefined) {
        return undefined;
      }
      await db
        .update(releaseProposals)
        .set({ state, updatedAt: at })
        .where(and(eq(releaseProposals.id, row.id), isOpen));
      return toRecord(row);
    },
  };
}
