import { postgresTest } from "@ai-office/db/testing";
import {
  changedBy,
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventBus,
} from "@ai-office/events";
import {
  maxSkillVersions,
  skillErrorCodes,
  type SkillFile,
} from "@ai-office/shared";
import { describe, expect, it, vi } from "vitest";

import { SkillError } from "./errors.ts";
import type { FetchedSkill } from "./git.ts";
import { createSkillLibrary, type SkillLibrary } from "./skills.ts";
import { createSkillSourceChecker } from "./source-checks.ts";
import {
  databaseSkillStore,
  memorySkillStore,
  type SkillStore,
} from "./store.ts";

// A Skill's history and updates (Skill history PRD, FR-316 to FR-322):
// each change to its files keeps the version before it, the Owner can go
// back to one, and what its Git source now holds is only offered. Every
// case runs in memory and in Postgres 18.

const skillMd = (body: string, name = "release-notes") =>
  `---\nname: ${name}\ndescription: Writes release notes.\n---\n\n${body}\n`;
const files = (body: string, ...more: SkillFile[]): SkillFile[] => [
  { path: "SKILL.md", content: skillMd(body) },
  ...more,
];
const commit = (digit: string) => digit.repeat(40);
const url = "https://github.com/example-org/skills";
const path = "skills/release-notes";
const owner = { kind: "password", name: "Owner" } as const;

interface Setup {
  readonly library: SkillLibrary;
  readonly store: SkillStore;
  readonly bus: EventBus;
  /** What the source holds; a string is why it cannot be read. */
  source: Pick<FetchedSkill, "files" | "commit"> | string;
  reads: number;
}

function setUp(store: SkillStore, bus: EventBus): Setup {
  let tick = 0;
  const setup: Setup = {
    store,
    bus,
    source: { files: files("One."), commit: commit("a") },
    reads: 0,
    library: createSkillLibrary({
      store,
      events: bus,
      now: () => new Date(Date.UTC(2026, 11, 26, 12, 0, tick++)),
      repository: (request) => {
        setup.reads += 1;
        expect(request).toEqual({ url, path });
        return typeof setup.source === "string"
          ? Promise.reject(
              new SkillError(skillErrorCodes.importFailed, setup.source),
            )
          : Promise.resolve({ ...setup.source, folder: "release-notes", path });
      },
    }),
  };
  return setup;
}

const refusal = async (promise: Promise<unknown>): Promise<string> => {
  const error: unknown = await promise.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(SkillError);
  return (error as SkillError).code;
};

const numbers = async (library: SkillLibrary, id: string) =>
  (await library.versions(id)).map(({ version }) => version);

const imported = async ({ library }: Setup) => {
  const skill = await library.importFromGit({ url, path });
  return library.review(skill.id, skill.digest);
};

const changes = async (bus: EventBus) =>
  (await bus.eventsAfter(0)).flatMap(({ event }) =>
    event.type === "skill.changed" ? [event] : [],
  );

