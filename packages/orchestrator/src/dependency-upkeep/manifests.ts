import { rangeStart, compareVersions, versionText } from "./versions.ts";

// The direct dependencies of a repository's `package.json` files
// (Dependency Upkeep PRD, FR-651), as data: nothing in them is run, and no
// name or range in them is trusted until it is checked here.

/** The most `package.json` files read. */
export const maxManifests = 100;

/** npm's own rule for a package's name. */
const packageName = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/i;
export const isPackageName = (name: string): boolean =>
  name.length <= 214 && packageName.test(name);

/** The `package.json` files among a repository's, the shallowest first. */
export const manifestsAmong = (paths: readonly string[]): string[] =>
  paths
    .filter((path) => {
      const parts = path.split("/");
      return parts.at(-1) === "package.json" && !parts.includes("node_modules");
    })
    .sort(
      (a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1),
    )
    .slice(0, maxManifests);

export interface Dependency {
  readonly name: string;
  /** The lowest version any of its manifests starts from. */
  readonly from: string;
  readonly manifests: readonly string[];
}

export interface ReadDependencies {
  readonly dependencies: readonly Dependency[];
  /** Those AI Office cannot upgrade, with why. */
  readonly leftOut: readonly {
    readonly name: string;
    readonly reason: string;
  }[];
}

const objectOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Each dependency a manifest names, with its range. */
export function rangesIn(text: string): Map<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return new Map();
  }
  const manifest = objectOf(parsed);
  return new Map(
    ["optionalDependencies", "devDependencies", "dependencies"].flatMap(
      (field) =>
        Object.entries(objectOf(manifest[field])).flatMap(([name, range]) =>
          typeof range === "string" ? [[name, range] as const] : [],
        ),
    ),
  );
}

/** Why a range is not upgraded; undefined when it may be. */
const unusableRange = (range: string): string | undefined => {
  if (range.startsWith("catalog:")) {
    return "its version is set in a pnpm catalog, which AI Office does not read yet";
  }
  if (/^(?:npm|git|https?|file|link|portal|patch)\b.*:|\//.test(range)) {
    return "it does not come from npm's registry under its own name";
  }
  return rangeStart(range) === undefined
    ? "its range in package.json names no one version to start from"
    : undefined;
};

/**
 * The scopes a repository's `.npmrc` sends to another registry, and whether
 * it sends everything there: their packages are never asked about on npm's.
 */
export function privateRegistries(npmrc: string): (name: string) => boolean {
  const scopes = new Set<string>();
  let all = false;
  for (const line of npmrc.split(/\r?\n/)) {
    const found = /^\s*(?:(@[^:\s]+):)?registry\s*=\s*(\S+)/.exec(line);
    const url = found?.[2]?.replaceAll(/^["']|["']$/g, "");
    if (url === undefined || /^https:\/\/registry\.npmjs\.org\/?$/.test(url)) {
      continue;
    }
    if (found?.[1] === undefined) {
      all = true;
    } else {
      scopes.add(found[1].toLowerCase());
    }
  }
  return (name) => all || scopes.has((name.split("/")[0] ?? "").toLowerCase());
}

/** What the manifests depend on, each package once, by name. */
export function readDependencies(
  manifests: readonly { readonly path: string; readonly text: string }[],
  isPrivate: (name: string) => boolean = () => false,
): ReadDependencies {
  const found = new Map<string, Dependency>();
  const leftOut = new Map<string, string>();
  // A workspace's own packages are its own to version.
  const own = new Set(
    manifests.flatMap(({ text }) => {
      try {
        const { name } = objectOf(JSON.parse(text));
        return typeof name === "string" ? [name] : [];
      } catch {
        return [];
      }
    }),
  );
  for (const { path, text } of manifests) {
    for (const [name, range] of rangesIn(text)) {
      if (
        !isPackageName(name) ||
        own.has(name) ||
        range.startsWith("workspace:")
      ) {
        continue;
      }
      const reason = isPrivate(name)
        ? "the repository gets it from a registry of its own"
        : unusableRange(range);
      const start = rangeStart(range);
      if (reason !== undefined || start === undefined) {
        leftOut.set(name, reason ?? "its range names no version");
        continue;
      }
      const known = found.get(name);
      const before = known === undefined ? undefined : rangeStart(known.from);
      found.set(name, {
        name,
        from: versionText(
          before !== undefined && compareVersions(before, start) < 0
            ? before
            : start,
        ),
        manifests: [...(known?.manifests ?? []), path],
      });
    }
  }
  return {
    dependencies: [...found.values()]
      .filter(({ name }) => !leftOut.has(name))
      .sort((a, b) => (a.name < b.name ? -1 : 1)),
    leftOut: [...leftOut]
      .map(([name, reason]) => ({ name, reason }))
      .sort((a, b) => (a.name < b.name ? -1 : 1)),
  };
}
