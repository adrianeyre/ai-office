import { createHash, randomUUID } from "node:crypto";

import {
  currentChangedBy,
  settingChange,
  type ConfigChange,
  type EventBus,
} from "@ai-office/events";
import {
  addSkillRequestSchema,
  describeSkill,
  importSkillRequestSchema,
  importedSkillSources,
  skillErrorCodes,
  skillFilesInOrder,
  skillFilesSchema,
  skillProblems,
  type AddSkillRequest,
  type ImportSkillRequest,
  type SkillFile,
  type SkillOrigin,
  type SkillSource,
  type SkillSourceChecks,
  type SkillSourceStatus,
  type SkillSourceUpdate,
  type SkillUpdate,
} from "@ai-office/shared";

import { SkillError } from "./errors.ts";
import type { FetchedSkill, SkillRepository } from "./git.ts";
import {
  versionOf,
  type SkillChanges,
  type SkillMade,
  type SkillRecord,
  type SkillSourceCheck,
  type SkillStore,
  type SkillVersionRecord,
} from "./store.ts";

// The office Skill library (PRD §6.14, FR-71, FR-72, FR-76): Skills in the
// Agent Skills format, added by upload, by import from a Git repository,
// or in the editor, then edited, turned on and off, and removed.
//
// Skills are instructions that reach models, so they are trusted input.
// One written in the editor is the Owner's own and starts enabled. One
// uploaded or imported from Git starts disabled, and is enabled only by a
// review: the Owner reads its full contents and confirms, naming their
// digest, so the review covers exactly what was read. Every add, change
// and removal is an event, for the Activity Feed.
//
// Each change to a Skill's files keeps the version before it (Skill
// history PRD, FR-316), and the Owner can go back to one (FR-318). The
// source of each Skill imported from Git is read now and then, by the same
// guarded path as an import (FR-319). What it holds is only kept, to be
// compared: the Skill changes when the Owner updates to exactly what they
// read, and then waits for their review (FR-320, FR-321). Nothing updates
// by itself, and a source that cannot be read changes nothing (FR-322).

export interface SkillLibrary {
  /** By name. */
  list(): Promise<SkillRecord[]>;
  get(id: string): Promise<SkillRecord>;
  /** Adds an uploaded Skill, or one written in the editor. */
  add(request: AddSkillRequest): Promise<SkillRecord>;
  /** Imports a Skill from a Git repository. It starts disabled. */
  importFromGit(
    request: ImportSkillRequest,
    signal?: AbortSignal,
  ): Promise<SkillRecord>;
  /** Replaces a Skill's files, or turns it on or off. */
  update(
    id: string,
    update: {
      readonly files?: SkillUpdate["files"] | readonly SkillFile[];
      readonly enabled?: SkillUpdate["enabled"];
    },
  ): Promise<SkillRecord>;
  /**
   * Records that the Owner reviewed the Skill's full contents, and enables
   * it. Refused if its files no longer have `digest`.
   */
  review(id: string, digest: string): Promise<SkillRecord>;
  remove(id: string): Promise<void>;
  /** Its versions, newest first, the one it holds now included (FR-316). */
  versions(id: string): Promise<SkillVersionRecord[]>;
  /** Makes an earlier version the current one, as a new version (FR-318). */
  restore(id: string, version: number): Promise<SkillRecord>;
  /** What is known of each Git Skill's source, by Skill (FR-319). */
  sourceStatuses(): Promise<Map<string, SkillSourceStatus>>;
  /** The update a Skill's source holds, to read before taking it. */
  availableUpdate(id: string): Promise<SkillSourceUpdate>;
  /**
   * Replaces a Skill's files by its source's (FR-320). It is then off, and
   * waits for review. Refused unless `digest` is still the update's.
   */
  updateFromSource(id: string, digest: string): Promise<SkillRecord>;
  /**
   * Reads the source of every Skill imported from Git, or only of those
   * not checked since `before`. No Skill is changed. Once `signal` aborts,
   * no more are read, and nothing is recorded of one cut short.
   */
  checkSources(options?: {
    readonly before?: Date;
    readonly signal?: AbortSignal;
  }): Promise<SkillSourceChecks>;
}

