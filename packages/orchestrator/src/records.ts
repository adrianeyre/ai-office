import type { Database } from "@ai-office/db";
import { asc, eq, type InferSelectModel } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";

// Where records with an id of their own on a Floor are kept, oldest first:
// a table, or memory for tests. What may not be there twice is a unique
// index of the table, which memory is told as `conflicts`.

interface FloorRow {
  readonly id: string;
  readonly floorId: string;
  readonly createdAt: Date;
}

export interface Records<Row extends FloorRow> {
  readonly list: (floorId: string) => Promise<Row[]>;
  readonly get: (id: string) => Promise<Row | undefined>;
  /** Keeps a new one; false when one it conflicts with is there. */
  readonly add: (row: Row) => Promise<boolean>;
  readonly update: (
    id: string,
    changes: Partial<Omit<Row, "id" | "floorId" | "createdAt">>,
  ) => Promise<Row | undefined>;
  readonly remove: (id: string) => Promise<void>;
}

/** Keeps them in memory: for tests. */
export function memoryRecords<Row extends FloorRow>(
  conflicts: (a: Row, b: Row) => boolean = () => false,
): Records<Row> {
  const rows = new Map<string, Row>();
  const copy = (row: Row): Row => structuredClone(row);
  const clashes = (row: Row): boolean =>
    [...rows.values()].some(
      (other) =>
        other.id !== row.id &&
        other.floorId === row.floorId &&
        conflicts(row, other),
    );
  return {
    list: (floorId) =>
      Promise.resolve(
        [...rows.values()]
          .filter((row) => row.floorId === floorId)
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .map(copy),
      ),
    get(id) {
      const row = rows.get(id);
      return Promise.resolve(row === undefined ? undefined : copy(row));
    },
    add(row) {
      if (rows.has(row.id) || clashes(row)) {
        return Promise.resolve(false);
      }
      rows.set(row.id, copy(row));
      return Promise.resolve(true);
    },
    update(id, changes) {
      const row = rows.get(id);
      if (row === undefined) {
        return Promise.resolve(undefined);
      }
      const changed = { ...row, ...changes };
      if (clashes(changed)) {
        return Promise.reject(new Error("There is one like it already."));
      }
      rows.set(id, copy(changed));
      return Promise.resolve(copy(changed));
    },
    remove(id) {
      rows.delete(id);
      return Promise.resolve();
    },
  };
}

type FloorTable = PgTable & {
  readonly id: PgColumn;
  readonly floorId: PgColumn;
  readonly createdAt: PgColumn;
};

/**
 * Keeps them in `table`, whose rows are `Row`s: its checks hold what a
 * column's own type does not say, such as which states there are.
 */
export function databaseRecords<
  Table extends FloorTable,
  Row extends FloorRow & InferSelectModel<Table>,
>(db: Database, table: Table): Records<Row> {
  // The table's own type is lost to drizzle's builders here.
  const plain = table as FloorTable;
  return {
    async list(floorId) {
      return (await db
        .select()
        .from(plain)
        .where(eq(table.floorId, floorId))
        .orderBy(asc(table.createdAt), asc(table.id))) as Row[];
    },
    async get(id) {
      const [row] = await db.select().from(plain).where(eq(table.id, id));
      return row as Row | undefined;
    },
    async add(row) {
      const added = await db
        .insert(plain)
        .values(row)
        .onConflictDoNothing()
        .returning({ id: table.id });
      return added.length > 0;
    },
    async update(id, changes) {
      const [row] = await db
        .update(plain)
        .set(changes)
        .where(eq(table.id, id))
        .returning();
      return row as Row | undefined;
    },
    async remove(id) {
      await db.delete(plain).where(eq(table.id, id));
    },
  };
}
