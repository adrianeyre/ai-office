import {
  skills,
  skillSourceChecks,
  skillVersions,
  type Database,
} from "@ai-office/db";
import { changedBySchema, type ChangedBy } from "@ai-office/events";
import {
  maxSkillVersions,
  skillFileSchema,
  type SkillFile,
  type SkillOrigin,
  type SkillSource,
  type SkillVersionChange,
} from "@ai-office/shared";
import { and, asc, desc, eq, lte } from "drizzle-orm";

// Where the office Skill library lives (PRD FR-72): the `skills` table, or
// memory for tests. Beside each Skill are its past versions (Skill history
// PRD, FR-316) and what its Git source held when last read (FR-319).

/** How, when and by whom a version was made. */
export interface SkillMade {
  readonly change: SkillVersionChange;
  readonly at: Date;
  /** Null when it is not known. */
  readonly by: ChangedBy | null;
}

/** What a version holds, and what going back to it restores. */
export interface SkillVersionRecord {
  /** From 1. */
  readonly version: number;
  readonly name: string;
  readonly description: string;
  readonly source: SkillSource;
  readonly origin: SkillOrigin | null;
  readonly files: readonly SkillFile[];
  readonly digest: string;
  /** The SHA-256 of what was last read from its Git source; null if unknown. */
  readonly importedDigest: string | null;
  readonly reviewedAt: Date | null;
  readonly made: SkillMade;
}

/** A Skill as the library holds it. */
export interface SkillRecord {
  readonly id: string;
  /** From its `SKILL.md`'s frontmatter; unique in the library. */
  readonly name: string;
  readonly description: string;
  readonly source: SkillSource;
  /** Where in its Git repository it came from; null unless imported from Git. */
  readonly origin: SkillOrigin | null;
  /** Its whole folder, `SKILL.md` first, then by path. */
  readonly files: readonly SkillFile[];
  /** The SHA-256 of `files`, which a review names. */
  readonly digest: string;
  readonly enabled: boolean;
  /** When the Owner reviewed it; null for an imported Skill not yet reviewed. */
  readonly reviewedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  /** The number of the version it holds now, from 1. */
  readonly version: number;
  /** How that version was made. */
  readonly made: SkillMade;
  /**
   * For one imported from Git, the SHA-256 of the files as last read from
   * there, so `digest` differs once the Owner edits it. Null if unknown.
   */
  readonly importedDigest: string | null;
}

/** A Skill to add: it starts at version 1, made as it is added. */
export type NewSkill = Omit<
  SkillRecord,
  "version" | "made" | "importedDigest"
> & {
  readonly importedDigest?: string | null;
  /** Who added it; null or absent when that is not known. */
  readonly addedBy?: ChangedBy | null;
};

/** What a Skill's Git source held when it was last checked (FR-319). */
export interface SkillSourceCheck {
  readonly checkedAt: Date;
  /** Why the last check failed; null when it did not. */
  readonly error: string | null;
  /** What was last read, a failed check since then aside; null if nothing. */
  readonly read: {
    readonly commit: string;
    readonly digest: string;
    readonly files: readonly SkillFile[];
  } | null;
}

/** What can change about a Skill once it is in the library. */
export interface SkillChanges {
  readonly name?: string;
  readonly description?: string;
  readonly files?: readonly SkillFile[];
  readonly digest?: string;
  readonly enabled?: boolean;
  readonly reviewedAt?: Date | null;
  readonly updatedAt: Date;
  readonly source?: SkillSource;
  readonly origin?: SkillOrigin | null;
  readonly importedDigest?: string | null;
  /**
   * Makes a new version: the one before it is kept in the history, in the
   * same write, and the oldest past `maxSkillVersions` is dropped.
   */
  readonly made?: SkillMade;
}

export interface SkillStore {
  /** By name. */
  list(): Promise<SkillRecord[]>;
  get(id: string): Promise<SkillRecord | undefined>;
  /** Adds a Skill, unless another one has its name. */
  add(skill: NewSkill): Promise<"added" | "name_taken">;
  /**
   * Changes a Skill: undefined if there is none by that id, `name_taken`
   * if another one has the new name, and `changed` if `ifDigest` is given
   * and its files no longer have that digest.
   */
  update(
    id: string,
    changes: SkillChanges,
    ifDigest?: string,
  ): Promise<SkillRecord | "name_taken" | "changed" | undefined>;
  /**
   * Deletes a Skill, its versions and its source check, answering with it;
   * undefined if there was none.
   */
  remove(id: string): Promise<SkillRecord | undefined>;
  /** Its past versions, newest first, without the one it holds now. */
  versions(id: string): Promise<SkillVersionRecord[]>;
  /** What each Skill's source held when last checked, by Skill. */
  sourceChecks(): Promise<Map<string, SkillSourceCheck>>;
  /** Records a check; nothing happens if the Skill is gone. */
  recordSourceCheck(id: string, check: SkillSourceCheck): Promise<void>;
}

