import {
  codeMapChanges,
  codeMapCommits,
  codeMapFiles,
  type Database,
} from "@ai-office/db";
import { and, eq, inArray, lt, or, sql } from "drizzle-orm";

import {
  factsVersion,
  linesOf,
  type Dialect,
  type FileFacts,
  type FileUses,
} from "./facts.ts";
import type { FileTies, SymbolAt } from "./graph.ts";

// Where the Code Map is kept (Code Map PRD, FR-629, FR-631; ADR 0036):
// `code_map_commits`, `code_map_files` and `code_map_changes`, or memory
// for tests. What it holds comes from `parse.ts`, whose version is part of
// what a file is kept under, so what is read back is as it was written.

/** What a file's facts are kept under. */
export interface FileKey {
  readonly blob: string;
  readonly dialect: Dialect;
}

export interface MappedFile extends FileKey {
  readonly path: string;
}

export interface MappedCommit {
  readonly commit: string;
  readonly files: readonly MappedFile[];
  /** How many files its limits left out (FR-634). */
  readonly leftOut: number;
}

export const keyOf = ({ blob, dialect }: FileKey): string =>
  `${blob}:${dialect}`;

export interface CodeMapStore {
  commit(floorId: string, commit: string): Promise<MappedCommit | undefined>;
  /** The default branch's latest commit that was mapped. */
  latest(floorId: string): Promise<MappedCommit | undefined>;
  /** Keeps a commit; as the default branch's latest, in place of the last. */
  saveCommit(
    floorId: string,
    mapped: MappedCommit,
    options: { readonly isDefault: boolean; readonly at: Date },
  ): Promise<void>;
  /** Which of `files` have been parsed, by `keyOf`. */
  known(floorId: string, files: readonly FileKey[]): Promise<Set<string>>;
  saveFiles(
    floorId: string,
    files: readonly (FileKey & { readonly facts: FileFacts })[],
    at: Date,
  ): Promise<void>;
  /** What ties each of `files` to others, by `keyOf`. */
  ties(
    floorId: string,
    files: readonly FileKey[],
  ): Promise<Map<string, FileTies>>;
  uses(
    floorId: string,
    files: readonly FileKey[],
  ): Promise<Map<string, FileUses>>;
  /** The uses of those of `files` that use one of `names` on anything. */
  usesNaming(
    floorId: string,
    files: readonly FileKey[],
    names: readonly string[],
  ): Promise<Map<string, FileUses>>;
  /** Notes that `commit` changed the declarations of `symbols`. */
  saveChanges(
    floorId: string,
    symbols: readonly SymbolAt[],
    commit: string,
    at: Date,
  ): Promise<void>;
  /** The mapped commit that last changed it, if one has. */
  lastChange(floorId: string, symbol: SymbolAt): Promise<string | undefined>;
  /**
   * Deletes the commits mapped before `before`, but each default branch's
   * latest, and the files added before it that no commit left has.
   * Resolves with how many commits went.
   */
  deleteBefore(before: Date): Promise<number>;
}

/** A symbol too long for its row's key is not noted. */
const fits = ({ path, name }: SymbolAt): boolean =>
  Buffer.byteLength(path) + Buffer.byteLength(name) <= 2_000;

const tiesOf = (facts: FileFacts): FileTies => {
  const { links, tsconfig, package: manifest, minified } = facts;
  return {
    links,
    ...(tsconfig === undefined ? {} : { tsconfig }),
    ...(manifest === undefined ? {} : { package: manifest }),
    ...(minified === undefined ? {} : { minified }),
  };
};

