import { upkeepVersionAgeDays } from "@ai-office/shared";

// Which version a dependency is upgraded to (Dependency Upkeep PRD, FR-551
// to FR-553): the newest of the same major version that has been out for a
// week, that nobody has deprecated and that is no pre-release. Plain rules
// on the version numbers, as Semantic Versioning has them.

export interface Version {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  /** Such as `beta.1`; empty for a release. */
  readonly pre: string;
}

const exact =
  /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z.-]{1,100}))?(?:\+[0-9A-Za-z.-]{1,100})?$/;

export function parseVersion(text: string): Version | undefined {
  const found = exact.exec(text);
  return found === null
    ? undefined
    : {
        major: Number(found[1]),
        minor: Number(found[2]),
        patch: Number(found[3]),
        pre: found[4] ?? "",
      };
}

export const versionText = ({ major, minor, patch, pre }: Version): string =>
  `${String(major)}.${String(minor)}.${String(patch)}${pre === "" ? "" : `-${pre}`}`;

/** Which of two pre-releases comes first, part by part. */
function comparePre(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  // A release comes after its pre-releases.
  if (a === "" || b === "") {
    return a === "" ? 1 : -1;
  }
  const left = a.split(".");
  const right = b.split(".");
  for (let at = 0; at < Math.max(left.length, right.length); at += 1) {
    const x = left[at];
    const y = right[at];
    if (x === undefined || y === undefined) {
      return x === undefined ? -1 : 1;
    }
    if (x === y) {
      continue;
    }
    const numbers = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (numbers[0] === true && numbers[1] === true) {
      return Number(x) - Number(y);
    }
    if (numbers[0] !== numbers[1]) {
      return numbers[0] === true ? -1 : 1;
    }
    return x < y ? -1 : 1;
  }
  return 0;
}

export const compareVersions = (a: Version, b: Version): number =>
  a.major - b.major ||
  a.minor - b.minor ||
  a.patch - b.patch ||
  comparePre(a.pre, b.pre);

/**
 * The version a `package.json` range starts at, such as 1.2.3 of `^1.2.3`:
 * undefined when it names no one version (a wildcard, several ranges, a tag
 * or a place other than a registry).
 */
export const rangeStart = (range: string): Version | undefined =>
  parseVersion(range.trim().replace(/^(?:[\^~]|>=|=)\s*/, ""));

/**
 * Whether `to` is a minor or patch upgrade of `from`. Below 1.0 a change
 * of minor version may break anything, so it counts as major (FR-551).
 */
export const sameLine = (from: Version, to: Version): boolean =>
  from.major === to.major && (from.major > 0 || from.minor === to.minor);

/** A version npm's registry has. */
export interface PublishedVersion {
  readonly version: string;
  /** When it was published; null when the registry does not say. */
  readonly publishedAt: Date | null;
  readonly deprecated: boolean;
}

export interface ChosenVersions {
  /** What to upgrade to; undefined when there is nothing to do. */
  readonly to: string | undefined;
  /** The newest major version after it, old enough too. */
  readonly major: string | undefined;
  /** Whether a fix was asked for that only a version too new, or major, has. */
  readonly fix: "in_time" | "too_new" | "major" | undefined;
}

/**
 * What a dependency at `from` is upgraded to at `now`, and the major
 * version it is not. Given `fixedIn`, the version a Security Alert is fixed
 * in, says whether the upgrade has the fix.
 */
export function chooseVersions(
  from: Version,
  published: readonly PublishedVersion[],
  now: Date,
  fixedIn?: Version,
): ChosenVersions {
  const oldEnough = now.getTime() - upkeepVersionAgeDays * 86_400_000;
  const newer = published
    .flatMap(({ version, publishedAt, deprecated }) => {
      const parsed = parseVersion(version);
      return parsed?.pre !== "" ||
        deprecated ||
        compareVersions(parsed, from) <= 0
        ? []
        : [
            {
              parsed,
              eligible:
                publishedAt !== null && publishedAt.getTime() <= oldEnough,
            },
          ];
    })
    .sort((a, b) => compareVersions(b.parsed, a.parsed));
  const to = newer.find(
    ({ parsed, eligible }) => eligible && sameLine(from, parsed),
  )?.parsed;
  const major = newer.find(
    ({ parsed, eligible }) => eligible && !sameLine(from, parsed),
  )?.parsed;
  const fixes = (version: Version): boolean =>
    fixedIn !== undefined && compareVersions(version, fixedIn) >= 0;
  return {
    to: to === undefined ? undefined : versionText(to),
    major: major === undefined ? undefined : versionText(major),
    fix:
      fixedIn === undefined
        ? undefined
        : to !== undefined && fixes(to)
          ? "in_time"
          : newer.some(({ parsed }) => sameLine(from, parsed) && fixes(parsed))
            ? "too_new"
            : "major",
  };
}
