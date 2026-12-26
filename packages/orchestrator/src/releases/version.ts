import type { LandedPullRequest, Tag } from "@ai-office/github";
import {
  parseReleaseVersion,
  releaseVersionText,
  type ReleaseVersion,
} from "@ai-office/shared";

// The version a release is proposed with (Releases PRD, FR-312, FR-313),
// read in plain code from the titles and descriptions of the pull requests
// it covers, as Conventional Commits has them. Their words choose between
// a major, a minor and a patch version, and nothing else.

/** How a pull request is grouped in the notes, and weighs on the version. */
export type ChangeKind = "breaking" | "feature" | "fix" | "other";

/** `feat(basket)!: guest checkout`: its type, and its `!`. */
const conventionalTitle = /^\s*([a-z][\w-]*)\s*(?:\([^)]*\))?\s*(!)?:/i;

/** A `BREAKING CHANGE:` footer: at the start of a line, and saying what. */
const breakingFooter = /^BREAKING[ -]CHANGE:[ \t]*\S/m;

/**
 * A description without its HTML comments and fenced code, where a pull
 * request template or an example would name the footer without meaning it.
 */
const described = (body: string): string =>
  body
    .replaceAll("\r\n", "\n")
    .replaceAll(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replaceAll(
      /^ {0,3}(`{3,}|~{3,})[\s\S]*?(?:^ {0,3}\1[^\n]*$|$(?![\s\S]))/gm,
      "",
    );

/** What kind of change a pull request is (FR-313, FR-314). */
export function changeKind(
  pullRequest: Pick<LandedPullRequest, "title" | "body">,
): ChangeKind {
  const [, type = "", breaking] =
    conventionalTitle.exec(pullRequest.title) ?? [];
  if (breaking === "!" || breakingFooter.test(described(pullRequest.body))) {
    return "breaking";
  }
  switch (type.toLowerCase()) {
    case "feat":
      return "feature";
    case "fix":
      return "fix";
    default:
      return "other";
  }
}

const raised = (
  { major, minor, patch, prefix }: ReleaseVersion,
  part: "major" | "minor" | "patch",
): ReleaseVersion => {
  switch (part) {
    case "major":
      return { major: major + 1, minor: 0, patch: 0, prefix };
    case "minor":
      return { major, minor: minor + 1, patch: 0, prefix };
    case "patch":
      return { major, minor, patch: patch + 1, prefix };
  }
};

/**
 * The version after `last` (its tag; null for a first release) for these
 * kinds of change, in `last`'s form. One already tagged elsewhere, such as
 * on another branch, is passed over for the next, as it could not be
 * approved (FR-315).
 */
export function nextVersion(
  last: string | null,
  kinds: readonly ChangeKind[],
  taken: ReadonlySet<string>,
): string {
  const from = last === null ? undefined : parseReleaseVersion(last);
  const part =
    from === undefined
      ? "minor"
      : kinds.includes("breaking") && from.major > 0
        ? "major"
        : kinds.includes("breaking") || kinds.includes("feature")
          ? "minor"
          : "patch";
  let next = raised(
    from ?? { major: 0, minor: 0, patch: 0, prefix: "v" },
    part,
  );
  while (taken.has(releaseVersionText(next))) {
    next = raised(next, part);
  }
  return releaseVersionText(next);
}

/**
 * The tags that are versions, the highest first: `v1.2.3` before `1.2.3`.
 * Any other tag, a pre-release's included, is not a release's.
 */
export function versionTags(tags: readonly Tag[]): Tag[] {
  return tags
    .flatMap((tag) => {
      const version = parseReleaseVersion(tag.name);
      return version === undefined ? [] : [{ tag, version }];
    })
    .sort(
      (a, b) =>
        b.version.major - a.version.major ||
        b.version.minor - a.version.minor ||
        b.version.patch - a.version.patch ||
        b.version.prefix.length - a.version.prefix.length,
    )
    .map(({ tag }) => tag);
}