const cases: [name: string, run: (setup: Setup) => Promise<void>][] = [
  [
    "an edit keeps the version before it, files included, with when and by whom",
    async ({ library }) => {
      const guide = { path: "guide.md", content: "Guide\n" };
      const added = await changedBy(owner, () =>
        library.add({ source: "editor", files: files("One.", guide) }),
      );
      await changedBy({ kind: "api_key", name: "ci" }, () =>
        library.update(added.id, { files: files("Two.") }),
      );
      const versions = await library.versions(added.id);
      expect(versions).toMatchObject([
        {
          version: 2,
          files: files("Two."),
          made: { change: "edited", by: { kind: "api_key", name: "ci" } },
        },
        {
          version: 1,
          files: files("One.", guide),
          made: { change: "added", at: added.createdAt, by: owner },
        },
      ]);
      // Turning it off, or saving the same files, makes no version.
      await library.update(added.id, { enabled: false });
      await library.update(added.id, { files: files("Two.") });
      expect(await numbers(library, added.id)).toEqual([2, 1]);
    },
  ],
  [
    "the 20 newest past versions are kept, and go with the Skill",
    async ({ library, store }) => {
      const { id } = await library.add({
        source: "editor",
        files: files("Edit 1."),
      });
      for (let edit = 2; edit <= maxSkillVersions + 3; edit += 1) {
        await library.update(id, { files: files(`Edit ${String(edit)}.`) });
      }
      // The current one, 23, and 22 down to 3.
      const kept = await numbers(library, id);
      expect(kept).toHaveLength(maxSkillVersions + 1);
      expect([kept[0], kept.at(-1)]).toEqual([23, 3]);
      expect(await refusal(library.restore(id, 2))).toBe(
        skillErrorCodes.skillVersionNotFound,
      );
      await library.remove(id);
      expect(await store.versions(id)).toEqual([]);
    },
  ],
  [
    "going back makes the earlier version a new one, files included; a reviewed one stays reviewed",
    async ({ library, bus }) => {
      const guide = { path: "guide.md", content: "Guide\n" };
      const added = await library.add({
        source: "editor",
        files: files("One.", guide),
      });
      await library.update(added.id, { files: files("Two.") });
      const restored = await library.restore(added.id, 1);
      expect(restored).toMatchObject({
        version: 3,
        files: files("One.", guide),
        digest: added.digest,
        enabled: true,
        reviewedAt: added.reviewedAt,
        made: { change: "restored" },
      });
      expect(await numbers(library, added.id)).toEqual([3, 2, 1]);
      expect((await changes(bus)).at(-1)).toMatchObject({
        change: "restored",
        restoredFrom: 1,
      });
      // The one it holds now is not one to go back to.
      expect(await refusal(library.restore(added.id, 3))).toBe(
        skillErrorCodes.skillVersionNotFound,
      );
    },
  ],
  [
    "going back to a version never reviewed turns the Skill off until it is",
    async (setup) => {
      const { library } = setup;
      const skill = await library.importFromGit({ url, path });
      await library.update(skill.id, { files: files("Mine.") });
      const mine = await library.get(skill.id);
      await library.review(skill.id, mine.digest);
      const restored = await library.restore(skill.id, 1);
      expect(restored).toMatchObject({ enabled: false, reviewedAt: null });
      expect(await refusal(library.update(skill.id, { enabled: true }))).toBe(
        skillErrorCodes.skillNotReviewed,
      );
    },
  ],
  [
    "a changed source is offered, changing nothing until the Owner updates; then it waits for review",
    async (setup) => {
      const { library, bus } = setup;
      const skill = await imported(setup);
      expect(await library.checkSources()).toEqual({
        checked: 1,
        available: 0,
        failed: 0,
      });
      expect(await refusal(library.availableUpdate(skill.id))).toBe(
        skillErrorCodes.noSkillUpdate,
      );

      setup.source = { files: files("Two."), commit: commit("b") };
      expect(await library.checkSources()).toMatchObject({ available: 1 });
      expect(await library.get(skill.id)).toEqual(skill);
      expect((await library.sourceStatuses()).get(skill.id)).toMatchObject({
        error: null,
        updateAvailable: true,
      });
      const update = await library.availableUpdate(skill.id);
      expect(update).toMatchObject({
        commit: commit("b"),
        files: files("Two."),
        edited: false,
      });

      const updated = await library.updateFromSource(skill.id, update.digest);
      expect(updated).toMatchObject({
        version: 2,
        files: files("Two."),
        origin: { url, commit: commit("b"), path },
        enabled: false,
        reviewedAt: null,
        made: { change: "updated" },
      });
      expect((await changes(bus)).at(-1)).toMatchObject({ change: "updated" });
      expect((await library.sourceStatuses()).get(skill.id)).toMatchObject({
        updateAvailable: false,
      });
      // The version before it, which the Owner reviewed, can be gone back
      // to; the source then has an update again.
      expect(await library.restore(skill.id, 1)).toMatchObject({
        reviewedAt: skill.reviewedAt,
        origin: { commit: commit("a") },
      });
      expect((await library.sourceStatuses()).get(skill.id)).toMatchObject({
        updateAvailable: true,
      });
    },
  ],
  [
    "an update the Owner did not read is refused",
    async (setup) => {
      const { library } = setup;
      const skill = await imported(setup);
      setup.source = { files: files("Two."), commit: commit("b") };
      await library.checkSources();
      const read = await library.availableUpdate(skill.id);
      setup.source = { files: files("Three."), commit: commit("c") };
      await library.checkSources();
      expect(
        await refusal(library.updateFromSource(skill.id, read.digest)),
      ).toBe(skillErrorCodes.skillUpdateChanged);
      expect(await library.get(skill.id)).toEqual(skill);
    },
  ],
  [
    "a Skill the Owner edited has no update of its own making; a real one says it was edited, and their copy stays",
    async (setup) => {
      const { library } = setup;
      const skill = await imported(setup);
      await library.update(skill.id, { files: files("Mine.") });
      expect(await library.checkSources()).toMatchObject({ available: 0 });
      setup.source = { files: files("Two."), commit: commit("b") };
      await library.checkSources();
      const update = await library.availableUpdate(skill.id);
      expect(update.edited).toBe(true);
      await library.updateFromSource(skill.id, update.digest);
      expect((await library.versions(skill.id))[1]).toMatchObject({
        version: 2,
        files: files("Mine."),
      });
    },
  ],
  [
    "a Skill whose import is not known is told from its commit, and learnt",
    async (setup) => {
      const { library, store } = setup;
      const skill = await imported(setup);
      await library.update(skill.id, { files: files("Mine.") });
      await store.update(skill.id, {
        importedDigest: null,
        updatedAt: skill.updatedAt,
      });
      setup.source = { files: files("Two."), commit: commit("b") };
      await library.checkSources();
      expect((await library.availableUpdate(skill.id)).edited).toBeNull();
      setup.source = { files: files("One."), commit: commit("a") };
      expect(await library.checkSources()).toMatchObject({ available: 0 });
      expect((await library.get(skill.id)).importedDigest).toBe(skill.digest);
    },
  ],
  [
    "a source that cannot be read, or no longer holds a valid Skill, changes nothing and says why",
    async (setup) => {
      const { library } = setup;
      const skill = await imported(setup);
      setup.source = "The repository could not be cloned.";
      expect(await library.checkSources()).toEqual({
        checked: 1,
        available: 0,
        failed: 1,
      });
      expect((await library.sourceStatuses()).get(skill.id)).toMatchObject({
        error: "The repository could not be cloned.",
        updateAvailable: false,
      });
      setup.source = {
        files: [{ path: "SKILL.md", content: "No frontmatter" }],
        commit: commit("b"),
      };
      await library.checkSources();
      expect((await library.sourceStatuses()).get(skill.id)?.error).toContain(
        "frontmatter",
      );
      expect(await library.get(skill.id)).toEqual(skill);
      // Readable again, the failure is forgotten.
      setup.source = { files: files("One."), commit: commit("a") };
      await library.checkSources();
      expect((await library.sourceStatuses()).get(skill.id)?.error).toBeNull();
    },
  ],
  [
    "only Skills from Git are checked, and by the day only those not checked since",
    async (setup) => {
      const { library } = setup;
      await library.add({
        source: "editor",
        files: [{ path: "SKILL.md", content: skillMd("Own.", "own") }],
      });
      await imported(setup);
      const { reads } = setup;
      // Read as it was imported, so not due.
      expect(
        await library.checkSources({
          before: new Date(Date.UTC(2026, 11, 26, 11)),
        }),
      ).toMatchObject({ checked: 0 });
      expect(setup.reads).toBe(reads);
      expect(
        await library.checkSources({
          before: new Date(Date.UTC(2026, 11, 27, 13)),
        }),
      ).toMatchObject({ checked: 1 });
      expect((await library.sourceStatuses()).size).toBe(1);
    },
  ],
  [
    "a check of a Skill removed meanwhile is dropped",
    async ({ store }) => {
      await store.recordSourceCheck("gone", {
        checkedAt: new Date(),
        error: null,
        read: null,
      });
      expect((await store.sourceChecks()).size).toBe(0);
    },
  ],
];