export interface SkillLibraryOptions {
  readonly store: SkillStore;
  readonly events: Pick<EventBus, "publish">;
  /** Where Skills are imported from; without one, imports are refused. */
  readonly repository?: SkillRepository;
  readonly now?: () => Date;
  readonly newId?: () => string;
}

/** `SKILL.md` first, then by path; each file only its path and content. */
const inOrder = (files: readonly SkillFile[]): SkillFile[] =>
  skillFilesInOrder(files.map(({ path, content }) => ({ path, content })));

/** The SHA-256 of a Skill's files (in order), in hex. */
export const skillDigest = (files: readonly SkillFile[]): string =>
  createHash("sha256")
    .update(
      JSON.stringify(
        inOrder(files).map(({ path, content }) => [path, content]),
      ),
    )
    .digest("hex");

/**
 * What changed from `before` to `after`: its name, its description, each
 * file's contents by path (`files.SKILL.md`; none for a file added or
 * removed), and whether it is enabled.
 */
export function skillChanges(
  before: SkillRecord,
  after: SkillRecord,
): ConfigChange[] {
  const contents = (skill: SkillRecord) =>
    new Map(skill.files.map(({ path, content }) => [path, content]));
  const from = contents(before);
  const to = contents(after);
  const paths = [...new Set([...from.keys(), ...to.keys()])].filter(
    (path) => from.get(path) !== to.get(path),
  );
  return [
    ...(["name", "description"] as const)
      .filter((key) => before[key] !== after[key])
      .map((key) => settingChange(key, before[key], after[key])),
    ...skillFilesInOrder(paths.map((path) => ({ path, content: "" }))).map(
      ({ path }) =>
        settingChange(`files.${path}`, from.get(path), to.get(path)),
    ),
    ...(before.enabled === after.enabled
      ? []
      : [settingChange("enabled", before.enabled, after.enabled)]),
  ];
}

/** At most this many changes to a Skill are recorded in one event. */
const maxChanges = 200;
/** At most this many sources are read at once. */
const checksAtOnce = 4;
/** A failed check's reason is kept to this many characters. */
const maxCheckError = 1000;

/** What an update would replace the Skill with, if its source has changed. */
function updateIn(
  skill: SkillRecord,
  check: SkillSourceCheck | undefined,
): SkillSourceCheck["read"] {
  const read = check?.read ?? null;
  if (
    read === null ||
    skill.origin === null ||
    read.digest === skill.digest ||
    // What was last imported tells the Owner's own edits from the source's
    // changes. Where it is not known, the commit has to do.
    (skill.importedDigest === null
      ? read.commit === skill.origin.commit
      : read.digest === skill.importedDigest)
  ) {
    return null;
  }
  return read;
}

const invalid = (problems: readonly string[]): SkillError =>
  new SkillError(
    skillErrorCodes.invalidSkill,
    "That is not a valid Skill.",
    problems,
  );

