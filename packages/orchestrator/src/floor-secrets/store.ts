import { floorSecrets, type Database } from "@ai-office/db";
import type { FloorSecretStage } from "@ai-office/shared";
import { and, asc, eq } from "drizzle-orm";

// Where each Floor's Floor Secrets live (ADR 0023): the `floor_secrets`
// table, or memory for tests. The value is kept sealed, as the service
// sealed it.

/** One Floor Secret, as AI Office stores it. */
export interface FloorSecretRecord {
  readonly id: string;
  readonly floorId: string;
  readonly name: string;
  /** The value, sealed for this row (`floorSecretValueContext`). */
  readonly value: string;
  /** The Stages whose sandboxes get it, in order. */
  readonly stages: readonly FloorSecretStage[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** What can change about a Floor Secret once it is stored. */
export interface FloorSecretChanges {
  /** A new value, sealed. */
  readonly value?: string;
  readonly stages?: readonly FloorSecretStage[];
  readonly updatedAt: Date;
}

export interface FloorSecretStore {
  /** A Floor's secrets, by name. */
  list(floorId: string): Promise<FloorSecretRecord[]>;
  /** Every Floor's secrets, by Floor and name. */
  listAll(): Promise<FloorSecretRecord[]>;
  /** Adds a secret, unless its Floor has one of that name already. */
  add(record: FloorSecretRecord): Promise<"added" | "name_taken">;
  /** Changes a secret; undefined if its Floor has none of that name. */
  update(
    floorId: string,
    name: string,
    changes: FloorSecretChanges,
  ): Promise<FloorSecretRecord | undefined>;
  /** Deletes a secret: the one deleted, if there was one. */
  remove(floorId: string, name: string): Promise<FloorSecretRecord | undefined>;
}

const byFloorAndName = (a: FloorSecretRecord, b: FloorSecretRecord): number =>
  a.floorId.localeCompare(b.floorId) || a.name.localeCompare(b.name);

const copy = (record: FloorSecretRecord): FloorSecretRecord => ({
  ...record,
  stages: [...record.stages],
});

/** Keeps Floor Secrets in memory: for tests. */
export function memoryFloorSecretStore(): FloorSecretStore & {
  readonly secrets: Map<string, FloorSecretRecord>;
} {
  // By `<floorId>\u0000<name>`.
  const secrets = new Map<string, FloorSecretRecord>();
  const keyOf = (floorId: string, name: string) => `${floorId}\u0000${name}`;
  return {
    secrets,
    list: (floorId) =>
      Promise.resolve(
        [...secrets.values()]
          .filter((record) => record.floorId === floorId)
          .sort(byFloorAndName)
          .map(copy),
      ),
    listAll: () =>
      Promise.resolve([...secrets.values()].sort(byFloorAndName).map(copy)),
    add(record) {
      const key = keyOf(record.floorId, record.name);
      if (secrets.has(key)) {
        return Promise.resolve("name_taken");
      }
      secrets.set(key, copy(record));
      return Promise.resolve("added");
    },
    update(floorId, name, changes) {
      const key = keyOf(floorId, name);
      const kept = secrets.get(key);
      if (kept === undefined) {
        return Promise.resolve(undefined);
      }
      const updated: FloorSecretRecord = {
        ...kept,
        ...(changes.value === undefined ? {} : { value: changes.value }),
        ...(changes.stages === undefined ? {} : { stages: changes.stages }),
        updatedAt: changes.updatedAt,
      };
      secrets.set(key, copy(updated));
      return Promise.resolve(copy(updated));
    },
    remove(floorId, name) {
      const key = keyOf(floorId, name);
      const kept = secrets.get(key);
      secrets.delete(key);
      return Promise.resolve(kept === undefined ? undefined : copy(kept));
    },
  };
}

const toRecord = (
  row: typeof floorSecrets.$inferSelect,
): FloorSecretRecord => ({
  ...row,
  stages: row.stages as FloorSecretStage[],
});

/** Keeps Floor Secrets in `floor_secrets`. */
export function databaseFloorSecretStore(db: Database): FloorSecretStore {
  const named = (floorId: string, name: string) =>
    and(eq(floorSecrets.floorId, floorId), eq(floorSecrets.name, name));
  return {
    async list(floorId) {
      const rows = await db
        .select()
        .from(floorSecrets)
        .where(eq(floorSecrets.floorId, floorId))
        .orderBy(asc(floorSecrets.name));
      return rows.map(toRecord);
    },
    async listAll() {
      const rows = await db
        .select()
        .from(floorSecrets)
        .orderBy(asc(floorSecrets.floorId), asc(floorSecrets.name));
      return rows.map(toRecord);
    },
    async add(record) {
      const added = await db
        .insert(floorSecrets)
        .values({ ...record, stages: [...record.stages] })
        .onConflictDoNothing()
        .returning({ id: floorSecrets.id });
      return added.length === 0 ? "name_taken" : "added";
    },
    async update(floorId, name, changes) {
      const [row] = await db
        .update(floorSecrets)
        .set({
          ...(changes.value === undefined ? {} : { value: changes.value }),
          ...(changes.stages === undefined
            ? {}
            : { stages: [...changes.stages] }),
          updatedAt: changes.updatedAt,
        })
        .where(named(floorId, name))
        .returning();
      return row === undefined ? undefined : toRecord(row);
    },
    async remove(floorId, name) {
      const [row] = await db
        .delete(floorSecrets)
        .where(named(floorId, name))
        .returning();
      return row === undefined ? undefined : toRecord(row);
    },
  };
}