describe("a Skill's history and updates, in memory", () => {
  for (const [name, run] of cases) {
    it(name, () =>
      run(
        setUp(
          memorySkillStore(),
          createEventBus({ store: memoryEventStore() }),
        ),
      ),
    );
  }
});

describe("a Skill's history and updates, in Postgres 18", () => {
  for (const [name, run] of cases) {
    postgresTest(name, ({ database }) =>
      run(
        setUp(
          databaseSkillStore(database.db),
          createEventBus({ store: databaseEventStore(database.db) }),
        ),
      ),
    );
  }
});

describe("the daily check of Skills' sources", () => {
  it("checks at the start those not checked for a day, and says what it found", async () => {
    const asked: (Date | undefined)[] = [];
    const told = vi.fn();
    const checker = createSkillSourceChecker({
      library: {
        checkSources: ({ before } = {}) => {
          asked.push(before);
          return Promise.resolve({ checked: 2, available: 1, failed: 0 });
        },
      },
      onChecked: told,
      onError: vi.fn(),
      now: () => new Date("2026-12-26T12:00:00Z"),
    });
    checker.start();
    await vi.waitFor(() => {
      expect(told).toHaveBeenCalledOnce();
    });
    await checker.stop();
    expect(asked).toEqual([new Date("2026-12-25T12:00:00Z")]);
  });

  it("cuts short a source being read when it stops, recording nothing", async () => {
    const store = memorySkillStore();
    let first = true;
    const library = createSkillLibrary({
      store,
      events: createEventBus({ store: memoryEventStore() }),
      now: () => new Date("2026-12-20T12:00:00Z"),
      repository: (_, signal) => {
        if (first) {
          first = false;
          return Promise.resolve({
            files: files("One."),
            commit: commit("a"),
            folder: "release-notes",
            path,
          });
        }
        return new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            reject(new Error("Stopped."));
          });
        });
      },
    });
    const { id } = await library.importFromGit({ url, path });
    const before = await store.sourceChecks();
    const onError = vi.fn();
    const checker = createSkillSourceChecker({ library, onError });
    checker.start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await checker.stop();
    expect(onError).not.toHaveBeenCalled();
    expect(await store.sourceChecks()).toEqual(before);
    expect(before.get(id)?.error).toBeNull();
  });
});