/** The version `skill` holds now, as the history keeps it. */
export const versionOf = (skill: SkillRecord): SkillVersionRecord => ({
  version: skill.version,
  name: skill.name,
  description: skill.description,
  source: skill.source,
  origin: skill.origin,
  files: skill.files,
  digest: skill.digest,
  importedDigest: skill.importedDigest,
  reviewedAt: skill.reviewedAt,
  made: skill.made,
});

const byName = (a: SkillRecord, b: SkillRecord): number =>
  a.name.localeCompare(b.name);

/** Keeps Skills in memory: for tests. */
export function memorySkillStore(): SkillStore & {
  readonly skills: Map<string, SkillRecord>;
} {
  const all = new Map<string, SkillRecord>();
  const past = new Map<string, SkillVersionRecord[]>();
  const checks = new Map<string, SkillSourceCheck>();
  const copy = (skill: SkillRecord): SkillRecord => structuredClone(skill);
  const nameTaken = (name: string, except?: string): boolean =>
    [...all.values()].some(
      (skill) => skill.name === name && skill.id !== except,
    );
  return {
    skills: all,
    list() {
      return Promise.resolve([...all.values()].sort(byName).map(copy));
    },
    get(id) {
      const skill = all.get(id);
      return Promise.resolve(skill === undefined ? undefined : copy(skill));
    },
    add(skill) {
      if (all.has(skill.id)) {
        return Promise.reject(new Error(`Skill ${skill.id} exists.`));
      }
      if (nameTaken(skill.name)) {
        return Promise.resolve("name_taken");
      }
      const { addedBy, importedDigest, ...added } = skill;
      all.set(
        skill.id,
        copy({
          ...added,
          version: 1,
          made: { change: "added", at: skill.createdAt, by: addedBy ?? null },
          importedDigest: importedDigest ?? null,
        }),
      );
      return Promise.resolve("added");
    },
    update(id, changes, ifDigest) {
      const skill = all.get(id);
      if (skill === undefined) {
        return Promise.resolve(undefined);
      }
      if (ifDigest !== undefined && skill.digest !== ifDigest) {
        return Promise.resolve("changed");
      }
      if (changes.name !== undefined && nameTaken(changes.name, id)) {
        return Promise.resolve("name_taken");
      }
      if (
        (changes.enabled ?? skill.enabled) &&
        (changes.reviewedAt === undefined
          ? skill.reviewedAt
          : changes.reviewedAt) === null
      ) {
        // As the table's `skills_enabled_reviewed` check does.
        return Promise.reject(
          new Error("A Skill is enabled only once it is reviewed."),
        );
      }
      if (changes.made !== undefined) {
        past.set(
          id,
          [structuredClone(versionOf(skill)), ...(past.get(id) ?? [])].slice(
            0,
            maxSkillVersions,
          ),
        );
      }
      const updated = copy({
        ...skill,
        ...changes,
        version: skill.version + (changes.made === undefined ? 0 : 1),
      });
      all.set(id, updated);
      return Promise.resolve(copy(updated));
    },
    remove(id) {
      const skill = all.get(id);
      all.delete(id);
      past.delete(id);
      checks.delete(id);
      return Promise.resolve(skill);
    },
    versions(id) {
      return Promise.resolve(structuredClone(past.get(id) ?? []));
    },
    sourceChecks() {
      return Promise.resolve(structuredClone(checks));
    },
    recordSourceCheck(id, check) {
      if (all.has(id)) {
        checks.set(id, structuredClone(check));
      }
      return Promise.resolve();
    },
  };
}

type SkillRow = typeof skills.$inferSelect;
type VersionRow = typeof skillVersions.$inferSelect;

/** What a Skill's row and a past version's have in common. */
const versionFields = (row: SkillRow | VersionRow): SkillVersionRecord => ({
  version: row.version,
  name: row.name,
  description: row.description,
  source:
    row.source === "git"
      ? "git"
      : row.source === "upload"
        ? "upload"
        : row.source === "template"
          ? "template"
          : "editor",
  origin:
    row.gitUrl === null || row.gitCommit === null || row.gitPath === null
      ? null
      : {
          url: row.gitUrl,
          ref: row.gitRef,
          commit: row.gitCommit,
          path: row.gitPath,
        },
  files: skillFileSchema.array().parse(row.files),
  digest: row.digest,
  importedDigest: row.importedDigest,
  reviewedAt: row.reviewedAt,
  made: {
    // The table's check holds it to these.
    change: row.versionChange as SkillVersionChange,
    at: row.versionAt,
    by: row.versionBy === null ? null : changedBySchema.parse(row.versionBy),
  },
});

