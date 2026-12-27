import { newProducts, type Database } from "@ai-office/db";
import {
  newProductKinds,
  newProductSteps,
  type NewProductKind,
  type NewProductStep,
} from "@ai-office/shared";
import { and, desc, eq, isNull, ne } from "drizzle-orm";

// Where New Products are kept (their PRD, FR-543), each step as it is
// reached, so one can be stopped and carried on: the `new_products` table,
// or memory for tests. One repository has one New Product at a time.

export interface NewProductRecord {
  readonly id: string;
  /** The Floor it was started on. */
  readonly startedOn: string;
  readonly name: string;
  readonly idea: string;
  readonly kind: NewProductKind;
  /** `owner/name` on GitHub. */
  readonly repository: string;
  readonly step: NewProductStep;
  readonly floorId: string | null;
  readonly sessionId: number | null;
  readonly pullRequest: number | null;
  readonly createdAt: Date;
  readonly readyAt: Date | null;
  readonly removedAt: Date | null;
}

export interface NewProductStore {
  /**
   * Keeps a new one: `exists` when its id is kept already, `taken` when
   * its repository is another's.
   */
  create(product: NewProductRecord): Promise<"created" | "exists" | "taken">;
  get(id: string): Promise<NewProductRecord | undefined>;
  save(product: NewProductRecord): Promise<void>;
  /** Neither ready nor removed, newest first. */
  unfinished(): Promise<NewProductRecord[]>;
  /** The one whose own Floor this is, unless it was removed. */
  ofFloor(floorId: string): Promise<NewProductRecord | undefined>;
}

const sameRepository = (a: string, b: string): boolean =>
  a.toLowerCase() === b.toLowerCase();

export function memoryNewProductStore(): NewProductStore {
  const kept = new Map<string, NewProductRecord>();
  return {
    create(product) {
      if (kept.has(product.id)) {
        return Promise.resolve("exists");
      }
      if (
        [...kept.values()].some(
          ({ repository, removedAt }) =>
            removedAt === null &&
            sameRepository(repository, product.repository),
        )
      ) {
        return Promise.resolve("taken");
      }
      kept.set(product.id, product);
      return Promise.resolve("created");
    },
    get: (id) => Promise.resolve(kept.get(id)),
    save(product) {
      kept.set(product.id, product);
      return Promise.resolve();
    },
    unfinished: () =>
      Promise.resolve(
        [...kept.values()]
          .filter(
            ({ step, removedAt }) => step !== "ready" && removedAt === null,
          )
          .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
      ),
    ofFloor: (floorId) =>
      Promise.resolve(
        [...kept.values()].find(
          (product) =>
            product.floorId === floorId && product.removedAt === null,
        ),
      ),
  };
}

type Row = typeof newProducts.$inferSelect;

const recordOf = (row: Row): NewProductRecord => {
  const kind = newProductKinds.find((each) => each === row.kind);
  const step = newProductSteps.find((each) => each === row.step);
  if (kind === undefined || step === undefined) {
    throw new Error(`The New Product ${row.id} has an unknown kind or step.`);
  }
  return { ...row, kind, step };
};

export function databaseNewProductStore(db: Database): NewProductStore {
  const get = async (id: string): Promise<NewProductRecord | undefined> => {
    const [row] = await db
      .select()
      .from(newProducts)
      .where(eq(newProducts.id, id));
    return row === undefined ? undefined : recordOf(row);
  };
  return {
    async create(product) {
      const rows = await db
        .insert(newProducts)
        .values(product)
        .onConflictDoNothing()
        .returning({ id: newProducts.id });
      return rows.length > 0
        ? "created"
        : (await get(product.id)) === undefined
          ? "taken"
          : "exists";
    },
    get,
    async save(product) {
      await db
        .update(newProducts)
        .set(product)
        .where(eq(newProducts.id, product.id));
    },
    async unfinished() {
      const rows = await db
        .select()
        .from(newProducts)
        .where(
          and(ne(newProducts.step, "ready"), isNull(newProducts.removedAt)),
        )
        .orderBy(desc(newProducts.createdAt));
      return rows.map(recordOf);
    },
    async ofFloor(floorId) {
      const [row] = await db
        .select()
        .from(newProducts)
        .where(
          and(eq(newProducts.floorId, floorId), isNull(newProducts.removedAt)),
        );
      return row === undefined ? undefined : recordOf(row);
    },
  };
}
