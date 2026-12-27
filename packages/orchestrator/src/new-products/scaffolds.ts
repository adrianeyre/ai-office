import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { NewProductKind } from "@ai-office/shared";

import type { FileToCommit } from "../git/commit-file.ts";

// The Scaffolds (New Products PRD, FR-540; ADR 0036): the fixed files each
// kind of product starts with, under `scaffolds/<kind>/`. A first page or
// endpoint with a test, a linter, a lockfile, and a GitHub Actions workflow
// that runs them. They work as they are, which CI checks; the product's own
// name and its default branch are all that is put into them.

/** The Scaffolds' folder, `scaffolds/` in the repository. */
export const scaffoldsDir = fileURLToPath(
  new URL("../../../../scaffolds", import.meta.url),
);

/** What stands for the product's name, and for its package's, in the files. */
const titleToken = "scaffold-title";
const packageToken = "scaffold-package";

/** How the Scaffold's own commands are run, as the Floor's settings. */
export const scaffoldCommands = {
  setupCommand: "npm ci",
  testCommand: "npm run lint && npm test",
} as const;

/**
 * The npm package name for a product: lower case, and never that of a
 * package its lockfile holds, which npm refuses to install under itself.
 */
const packageName = (name: string, lockfile: string): string => {
  const lower = name.toLowerCase();
  return lockfile.includes(`"node_modules/${lower}"`) ||
    lower === "node_modules"
    ? `${lower}-app`
    : lower;
};

/** Everything npm or a build makes, which is never part of a Scaffold. */
const made = new Set(["node_modules", "dist"]);

/** The Scaffold's files for a product, in the order of their paths. */
export async function scaffoldFiles(
  product: {
    readonly name: string;
    readonly kind: NewProductKind;
    readonly defaultBranch: string;
  },
  dir = scaffoldsDir,
): Promise<FileToCommit[]> {
  const root = join(dir, product.kind);
  const paths = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(root.length + 1)
        .replaceAll("\\", "/"),
    )
    .filter((path) => !path.split("/").some((part) => made.has(part)))
    .sort();
  const name = packageName(
    product.name,
    await readFile(join(root, "package-lock.json"), "utf8"),
  );
  return Promise.all(
    paths.map(async (path) => {
      const text = await readFile(join(root, path), "utf8");
      return {
        path,
        content: (path === ".github/workflows/ci.yml"
          ? text.replace(
              "branches: [main]",
              `branches: [${JSON.stringify(product.defaultBranch)}]`,
            )
          : text
        )
          .replaceAll(packageToken, name)
          .replaceAll(titleToken, product.name),
      };
    }),
  );
}