/** Keeps them in memory: for tests. */
export function memoryCodeMapStore(): CodeMapStore {
  const commits = new Map<
    string,
    { floorId: string; mapped: MappedCommit; isDefault: boolean; at: Date }
  >();
  const files = new Map<
    string,
    { floorId: string; key: string; facts: FileFacts; at: Date }
  >();
  const changes = new Map<string, string>();
  const idOf = (...parts: readonly string[]): string => JSON.stringify(parts);
  const pick = <Part>(
    floorId: string,
    keys: readonly FileKey[],
    part: (facts: FileFacts) => Part | undefined,
  ): Map<string, Part> =>
    new Map(
      keys.flatMap((key) => {
        const file = files.get(idOf(floorId, keyOf(key)));
        const picked = file === undefined ? undefined : part(file.facts);
        return picked === undefined ? [] : [[keyOf(key), picked] as const];
      }),
    );
  return {
    commit: (floorId, commit) =>
      Promise.resolve(commits.get(idOf(floorId, commit))?.mapped),
    latest: (floorId) =>
      Promise.resolve(
        [...commits.values()].find(
          (each) => each.floorId === floorId && each.isDefault,
        )?.mapped,
      ),
    saveCommit(floorId, mapped, { isDefault, at }) {
      const id = idOf(floorId, mapped.commit);
      if (isDefault) {
        for (const each of commits.values()) {
          each.isDefault &&= each.floorId !== floorId;
        }
      }
      commits.set(id, {
        floorId,
        mapped,
        isDefault: isDefault || commits.get(id)?.isDefault === true,
        at,
      });
      return Promise.resolve();
    },
    known: (floorId, keys) =>
      Promise.resolve(new Set(pick(floorId, keys, () => true).keys())),
    saveFiles(floorId, parsed, at) {
      for (const { facts, ...key } of parsed) {
        const id = idOf(floorId, keyOf(key));
        files.set(id, { floorId, key: keyOf(key), facts, at });
      }
      return Promise.resolve();
    },
    ties: (floorId, keys) => Promise.resolve(pick(floorId, keys, tiesOf)),
    uses: (floorId, keys) =>
      Promise.resolve(pick(floorId, keys, ({ uses }) => uses)),
    usesNaming: (floorId, keys, names) =>
      Promise.resolve(
        pick(floorId, keys, ({ uses }) =>
          names.some(
            (name) =>
              linesOf(uses.members, name).length > 0 ||
              linesOf(uses.globals, name).length > 0,
          )
            ? uses
            : undefined,
        ),
      ),
    saveChanges(floorId, symbols, commit) {
      for (const symbol of symbols.filter(fits)) {
        changes.set(idOf(floorId, symbol.path, symbol.name), commit);
      }
      return Promise.resolve();
    },
    lastChange: (floorId, { path, name }) =>
      Promise.resolve(changes.get(idOf(floorId, path, name))),
    deleteBefore(before) {
      let deleted = 0;
      for (const [id, { at, isDefault }] of commits) {
        if (at < before && !isDefault) {
          commits.delete(id);
          deleted += 1;
        }
      }
      const held = new Set(
        [...commits.values()].flatMap(({ floorId, mapped }) =>
          mapped.files.map((file) => idOf(floorId, keyOf(file))),
        ),
      );
      for (const [id, { at }] of files) {
        if (at < before && !held.has(id)) {
          files.delete(id);
        }
      }
      return Promise.resolve(deleted);
    },
  };
}

/** How many files one query reads or writes. */
const filesAtOnce = 500;

const inBatches = <Item>(items: readonly Item[]): Item[][] =>
  Array.from({ length: Math.ceil(items.length / filesAtOnce) }, (_, index) =>
    items.slice(index * filesAtOnce, (index + 1) * filesAtOnce),
  );