export function createSkillLibrary(options: SkillLibraryOptions): SkillLibrary {
  const { store, events } = options;
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? randomUUID;

  const notFound = (id: string) =>
    new SkillError(skillErrorCodes.skillNotFound, `There is no Skill "${id}".`);

  const nameTaken = (name: string) =>
    new SkillError(
      skillErrorCodes.skillNameTaken,
      `The library already has a Skill called "${name}".`,
    );

  const noUpdate = (skill: SkillRecord) =>
    new SkillError(
      skillErrorCodes.noSkillUpdate,
      `The source of "${skill.name}" holds no update.`,
    );

  const get = async (id: string): Promise<SkillRecord> => {
    const skill = await store.get(id);
    if (skill === undefined) {
      throw notFound(id);
    }
    return skill;
  };

  /**
   * A `skill.changed` event for `skill`, now `after`, with each field's
   * change (FR-178): a file's contents by its length alone once over 500
   * characters. Who made it, the bus records.
   */
  const changed = (
    skill: SkillRecord,
    after: SkillRecord,
    change:
      "edited" | "reviewed" | "enabled" | "disabled" | "updated" | "restored",
    restoredFrom?: number,
  ) =>
    events.publish({
      type: "skill.changed",
      version: 1,
      skillId: after.id,
      name: after.name,
      change,
      ...(restoredFrom === undefined ? {} : { restoredFrom }),
      changes: skillChanges(skill, after).slice(0, maxChanges),
    });

  const madeNow = async (
    change: SkillMade["change"],
    at: Date,
  ): Promise<SkillMade> => ({ change, at, by: await currentChangedBy()() });

  /** Checks what a repository gave, as an import does. */
  const checkFetched = (fetched: FetchedSkill): void => {
    const problems = skillProblems(fetched.files, { folder: fetched.folder });
    if (problems.length > 0) {
      throw new SkillError(
        skillErrorCodes.invalidSkill,
        "The repository's Skill cannot be imported.",
        problems,
      );
    }
  };

  const readOf = (fetched: FetchedSkill) => {
    const files = inOrder(fetched.files);
    return { commit: fetched.commit, digest: skillDigest(files), files };
  };

  /** Reads a source, or throws a `SkillError` saying why it could not. */
  const readSource = async (origin: SkillOrigin, signal?: AbortSignal) => {
    // An origin may have arrived in a configuration: held to an import's
    // rules before Git sees it.
    const request = importSkillRequestSchema.safeParse({
      url: origin.url,
      ...(origin.ref === null ? {} : { ref: origin.ref }),
      path: origin.path,
    });
    if (!request.success) {
      throw new SkillError(
        skillErrorCodes.importFailed,
        "The Skill's source is not one that can be read.",
        request.error.issues.map(({ message }) => message),
      );
    }
    if (options.repository === undefined) {
      throw new SkillError(
        skillErrorCodes.importFailed,
        "Reading Skills from Git is not available here.",
      );
    }
    const fetched = await options.repository(request.data, signal);
    checkFetched(fetched);
    return readOf(fetched);
  };

  /** Checks one Skill's source, and records what it held or what went wrong. */
  const checkSource = async (
    skill: SkillRecord,
    origin: SkillOrigin,
    last: SkillSourceCheck | undefined,
    signal: AbortSignal | undefined,
  ): Promise<
    { readonly failed: boolean; readonly available: boolean } | undefined
  > => {
    let check: SkillSourceCheck;
    let known = skill;
    try {
      const read = await readSource(origin, signal);
      check = { checkedAt: now(), error: null, read };
      if (
        skill.importedDigest === null &&
        (read.commit === origin.commit || read.digest === skill.digest)
      ) {
        // Now it is known what was imported, so edits can be told apart.
        const learnt = await store.update(
          skill.id,
          { importedDigest: read.digest, updatedAt: skill.updatedAt },
          skill.digest,
        );
        known = typeof learnt === "object" ? learnt : skill;
      }
    } catch (error) {
      if (signal?.aborted === true) {
        return undefined;
      }
      check = {
        checkedAt: now(),
        error: (error instanceof SkillError
          ? [error.message, ...(error.problems ?? [])].join(" ")
          : "The source could not be read."
        ).slice(0, maxCheckError),
        read: last?.read ?? null,
      };
    }
    await store.recordSourceCheck(skill.id, check);
    return {
      failed: check.error !== null,
      available: updateIn(known, check) !== null,
    };
  };

  /** The check under way of every source, which a second request joins. */
  let checking: Promise<SkillSourceChecks> | undefined;

  const checkSources = async (
    before?: Date,
    signal?: AbortSignal,
  ): Promise<SkillSourceChecks> => {
    const checks = await store.sourceChecks();
    const due = (await store.list()).flatMap((skill) => {
      const last = checks.get(skill.id);
      return skill.origin !== null &&
        (before === undefined || last === undefined || last.checkedAt < before)
        ? [{ skill, origin: skill.origin, last }]
        : [];
    });
    const results: { failed: boolean; available: boolean }[] = [];
    const waiting = [...due];
    await Promise.all(
      Array.from({ length: checksAtOnce }, async () => {
        for (
          let next = waiting.shift();
          next !== undefined && signal?.aborted !== true;
          next = waiting.shift()
        ) {
          const { skill, origin, last } = next;
          const result = await checkSource(skill, origin, last, signal);
          if (result !== undefined) {
            results.push(result);
          }
        }
      }),
    );
    return {
      checked: results.length,
      available: results.filter(({ available }) => available).length,
      failed: results.filter(({ failed }) => failed).length,
    };
  };

  /** Stores a new Skill from files already checked by `skillProblems`. */
  const addChecked = async (
    files: readonly SkillFile[],
    source: SkillSource,
    origin: SkillRecord["origin"],
  ): Promise<SkillRecord> => {
    const made = await madeNow("added", now());
    const { name, description } = describeSkill(files);
    const { at } = made;
    const imported = importedSkillSources.includes(source);
    const ordered = inOrder(files);
    const skill: SkillRecord = {
      id: newId(),
      name,
      description,
      source,
      origin,
      files: ordered,
      digest: skillDigest(ordered),
      // The Owner wrote it here, so has read it; anything else waits.
      enabled: !imported,
      reviewedAt: imported ? null : at,
      createdAt: at,
      updatedAt: at,
      version: 1,
      made,
      importedDigest: origin === null ? null : skillDigest(ordered),
    };
    if ((await store.add({ ...skill, addedBy: made.by })) === "name_taken") {
      throw nameTaken(name);
    }
    await events.publish({
      type: "skill.added",
      version: 1,
      skillId: skill.id,
      name,
      source,
      enabled: skill.enabled,
    });
    return skill;
  };

  /** Applies `changes`, or explains why they could not be. */
  const apply = async (
    id: string,
    changes: SkillChanges,
    ifDigest?: string,
  ): Promise<SkillRecord> => {
    const updated = await store.update(id, changes, ifDigest);
    if (updated === undefined) {
      throw notFound(id);
    }
    if (updated === "name_taken") {
      throw nameTaken(changes.name ?? "");
    }
    if (updated === "changed") {
      throw new SkillError(
        skillErrorCodes.skillChanged,
        "The Skill changed after the contents you reviewed. Review it again.",
      );
    }
    return updated;
  };

  return {
    list: () => store.list(),

    get,

    async add(request) {
      const parsed = addSkillRequestSchema.safeParse(request);
      if (!parsed.success) {
        throw invalid(parsed.error.issues.map(({ message }) => message));
      }
      return addChecked(parsed.data.files, parsed.data.source, null);
    },

    async importFromGit(request, signal) {
      if (options.repository === undefined) {
        throw new SkillError(
          skillErrorCodes.importFailed,
          "Importing Skills from Git is not available here.",
        );
      }
      const fetched = await options.repository(request, signal);
      checkFetched(fetched);
      const skill = await addChecked(fetched.files, "git", {
        url: request.url,
        ref: request.ref ?? null,
        commit: fetched.commit,
        path: fetched.path,
      });
      // Its source has just been read, so its next check is a day away.
      await store.recordSourceCheck(skill.id, {
        checkedAt: skill.createdAt,
        error: null,
        read: readOf(fetched),
      });
      return skill;
    },

    async update(id, update) {
      let skill = await get(id);
      if (update.files !== undefined) {
        const parsed = skillFilesSchema.safeParse(update.files);
        if (!parsed.success) {
          throw invalid(parsed.error.issues.map(({ message }) => message));
        }
        const files = inOrder(parsed.data);
        const digest = skillDigest(files);
        if (digest !== skill.digest) {
          const { name, description } = describeSkill(files);
          // The Owner's own edit: a reviewed Skill stays reviewed, and an
          // imported one not yet reviewed still waits for its review.
          const made = await madeNow("edited", now());
          const edited = await apply(id, {
            name,
            description,
            files,
            digest,
            updatedAt: made.at,
            made,
          });
          await changed(skill, edited, "edited");
          skill = edited;
        }
      }
      if (update.enabled !== undefined && update.enabled !== skill.enabled) {
        if (update.enabled && skill.reviewedAt === null) {
          throw new SkillError(
            skillErrorCodes.skillNotReviewed,
            `Review "${skill.name}" before enabling it: it was ${skill.source === "git" ? "imported from Git" : "uploaded"}, so its full contents are read first.`,
          );
        }
        const turned = await apply(id, {
          enabled: update.enabled,
          updatedAt: now(),
        });
        await changed(skill, turned, update.enabled ? "enabled" : "disabled");
        skill = turned;
      }
      return skill;
    },

    async review(id, digest) {
      const before = await get(id);
      const at = now();
      const skill = await apply(
        id,
        { enabled: true, reviewedAt: at, updatedAt: at },
        digest,
      );
      await changed(before, skill, "reviewed");
      return skill;
    },

    async versions(id) {
      const skill = await get(id);
      return [versionOf(skill), ...(await store.versions(id))];
    },

    async restore(id, version) {
      const skill = await get(id);
      const kept = (await store.versions(id)).find(
        (each) => each.version === version,
      );
      if (kept === undefined) {
        throw new SkillError(
          skillErrorCodes.skillVersionNotFound,
          version === skill.version
            ? `Version ${String(version)} of "${skill.name}" is the one it has now.`
            : `"${skill.name}" has no version ${String(version)}: only its latest are kept.`,
        );
      }
      const made = await madeNow("restored", now());
      const restored = await apply(id, {
        name: kept.name,
        description: kept.description,
        source: kept.source,
        origin: kept.origin,
        files: kept.files,
        digest: kept.digest,
        importedDigest: kept.importedDigest,
        reviewedAt: kept.reviewedAt,
        // One the Owner never reviewed waits for that (FR-76).
        ...(kept.reviewedAt === null ? { enabled: false } : {}),
        updatedAt: made.at,
        made,
      });
      await changed(skill, restored, "restored", version);
      return restored;
    },

    async sourceStatuses() {
      const checks = await store.sourceChecks();
      return new Map(
        (await store.list())
          .filter(({ origin }) => origin !== null)
          .map((skill) => {
            const check = checks.get(skill.id);
            return [
              skill.id,
              {
                checkedAt: check?.checkedAt.toISOString() ?? null,
                error: check?.error ?? null,
                updateAvailable: updateIn(skill, check) !== null,
              },
            ];
          }),
      );
    },

    async availableUpdate(id) {
      const skill = await get(id);
      const update = updateIn(skill, (await store.sourceChecks()).get(id));
      if (update === null) {
        throw noUpdate(skill);
      }
      return {
        commit: update.commit,
        digest: update.digest,
        files: [...update.files],
        edited:
          skill.importedDigest === null
            ? null
            : skill.digest !== skill.importedDigest,
      };
    },

    async updateFromSource(id, digest) {
      const skill = await get(id);
      const update = updateIn(skill, (await store.sourceChecks()).get(id));
      if (update === null || skill.origin === null) {
        throw noUpdate(skill);
      }
      if (update.digest !== digest) {
        throw new SkillError(
          skillErrorCodes.skillUpdateChanged,
          `The source of "${skill.name}" changed again after what you read. Read the difference again.`,
        );
      }
      const { name, description } = describeSkill(update.files);
      const made = await madeNow("updated", now());
      const updated = await apply(id, {
        name,
        description,
        origin: { ...skill.origin, commit: update.commit },
        files: update.files,
        digest: update.digest,
        importedDigest: update.digest,
        // Someone else's words again, so off until the Owner reviews them.
        enabled: false,
        reviewedAt: null,
        updatedAt: made.at,
        made,
      });
      await changed(skill, updated, "updated");
      return updated;
    },

    checkSources({ before, signal } = {}) {
      if (before !== undefined) {
        return checkSources(before, signal);
      }
      checking ??= checkSources().finally(() => {
        checking = undefined;
      });
      return checking;
    },

    async remove(id) {
      const skill = await store.remove(id);
      if (skill === undefined) {
        throw notFound(id);
      }
      await events.publish({
        type: "skill.removed",
        version: 1,
        skillId: skill.id,
        name: skill.name,
      });
    },
  };
}
