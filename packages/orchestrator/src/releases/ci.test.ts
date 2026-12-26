import { createFakeGitHub } from "@ai-office/github/testing";
import { describe, expect, it } from "vitest";

import { readCiReleases } from "./ci.ts";
import { shellCommands } from "./shell.ts";

// Whether a repository releases itself from CI (Releases PRD, FR-349):
// each kind that stops a proposal, what does not, and the workflows a tag
// starts.

const repository = "adrianeyre/web-shop";

const read = (files: Record<string, string>, tag = "v1.5.0") => {
  const github = createFakeGitHub();
  github.installRepository(repository);
  const sha = github.pushCommit(repository, "main", { files });
  return readCiReleases(github.repository(repository), sha, tag);
};

const workflow = (on: string, steps: string, job = "") =>
  `name: Release
on:
${on.replaceAll(/^/gm, "  ")}
jobs:
  release:
    runs-on: ubuntu-latest
${job === "" ? "" : `    ${job}\n`}    steps:
      - uses: actions/checkout@v5
${steps.replaceAll(/^/gm, "      ")}
`;
const file = ".github/workflows/release.yml";
const onMain = "push:\n  branches: [main]";
const onTag = 'push:\n  tags: ["v*"]';

describe("a repository that releases itself", () => {
  it.each([
    [".releaserc", "{}", "semantic-release"],
    [".releaserc.json", "{}", "semantic-release"],
    [".releaserc.yaml", "branches: [main]", "semantic-release"],
    ["release.config.mjs", "export default {}", "semantic-release"],
    ["release-please-config.json", "{}", "release-please"],
    [".release-please-manifest.json", "{}", "release-please"],
    [".github/release-please.yml", "releaseType: node", "release-please"],
  ])("has a configuration: %s", async (path, content, tool) => {
    expect(await read({ [path]: content })).toEqual({
      releasedBy: { file: path, why: `configures ${tool}` },
      onTag: [],
    });
  });

  it("configures semantic-release in package.json", async () => {
    const { releasedBy } = await read({
      "package.json": JSON.stringify({ release: { branches: ["main"] } }),
    });
    expect(releasedBy?.file).toBe("package.json");
  });

  it.each([
    ["npx semantic-release", "- run: npx semantic-release"],
    [
      "a version",
      "- run: npx --yes -p semantic-release@24 semantic-release@24",
    ],
    ["pnpm exec", "- run: pnpm exec semantic-release"],
    [
      "among others",
      "- run: |\n    npm ci\n    CI=1 npx semantic-release || exit 1",
    ],
    ["an action", "- uses: cycjimmy/semantic-release-action@v4"],
    ["release-please's action", "- uses: googleapis/release-please-action@v4"],
    ["release-please's CLI", "- run: npx release-please github-release"],
    ["gh release create", "- run: gh release create v1 --generate-notes"],
    ["gh in a substitution", '- run: url="$(gh release create v1)"'],
    [
      "GitHub's API",
      "- run: gh api -X POST repos/acme/x/releases -f tag_name=v1",
    ],
    ["softprops' action", "- uses: softprops/action-gh-release@v2"],
    ["GoReleaser's action", "- uses: goreleaser/goreleaser-action@v6"],
    [
      "github-script",
      "- uses: actions/github-script@v8\n  with:\n    script: |\n      await github.rest.repos.createRelease({ tag_name: 'v1' })",
    ],
    [
      "Changesets",
      "- uses: changesets/action@v1\n  with:\n    publish: pnpm release",
    ],
  ])("runs it from a workflow on a branch: %s", async (_name, steps) => {
    expect(
      (await read({ [file]: workflow(onMain, steps) })).releasedBy,
    ).toEqual({ file, why: expect.any(String) as string });
  });

  it("runs it on a schedule, by hand alone, or on every push", async () => {
    for (const on of [
      'schedule:\n  - cron: "0 9 * * 1"',
      "workflow_dispatch:",
      "push:",
      'push:\n  branches: [main]\n  tags: ["v*"]',
    ]) {
      const { releasedBy } = await read({
        [file]: workflow(on, "- run: gh release create v1"),
      });
      expect(releasedBy?.file, on).toBe(file);
    }
  });

  it("runs it through a package.json script, a shell script, a composite action or a workflow it calls", async () => {
    const all: Record<string, string>[] = [
      {
        [file]: workflow(onMain, "- run: pnpm run ship"),
        "package.json": JSON.stringify({
          scripts: {
            ship: "npm run publish-it",
            "publish-it": "semantic-release",
          },
        }),
      },
      {
        [file]: workflow(onMain, "- run: ./scripts/release.sh"),
        "scripts/release.sh": "#!/bin/sh\ngh release create v1\n",
      },
      {
        [file]: workflow(onMain, "- uses: ./.github/actions/ship"),
        ".github/actions/ship/action.yml":
          "runs:\n  using: composite\n  steps:\n    - run: gh release create v1\n      shell: bash\n",
      },
      {
        [file]:
          "on:\n  push:\n    branches: [main]\njobs:\n  ship:\n    uses: ./.github/workflows/ship.yml\n",
        ".github/workflows/ship.yml": workflow(
          "workflow_call:",
          "- run: gh release create v1",
        ),
      },
    ];
    for (const files of all) {
      const { releasedBy } = await read(files);
      expect(releasedBy?.file, JSON.stringify(files)).toBe(file);
    }
  });
});