/** Keeps them in the database. */
export function databaseCodeMapStore(db: Database): CodeMapStore {
  const commitOf = (
    row: typeof codeMapCommits.$inferSelect | undefined,
  ): MappedCommit | undefined =>
    row === undefined
      ? undefined
      : {
          commit: row.commit,
          files: (row.files as [string, string, Dialect][]).map(
            ([path, blob, dialect]) => ({ path, blob, dialect }),
          ),
          leftOut: row.leftOut,
        };
  const among = (floorId: string, keys: readonly FileKey[]) =>
    and(
      eq(codeMapFiles.floorId, floorId),
      eq(codeMapFiles.version, factsVersion),
      // The dialect is told apart below: a blob rarely has two.
      inArray(codeMapFiles.blob, [...new Set(keys.map(({ blob }) => blob))]),
    );
  const asked = (keys: readonly FileKey[]) => {
    const all = new Set(keys.map(keyOf));
    return (row: { blob: string; dialect: string }): string | undefined => {
      const key = `${row.blob}:${row.dialect}`;
      return all.has(key) ? key : undefined;
    };
  };
  /** Rows read a batch at a time, so that no query holds AI Office up. */
  const read = async <Row extends { blob: string; dialect: string }, Part>(
    keys: readonly FileKey[],
    query: (batch: readonly FileKey[]) => Promise<Row[]>,
    part: (row: Row) => Part,
  ): Promise<Map<string, Part>> => {
    const found = new Map<string, Part>();
    for (const batch of inBatches(keys)) {
      const wanted = asked(batch);
      for (const row of await query(batch)) {
        const key = wanted(row);
        if (key !== undefined) {
          found.set(key, part(row));
        }
      }
    }
    return found;
  };
  const { blob, dialect } = codeMapFiles;
  return {
    async commit(floorId, commit) {
      const [row] = await db
        .select()
        .from(codeMapCommits)
        .where(
          and(
            eq(codeMapCommits.floorId, floorId),
            eq(codeMapCommits.commit, commit),
          ),
        );
      return commitOf(row);
    },
    async latest(floorId) {
      const [row] = await db
        .select()
        .from(codeMapCommits)
        .where(
          and(eq(codeMapCommits.floorId, floorId), codeMapCommits.isDefault),
        );
      return commitOf(row);
    },
    async saveCommit(floorId, mapped, { isDefault, at }) {
      await db.transaction(async (tx) => {
        if (isDefault) {
          await tx
            .update(codeMapCommits)
            .set({ isDefault: false })
            .where(
              and(
                eq(codeMapCommits.floorId, floorId),
                codeMapCommits.isDefault,
              ),
            );
        }
        const files = mapped.files.map((file) => [
          file.path,
          file.blob,
          file.dialect,
        ]);
        await tx
          .insert(codeMapCommits)
          .values({
            floorId,
            commit: mapped.commit,
            isDefault,
            files,
            leftOut: mapped.leftOut,
            mappedAt: at,
          })
          .onConflictDoUpdate({
            target: [codeMapCommits.floorId, codeMapCommits.commit],
            set: {
              ...(isDefault ? { isDefault } : {}),
              files,
              leftOut: mapped.leftOut,
              mappedAt: at,
            },
          });
      });
    },
    async known(floorId, keys) {
      return new Set(
        (
          await read(
            keys,
            (batch) =>
              db
                .select({ blob, dialect })
                .from(codeMapFiles)
                .where(among(floorId, batch)),
            () => true,
          )
        ).keys(),
      );
    },
    async saveFiles(floorId, parsed, at) {
      for (const batch of inBatches(parsed)) {
        await db
          .insert(codeMapFiles)
          .values(
            batch.map(({ facts, ...key }) => ({
              floorId,
              blob: key.blob,
              dialect: key.dialect,
              version: factsVersion,
              ties: tiesOf(facts),
              uses: facts.uses,
              addedAt: at,
            })),
          )
          .onConflictDoNothing();
      }
    },
    ties: (floorId, keys) =>
      read(
        keys,
        (batch) =>
          db
            .select({ blob, dialect, ties: codeMapFiles.ties })
            .from(codeMapFiles)
            .where(among(floorId, batch)),
        ({ ties }) => ties as FileTies,
      ),
    uses: (floorId, keys) =>
      read(
        keys,
        (batch) =>
          db
            .select({ blob, dialect, uses: codeMapFiles.uses })
            .from(codeMapFiles)
            .where(among(floorId, batch)),
        ({ uses }) => uses as FileUses,
      ),
    usesNaming(floorId, keys, names) {
      const wanted = sql`ARRAY[${sql.join(
        names.map((name) => sql`${name}`),
        sql`, `,
      )}]::text[]`;
      return names.length === 0
        ? Promise.resolve(new Map())
        : read(
            keys,
            (batch) =>
              db
                .select({ blob, dialect, uses: codeMapFiles.uses })
                .from(codeMapFiles)
                .where(
                  and(
                    among(floorId, batch),
                    or(
                      sql`jsonb_exists_any(${codeMapFiles.uses}->'members', ${wanted})`,
                      sql`jsonb_exists_any(${codeMapFiles.uses}->'globals', ${wanted})`,
                    ),
                  ),
                ),
            ({ uses }) => uses as FileUses,
          );
    },
    async saveChanges(floorId, symbols, commit, at) {
      for (const batch of inBatches(symbols.filter(fits))) {
        await db
          .insert(codeMapChanges)
          .values(
            batch.map(({ path, name }) => ({
              floorId,
              path,
              name,
              commit,
              changedAt: at,
            })),
          )
          .onConflictDoUpdate({
            target: [
              codeMapChanges.floorId,
              codeMapChanges.path,
              codeMapChanges.name,
            ],
            set: { commit, changedAt: at },
          });
      }
    },
    async lastChange(floorId, { path, name }) {
      const [row] = await db
        .select({ commit: codeMapChanges.commit })
        .from(codeMapChanges)
        .where(
          and(
            eq(codeMapChanges.floorId, floorId),
            eq(codeMapChanges.path, path),
            eq(codeMapChanges.name, name),
          ),
        );
      return row?.commit;
    },
    async deleteBefore(before) {
      const deleted = await db
        .delete(codeMapCommits)
        .where(
          and(
            lt(codeMapCommits.mappedAt, before),
            sql`NOT ${codeMapCommits.isDefault}`,
          ),
        );
      await db.execute(sql`
        DELETE FROM ${codeMapFiles} AS "file"
        USING (
          SELECT "kept"."floor_id", "kept"."blob", "kept"."dialect", "kept"."version"
          FROM ${codeMapFiles} AS "kept"
          LEFT JOIN (
            SELECT DISTINCT "mapped"."floor_id", "entry"->>1 AS "blob", "entry"->>2 AS "dialect"
            FROM ${codeMapCommits} AS "mapped",
              jsonb_array_elements("mapped"."files") AS "entry"
          ) AS "held" USING ("floor_id", "blob", "dialect")
          WHERE "kept"."added_at" < ${before.toISOString()}::timestamptz
            AND ("held"."blob" IS NULL OR "kept"."version" <> ${factsVersion})
        ) AS "gone"
        WHERE "file"."floor_id" = "gone"."floor_id"
          AND "file"."blob" = "gone"."blob"
          AND "file"."dialect" = "gone"."dialect"
          AND "file"."version" = "gone"."version"`);
      return deleted.rowCount ?? 0;
    },
  };
}
