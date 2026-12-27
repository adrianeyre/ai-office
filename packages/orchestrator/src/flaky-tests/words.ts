import {
  flakyTestActions,
  type FlakyEvidence,
  type NewNotice,
} from "@ai-office/shared";

import { codeSpan } from "../test-strength/report.ts";

// What the Quarantine of a flaky test writes (its PRD, FR-541, FR-543,
// FR-545). A test's name comes from a report anyone's code may have
// written, so it is quoted wherever it is Markdown.

const clip = (text: string, length: number): string =>
  text.length <= length ? text : `${text.slice(0, length - 1)}…`;

const short = (sha: string): string => sha.slice(0, 7);

/** The Notice that proposes a Quarantine (FR-541). */
export function proposalNotice(
  floorId: string,
  name: string,
  evidence: readonly FlakyEvidence[],
): NewNotice {
  const commits = `${String(evidence.length)} ${evidence.length === 1 ? "commit" : "commits"}`;
  return {
    kind: "action",
    title: clip(
      `Flaky test: it both failed and passed on ${commits}. Quarantine it? ${name}`,
      200,
    ),
    floorId,
    links: evidence.slice(0, 5).flatMap(({ sha, failedUrl, passedUrl }) => [
      { label: `${short(sha)}: failed`, url: failedUrl },
      { label: `${short(sha)}: passed`, url: passedUrl },
    ]),
    details: name,
    actions: [
      { id: flakyTestActions.quarantine, label: "Quarantine it" },
      { id: flakyTestActions.keepBlocking, label: "Keep it blocking" },
    ],
  };
}

export const flakyMarker = (id: string): string =>
  `<!-- ai-office:flaky-test:${id} -->`;

/** The issue to fix it (FR-543). */
export function flakyIssue(input: {
  readonly id: string;
  readonly name: string;
  readonly evidence: readonly FlakyEvidence[];
  readonly days: number;
}): { readonly title: string; readonly body: string } {
  const { id, name, evidence, days } = input;
  return {
    title: clip(`Fix flaky test: ${name.replaceAll("@", "@\u200b")}`, 200),
    body: [
      "This test both failed and passed on the same commit, so its result is chance:",
      "",
      codeSpan(name),
      "",
      "| Commit | Failed in | Passed in |",
      "|---|---|---|",
      ...evidence.map(
        ({ sha, failedUrl, passedUrl }) =>
          `| \`${short(sha)}\` | [run](${failedUrl}) | [run](${passedUrl}) |`,
      ),
      "",
      `It is in Quarantine for ${String(days)} days: until then, or until this issue is closed, its failure alone does not block a merge. Nothing in the repository was changed, so it still runs and still fails.`,
      "",
      "Find what the test depends on that differs from run to run, such as time, order, or something shared, and fix that. Do not skip the test or only retry it.",
      "",
      flakyMarker(id),
    ].join("\n"),
  };
}

/** Which failures were ignored, for a Notice (FR-545). */
export const ignoredText = (
  ignored: readonly {
    readonly check: string;
    readonly tests: readonly string[];
  }[],
): string =>
  clip(
    ignored
      .map(({ check, tests }) =>
        [`${check}:`, ...tests.map((test) => `- ${test}`)].join("\n"),
      )
      .join("\n"),
    1500,
  );
