import { newProductKinds } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { scaffoldFiles } from "./scaffolds.ts";

// The Scaffolds (New Products PRD, FR-540). That each one's own install,
// lint, tests and build pass is checked by CI's `scaffolds` job.

describe.each(newProductKinds)("the %s Scaffold", (kind) => {
  it("holds a test, a linter, a lockfile and the workflow that runs them, with the product's name put in", async () => {
    const files = await scaffoldFiles({
      name: "Recipe.Box",
      kind,
      defaultBranch: "trunk",
    });
    const paths = files.map(({ path }) => path);
    const text = (path: string) =>
      files.find((file) => file.path === path)?.content ?? "";

    expect(paths).toEqual(
      expect.arrayContaining([
        ".github/workflows/ci.yml",
        ".gitignore",
        "package-lock.json",
        "package.json",
      ]),
    );
    expect(paths.some((path) => /\.test\.(?:tsx?|js)$/.test(path))).toBe(true);
    expect(paths.some((path) => /node_modules|dist\//.test(path))).toBe(false);
    const workflow = text(".github/workflows/ci.yml");
    expect(workflow).toContain('branches: ["trunk"]');
    for (const command of ["npm ci", "npm run lint", "npm test"]) {
      expect(workflow).toContain(`run: ${command}\n`);
    }
    const manifest = JSON.parse(text("package.json")) as { name: string };
    expect(manifest.name).toBe("recipe.box");
    expect(
      (JSON.parse(text("package-lock.json")) as { name: string }).name,
    ).toBe("recipe.box");
    expect(files.map(({ content }) => content).join()).not.toMatch(
      /scaffold-(?:title|package)/,
    );
  });
});

it("never takes the name of a package it uses, which npm refuses", async () => {
  const files = await scaffoldFiles({
    name: "vite",
    kind: "web-app",
    defaultBranch: "main",
  });
  expect(files.find(({ path }) => path === "package.json")?.content).toContain(
    '"name": "vite-app"',
  );
});