describe("a repository that does not", () => {
  it.each([
    ["a comment", "# npx semantic-release\n- run: npm test"],
    [
      "a shell comment",
      "- run: |\n    # gh release create v1\n    npm test # semantic-release",
    ],
    ["a step's name", "- name: Runs before semantic-release\n  run: npm test"],
    [
      "what it prints",
      '- run: echo "then gh release create; semantic-release"',
    ],
    [
      "a here-document",
      "- run: |\n    cat <<'EOF' > notes.md\n    gh release create v1\n    EOF\n    npm test",
    ],
    ["installing it", "- run: npm install -g semantic-release"],
    ["a dry run", "- run: npx semantic-release --dry-run"],
    [
      "reading releases",
      "- run: gh release view v1 && gh api repos/a/b/releases",
    ],
    ["a step switched off", "- run: gh release create v1\n  if: false"],
    ["a draft kept up to date", "- uses: release-drafter/release-drafter@v6"],
  ])("only names it in %s", async (_name, steps) => {
    expect(await read({ [file]: workflow(onMain, steps) })).toEqual({
      onTag: [],
    });
  });

  it("releases when a tag is pushed: the workflow that will run is told", async () => {
    for (const on of [
      onTag,
      "push:\n  tags:\n    - 'v[0-9]+.[0-9]+.[0-9]+'",
      `${onTag}\nworkflow_dispatch:`,
    ]) {
      expect(
        await read({
          [file]: workflow(on, "- uses: softprops/action-gh-release@v2"),
        }),
        on,
      ).toEqual({ onTag: [file] });
    }
  });

  it("runs on every push, but releases for a tag alone", async () => {
    const step = "- uses: softprops/action-gh-release@v2";
    expect(
      await read({
        [file]: workflow(
          "push:",
          `${step}\n  if: startsWith(github.ref, 'refs/tags/')`,
        ),
      }),
    ).toEqual({ onTag: [file] });
    expect(
      await read({
        [file]: workflow("push:", step, "if: github.ref_type == 'tag'"),
      }),
    ).toEqual({ onTag: [file] });
    // Told other than for a tag, it releases itself.
    expect(
      (
        await read({
          [file]: workflow(
            "push:",
            `${step}\n  if: "!startsWith(github.ref, 'refs/tags/')"`,
          ),
        })
      ).releasedBy?.file,
    ).toBe(file);
  });

  it("names only the workflows this tag starts", async () => {
    const steps = "- run: npm test";
    expect(
      await read({
        ".github/workflows/a.yml": workflow("push:", steps),
        ".github/workflows/b.yml": workflow(onMain, steps),
        ".github/workflows/c.yml": workflow('push:\n  tags: ["docs-*"]', steps),
        ".github/workflows/d.yml": workflow(
          'push:\n  tags-ignore: ["docs-*"]',
          steps,
        ),
        ".github/workflows/e.yml": workflow("pull_request:", steps),
        ".github/workflows/README.md": "gh release create",
        ".github/workflows/broken.yml": "on: [push\njobs: }",
      }),
    ).toEqual({
      onTag: [".github/workflows/a.yml", ".github/workflows/d.yml"],
    });
  });

  it("has a package.json, and no CI at all", async () => {
    expect(
      await read({
        "package.json": JSON.stringify({
          scripts: { release: "semantic-release" },
          devDependencies: { "semantic-release": "^24" },
        }),
      }),
    ).toEqual({ onTag: [] });
    expect(await read({ "README.md": "semantic-release" })).toEqual({
      onTag: [],
    });
  });
});

it("reads a script as commands", () => {
  expect(
    shellCommands(
      "set -e; FOO=1 a 'b c' \"d;e\" # f\nif ! g; then h \\\n i; fi\nj $(k l)",
    ),
  ).toEqual([
    ["set", "-e"],
    ["a", "b c", "d;e"],
    ["g"],
    ["h", "i"],
    ["fi"],
    ["j", "$"],
    ["k", "l"],
  ]);
});