const toRecord = (row: SkillRow): SkillRecord => ({
  ...versionFields(row),
  id: row.id,
  enabled: row.enabled,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

/** An origin's columns; all null for a Skill that is not from Git. */
const originColumns = (origin: SkillOrigin | null) => ({
  gitUrl: origin?.url ?? null,
  gitRef: origin?.ref ?? null,
  gitCommit: origin?.commit ?? null,
  gitPath: origin?.path ?? null,
});

const madeColumns = (made: SkillMade) => ({
  versionChange: made.change,
  versionAt: made.at,
  versionBy: made.by,
});

/** Whether `error` is Postgres refusing a second Skill of one name. */
const isNameTaken = (error: unknown): boolean => {
  for (
    let cause: unknown = error;
    typeof cause === "object" && cause !== null;
    cause = (cause as { cause?: unknown }).cause
  ) {
    const { code, constraint } = cause as {
      code?: unknown;
      constraint?: unknown;
    };
    if (code === "23505" && constraint === "skills_name_unique") {
      return true;
    }
  }
  return false;
};

/** Keeps Skills in the `skills` table. */
export function databaseSkillStore(db: Database): SkillStore {
  const get = async (id: string): Promise<SkillRecord | undefined> => {
    const [row] = await db.select().from(skills).where(eq(skills.id, id));
    return row === undefined ? undefined : toRecord(row);
  };

  return {
    async list() {
      const rows = await db.select().from(skills).orderBy(asc(skills.name));
      return rows.map(toRecord);
    },

    get,

    async add(skill) {
      try {
        await db.insert(skills).values({
          id: skill.id,
          name: skill.name,
          description: skill.description,
          source: skill.source,
          ...originColumns(skill.origin),
          files: skill.files,
          digest: skill.digest,
          enabled: skill.enabled,
          reviewedAt: skill.reviewedAt,
          createdAt: skill.createdAt,
          updatedAt: skill.updatedAt,
          importedDigest: skill.importedDigest ?? null,
          ...madeColumns({
            change: "added",
            at: skill.createdAt,
            by: skill.addedBy ?? null,
          }),
        });
        return "added";
      } catch (error) {
        if (isNameTaken(error)) {
          return "name_taken";
        }
        throw error;
      }
    },

    async update(id, changes, ifDigest) {
      const { made, origin, ...fields } = changes;
      try {
        return await db.transaction(async (tx) => {
          // Locked, so each version is kept once and numbered in turn.
          const [before] = await tx
            .select()
            .from(skills)
            .where(eq(skills.id, id))
            .for("update");
          if (before === undefined) {
            return undefined;
          }
          if (ifDigest !== undefined && before.digest !== ifDigest) {
            return "changed";
          }
          if (made !== undefined) {
            const { source, files, digest, name, description } = before;
            await tx.insert(skillVersions).values({
              skillId: id,
              version: before.version,
              name,
              description,
              source,
              gitUrl: before.gitUrl,
              gitRef: before.gitRef,
              gitCommit: before.gitCommit,
              gitPath: before.gitPath,
              files,
              digest,
              importedDigest: before.importedDigest,
              reviewedAt: before.reviewedAt,
              versionChange: before.versionChange,
              versionAt: before.versionAt,
              versionBy: before.versionBy,
            });
            await tx
              .delete(skillVersions)
              .where(
                and(
                  eq(skillVersions.skillId, id),
                  lte(skillVersions.version, before.version - maxSkillVersions),
                ),
              );
          }
          const [row] = await tx
            .update(skills)
            .set({
              ...fields,
              ...(origin === undefined ? {} : originColumns(origin)),
              ...(made === undefined
                ? {}
                : { ...madeColumns(made), version: before.version + 1 }),
            })
            .where(eq(skills.id, id))
            .returning();
          return row === undefined ? undefined : toRecord(row);
        });
      } catch (error) {
        if (isNameTaken(error)) {
          return "name_taken";
        }
        throw error;
      }
    },

    async remove(id) {
      const [row] = await db
        .delete(skills)
        .where(eq(skills.id, id))
        .returning();
      return row === undefined ? undefined : toRecord(row);
    },

    async versions(id) {
      const rows = await db
        .select()
        .from(skillVersions)
        .where(eq(skillVersions.skillId, id))
        .orderBy(desc(skillVersions.version));
      return rows.map(versionFields);
    },

    async sourceChecks() {
      const rows = await db.select().from(skillSourceChecks);
      return new Map(
        rows.map((row) => [
          row.skillId,
          {
            checkedAt: row.checkedAt,
            error: row.error,
            read:
              row.gitCommit === null || row.digest === null
                ? null
                : {
                    commit: row.gitCommit,
                    digest: row.digest,
                    files: skillFileSchema.array().parse(row.files),
                  },
          },
        ]),
      );
    },

    async recordSourceCheck(id, check) {
      const columns = {
        checkedAt: check.checkedAt,
        error: check.error,
        gitCommit: check.read?.commit ?? null,
        digest: check.read?.digest ?? null,
        files: check.read?.files ?? null,
      };
      await db.transaction(async (tx) => {
        // Locked, so it is not deleted between this and the write.
        const [skill] = await tx
          .select({ id: skills.id })
          .from(skills)
          .where(eq(skills.id, id))
          .for("share");
        if (skill !== undefined) {
          await tx
            .insert(skillSourceChecks)
            .values({ skillId: id, ...columns })
            .onConflictDoUpdate({
              target: skillSourceChecks.skillId,
              set: columns,
            });
        }
      });
    },
  };
}
