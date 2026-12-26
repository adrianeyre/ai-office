import type { LandedPullRequest } from "@ai-office/github";
import { maxReleaseNotesLength } from "@ai-office/shared";

import { changeKind, type ChangeKind } from "./version.ts";

// A release's notes (Releases PRD, FR-314): every pull request it covers,
// each linked, grouped by what kind of change it is. A title is whatever
// its author wrote, so it is shown as text: no markup of its own, nobody
// mentioned, no other issue referred to, and no link but the pull
// request's.

const groups: readonly {
  readonly kind: ChangeKind;
  readonly heading: string;
}[] = [
  { kind: "breaking", heading: "Breaking changes" },
  { kind: "feature", heading: "Features" },
  { kind: "fix", heading: "Fixes" },
  { kind: "other", heading: "Other changes" },
];

/**
 * A zero-width space: GitHub links `@name`, `#12`, `GH-12` and an address
 * in the text it renders, whatever is escaped in the Markdown, so one goes
 * where the link would be made.
 */
const gap = "\u200b";

/** A pull request's title as Markdown that shows it as text. */
export function titleText(title: string): string {
  return (
    title
      // Line breaks, other control characters, and those that reorder or
      // hide text.
      .replaceAll(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ")
      .replaceAll(/\s+/g, " ")
      .trim()
      .replaceAll(/[\\`*_~[\]<>|$&!]/g, String.raw`\$&`)
      // Nor the start of a list, a rule or a heading.
      .replace(/^[-+=]/, String.raw`\$&`)
      .replace(/^(\d+)([.)])/, String.raw`$1\$2`)
      .replaceAll(/[@#]/g, `$&${gap}`)
      .replaceAll(/\b(GH-)(?=\d)/gi, `$1${gap}`)
      .replaceAll(/:\/\//g, `:${gap}//`)
      .replaceAll(/\b(www)\./gi, `$1${gap}.`)
  );
}

const grouped = (
  pullRequests: readonly LandedPullRequest[],
  list: (group: readonly LandedPullRequest[]) => string,
): string =>
  groups
    .flatMap(({ kind, heading }) => {
      const group = pullRequests.filter((each) => changeKind(each) === kind);
      return group.length === 0 ? [] : [`## ${heading}\n\n${list(group)}`];
    })
    .join("\n\n");

/**
 * The notes for these pull requests, none left out: each on a line of its
 * own, with its title. So many that GitHub would not take their titles are
 * listed by number, which GitHub links too.
 */
export function releaseNotes(
  pullRequests: readonly LandedPullRequest[],
): string {
  const full = grouped(pullRequests, (group) =>
    group
      .map(
        ({ number, title, htmlUrl }) =>
          `- ${titleText(title)} ([#${String(number)}](${htmlUrl}))`,
      )
      .join("\n"),
  );
  return full.length <= maxReleaseNotesLength
    ? full
    : grouped(pullRequests, (group) =>
        group.map(({ number }) => `#${String(number)}`).join(", "),
      );
}
