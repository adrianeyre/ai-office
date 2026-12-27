import type { NewNotice } from "@ai-office/shared";

import { codeSpan } from "../test-strength/report.ts";

// What Exploratory QA writes to the Owner and to GitHub (its PRD, FR-557).
// A page's own words are the pull request's, so in Markdown they are
// always code.

const clip = (text: string, length: number): string =>
  text.length <= length ? text : `${text.slice(0, length - 1)}…`;

export function findingsNotice(input: {
  readonly floorId: string;
  readonly agentId: string;
  readonly pullRequest: { readonly number: number; readonly url: string };
  readonly titles: readonly string[];
  /** The pull request's page in AI Office. */
  readonly page: string;
}): NewNotice {
  const { floorId, agentId, pullRequest, titles, page } = input;
  const count =
    titles.length === 1
      ? "1 finding waits"
      : `${String(titles.length)} findings wait`;
  return {
    kind: "info",
    title: `Exploratory QA: ${count} for you on PR #${String(pullRequest.number)}. The pull request is not held up.`,
    floorId,
    agentId,
    pullRequest,
    links: [{ label: "See the steps and screenshots", url: page }],
    details: titles.map((title) => `- ${title}`).join("\n"),
  };
}

export const findingMarker = (id: string): string =>
  `<!-- ai-office:exploratory-finding:${id} -->`;

export function findingIssue(input: {
  readonly id: string;
  readonly title: string;
  readonly observed: string;
  readonly steps: readonly string[];
  readonly pullRequest: number;
  readonly headSha: string;
  readonly page: string;
}): { readonly title: string; readonly body: string } {
  const { id, title, observed, steps, pullRequest, headSha, page } = input;
  return {
    title: clip(title.replaceAll("@", "@\u200b"), 200),
    body: [
      `Exploratory QA found this in the app of #${String(pullRequest)}, at \`${headSha.slice(0, 7)}\`. The same steps broke it twice, each time in a new browser session.`,
      "",
      "**What was seen**",
      "",
      codeSpan(observed),
      "",
      "**Steps**",
      "",
      ...steps.map((step, at) => `${String(at + 1)}. ${codeSpan(step)}`),
      "",
      `The screenshots are in AI Office, for its Owner: ${page}`,
      "",
      findingMarker(id),
    ].join("\n"),
  };
}
