import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createFakeGitHub, type FakeGitHub } from "@ai-office/github/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { gitIn } from "../sandbox/git-backed-github.ts";
import {
  createPlaceSearch,
  PlaceSearchError,
  repeatsOf,
  type PlaceSearch,
} from "./search.ts";

// A Campaign's search with Git itself (Migration Campaigns PRD, FR-562,
// FR-563): which files it finds; and, as a pen test, a pattern written to
// run for ever, to take all the memory or to be read as an option, a glob
// written as an option or as Git's magic, and a repository that names
// programs to run.

const repository = "adrianeyre/web-shop";
let root: string;
let search: PlaceSearch;
let remote: string;
let workDir: string;
let github: FakeGitHub;

const find = (
  pattern: string,
  globs: readonly string[] = [],
  using: PlaceSearch = search,
) =>
  using.find({
    repository,
    branch: "main",
    pattern,
    globs,
    signal: new AbortController().signal,
  });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "campaign-search-"));
  remote = join(root, "remote.git");
  workDir = join(root, "work");
  const seed = join(root, "seed");
  await gitIn(root, "init", "--quiet", "--bare", "-b", "main", remote);
  await gitIn(root, "init", "--quiet", "-b", "main", seed);
  const files = {
    "src/a.ts": "oldName(1);\n",
    "src/a.test.ts": "oldName(2);\n",
    "src/deep/b.ts": "x = oldName (3);\noldName(4);\n",
    "src/other.ts": "newName(1);\n",
    "docs/guide.md": "Call oldName(1).\n",
    "odd name's\n.ts": "oldName(1);\n",
    "--open-files-in-pager=touch x": "oldName(1);\n",
    "long.txt": `${"a".repeat(60_000)}!\n`,
    ".gitattributes": "* diff=evil filter=evil\n",
  };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(seed, path)), { recursive: true });
    await writeFile(join(seed, path), text);
  }
  await symlink("/etc/passwd", join(seed, "link.ts"));
  await gitIn(seed, "add", "-A");
  await gitIn(seed, "commit", "--quiet", "-m", "chore: start");
  await gitIn(seed, "push", "--quiet", remote, "main");
  github = createFakeGitHub();
  github.installRepository(repository);
  github.pushCommit(repository, "main", {
    sha: await gitIn(seed, "rev-parse", "HEAD"),
  });
  search = createPlaceSearch({ github, workDir, cloneUrl: () => remote });
});
afterEach(async () => {
  // Whatever it came to, its clone is gone.
  expect(await readdir(workDir).catch(() => [])).toEqual([]);
  await rm(root, { recursive: true, force: true });
});

describe("a Campaign's search", () => {
  it("finds each file with a match once, by its name whatever it is", async () => {
    expect(await find("oldName ?\\(")).toEqual([
      "--open-files-in-pager=touch x",
      "docs/guide.md",
      "odd name's\n.ts",
      "src/a.test.ts",
      "src/a.ts",
      "src/deep/b.ts",
    ]);
    expect(await find("nowhere at all")).toEqual([]);
  });

  it("searches the files its globs say, less those left out", async () => {
    expect(await find("oldName", ["src/**/*.ts", "!**/*.test.ts"])).toEqual([
      "src/a.ts",
      "src/deep/b.ts",
    ]);
    expect(await find("oldName", ["!src/**", "!-*", "!odd*"])).toEqual([
      "docs/guide.md",
    ]);
  });

  it("says what is wrong with a pattern Git cannot read", async () => {
    await expect(find("oldName(")).rejects.toThrow(/Unmatched \(/);
    await expect(find("oldName(")).rejects.toBeInstanceOf(PlaceSearchError);
  });
});

describe("pen test", () => {
  it("reads neither the pattern nor a glob as an option, or as Git's magic", async () => {
    const marker = join(root, "touched");
    for (const pattern of [
      `--open-files-in-pager=touch ${marker}`,
      `-Otouch ${marker}`,
      "--no-index",
      "-f/etc/passwd",
      "--help",
    ]) {
      expect(await find(pattern)).toEqual([]);
    }
    for (const glob of [
      `--open-files-in-pager=touch ${marker}`,
      ":(top)src",
      ":!src",
      "../../../etc/*",
    ]) {
      expect(
        (await find("oldName", [glob]).catch(() => [])).filter(
          (path) => path !== "--open-files-in-pager=touch x",
        ),
      ).toEqual([]);
    }
    expect(await readdir(root)).not.toContain("touched");
  });

  it("follows no link out of the repository", async () => {
    expect(await find("root:")).toEqual([]);
  });

  it("stops one written to run for ever", async () => {
    const brief = createPlaceSearch({
      github,
      workDir,
      cloneUrl: () => remote,
      searchTimeoutMs: 1000,
    });
    const started = Date.now();
    // Backtracks over every way to split 60,000 letters in five.
    await expect(
      find("^(a*)(a*)(a*)(a*)\\1\\2\\3\\4b$", [], brief),
    ).rejects.toThrow("The search took longer than 1 seconds.");
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it("refuses one whose repeats would take all the memory", async () => {
    expect(repeatsOf("a{2,5}b{3}")).toBe(15);
    expect(repeatsOf("a{,40}")).toBe(40);
    for (const pattern of [
      "((a{1,1000}){1,1000}){1,1000}",
      "a{32767}",
      "(a{50}){50,}",
    ]) {
      await expect(find(pattern)).rejects.toThrow("Use + or * instead.");
    }
  });
});
