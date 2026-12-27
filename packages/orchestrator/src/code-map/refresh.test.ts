import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createEventBus, memoryEventStore } from "@ai-office/events";
import type { GitHubApp } from "@ai-office/github";
import { afterEach, expect, it, vi } from "vitest";

import type { FloorRecord } from "../floors/store.ts";
import {
  repository,
  searchedRepository,
  type SearchedRepository,
} from "../review/dependent-code.testing.ts";
import { gitIn } from "../sandbox/git-backed-github.ts";
import { createCodeMap } from "./code-map.ts";
import { createCodeMapRefresh } from "./refresh.ts";
import { memoryCodeMapStore } from "./store.ts";

// Keeping each Floor's Code Map up to date (Code Map PRD, FR-530).

let setup: SearchedRepository | undefined;
afterEach(async () => {
  await setup?.close();
  setup = undefined;
});

async function refreshing(files: Readonly<Record<string, string>>) {
  const given = await searchedRepository(files);
  setup = given;
  const store = memoryCodeMapStore();
  const codeMap = createCodeMap({ store });
  const events = createEventBus({ store: memoryEventStore() });
  const errors: unknown[] = [];
  const revoked: string[] = [];
  const github: Pick<GitHubApp, "repository"> = {
    repository: (name) => {
      const client = given.fake.repository(name);
      return {
        ...client,
        getBranch: async (branch) => ({
          name: branch,
          sha: await gitIn(given.seed, "rev-parse", "HEAD"),
        }),
        async revokeToken(token) {
          await client.revokeToken(token);
          revoked.push(token);
        },
      };
    },
  };
  const floor = {
    id: "web-shop",
    repository,
    defaultBranch: "main",
    archivedAt: null,
  } as FloorRecord;
  const workDir = join(given.root, "refresh");
  const refresh = createCodeMapRefresh({
    codeMap,
    floors: {
      list: () =>
        Promise.resolve([
          { ...floor, id: "old", archivedAt: new Date() },
          floor,
        ]),
    },
    github,
    events,
    workDir,
    cloneUrl: () => given.seed,
    onError: (error) => errors.push(error),
  });
  return { ...given, codeMap, refresh, events, errors, revoked, workDir };
}

it("maps the default branch as it starts and after a merge, leaving no clone or token behind", async () => {
  const { codeMap, refresh, events, errors, revoked, workDir, seed, ...given } =
    await refreshing({ "src/a.ts": "export const a = 1;\n" });
  const first = await gitIn(seed, "rev-parse", "HEAD");
  refresh.start();
  await vi.waitFor(async () => {
    expect(await codeMap.latest("web-shop")).toBe(first);
  }, 30_000);
  expect(await codeMap.latest("old")).toBeUndefined();

  await writeFile(join(seed, "src/a.ts"), "export const a = 2;\n");
  const second = await given.commit();
  await events.publish({
    type: "pull_request.merged",
    version: 1,
    floorId: "web-shop",
    issue: 1,
    pullRequest: 2,
    url: "https://github.com/adrianeyre/web-shop/pull/2",
    sha: second,
    by: "owner",
  });
  await vi.waitFor(async () => {
    expect(await codeMap.latest("web-shop")).toBe(second);
  }, 30_000);
  await refresh.stop();
  expect(errors).toEqual([]);
  expect(revoked).toHaveLength(2);
  expect(await readdir(workDir)).toEqual([]);
}, 90_000);

it("does not try a commit again that could not be mapped, and tries the next", async () => {
  const { codeMap, refresh, errors, seed, ...given } = await refreshing({
    "src/deep.ts": `x = ${"(\n".repeat(200_000)}\n`,
  });
  await refresh.round();
  await refresh.round();
  expect(errors).toHaveLength(1);
  expect(String(errors[0])).toContain("src/deep.ts could not be parsed");
  await writeFile(join(seed, "src/deep.ts"), "export const a = 1;\n");
  const next = await given.commit();
  await refresh.round();
  expect(await codeMap.latest("web-shop")).toBe(next);
}, 60_000);
