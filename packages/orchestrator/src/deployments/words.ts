import type { GitHubError } from "@ai-office/github";
import {
  deploymentActions,
  type DeployedPullRequest,
  type EndedDeploymentState,
  type NewNotice,
} from "@ai-office/shared";

import { clip } from "../merge-watch/words.ts";
import type { DeploymentRecord } from "./store.ts";

// What Deployments say (their PRD, FR-439, FR-444 to FR-446): the Notices
// that one is ready, how one ended, and what a rollback takes out. A pull
// request's title is untrusted text, shown to the Owner as plain text.

export const short = (sha: string): string => sha.slice(0, 7);

export const plural = (count: number, word: string): string =>
  `${String(count)} ${word}${count === 1 ? "" : "s"}`;

const isWeb = (url: string | null): url is string =>
  url !== null && /^https?:\/\//.test(url);

const listed = (pullRequests: readonly DeployedPullRequest[]): string[] =>
  pullRequests.map(
    ({ number, title, url, migration }) =>
      `- #${String(number)} ${title}${migration === true ? " (changed a database migration)" : ""}\n  ${url}`,
  );

/** What each ending is called in a sentence. */
export const endings: Readonly<Record<EndedDeploymentState, string>> = {
  succeeded: "succeeded",
  failed: "failed",
  cancelled: "was cancelled",
  unknown: "has no known end",
};

export const missingPermission =
  "The GitHub App lacks “Actions: Read and write”. To deploy, give it that on GitHub and accept the change. Everything else works without it.";

/** GitHub's refusal to start a run, in words. */
export const refusedText = ({ status, message }: GitHubError): string =>
  status === 403
    ? `GitHub did not let AI Office start the workflow (${message}). It needs “Actions: Read and write”.`
    : status === 404
      ? "GitHub has no such workflow on the default branch."
      : `GitHub did not start the workflow: ${message}`;

const what = (record: DeploymentRecord): string =>
  `${record.rollsBack === null ? "Deployment" : "rollback"} of ${short(record.commitSha)} to ${record.environmentName}`;

/** Production may have a commit: the Owner chooses (FR-439). */
export const readyNotice = (
  floor: { readonly id: string; readonly name: string },
  commitSha: string,
  pullRequests: readonly DeployedPullRequest[],
): NewNotice => ({
  kind: "action",
  title: clip(
    `${floor.name} is ready for production: ${plural(pullRequests.length, "pull request")}, at ${short(commitSha)}`,
    200,
  ),
  floorId: floor.id,
  ...(pullRequests.length === 0
    ? {}
    : {
        details: ["Not in production yet:", "", ...listed(pullRequests)].join(
          "\n",
        ),
      }),
  actions: [{ id: deploymentActions.deploy, label: "Deploy", sha: commitSha }],
});

/** What a rollback would do, as the Owner is asked (FR-445). */
export interface RollbackOffer {
  readonly commitSha: string;
  readonly pullRequests: readonly DeployedPullRequest[];
}

export const rollbackWarning = (
  pullRequests: readonly DeployedPullRequest[],
): string => {
  const changed = pullRequests.filter(({ migration }) => migration === true);
  return `Database changes are not undone.${
    changed.length === 0
      ? ""
      : ` ${changed.map(({ number }) => `#${String(number)}`).join(", ")} changed a database migration: check that the older code works with it.`
  }`;
};

/** One that did not succeed (FR-444, FR-445). */
export const failedNotice = (
  floor: { readonly id: string; readonly name: string },
  record: DeploymentRecord,
  offer: RollbackOffer | undefined,
): NewNotice => ({
  kind: "action",
  title: clip(
    `${floor.name}: the ${what(record)} ${record.state === "failed" || record.state === "cancelled" ? endings[record.state] : endings.unknown}`,
    200,
  ),
  floorId: floor.id,
  ...(isWeb(record.runUrl) ? { ciRunUrl: record.runUrl } : {}),
  details: [
    ...(record.reason === "" ? [] : [record.reason, ""]),
    ...(record.pullRequests.length === 0
      ? ["No pull request was in it."]
      : [
          record.rollsBack === null
            ? "The pull requests in it:"
            : "The pull requests it was to take out:",
          ...listed(record.pullRequests),
        ]),
    ...(record.environment === "staging"
      ? ["", "Production is not offered this commit."]
      : offer === undefined
        ? [
            "",
            "Nothing has been deployed to production from here before, so there is nothing to roll back to.",
          ]
        : [
            "",
            offer.pullRequests.length === 0
              ? `Rolling back deploys ${short(offer.commitSha)} again, the last that worked, and takes no pull request out.`
              : `Rolling back to ${short(offer.commitSha)}, the last that worked, takes out:`,
            ...listed(offer.pullRequests),
            rollbackWarning(offer.pullRequests),
          ]),
  ].join("\n"),
  actions:
    offer === undefined
      ? []
      : [
          {
            id: deploymentActions.rollBack,
            label: `Roll back to ${short(offer.commitSha)}`,
            sha: offer.commitSha,
          },
        ],
});

/** Production was deployed, as the Owner asked (#223). */
export const deployedNotice = (
  floor: { readonly id: string; readonly name: string },
  record: DeploymentRecord,
): NewNotice => ({
  kind: "info",
  title: clip(
    `${floor.name} is live in production at ${short(record.commitSha)}: ${plural(record.pullRequests.length, "pull request")}`,
    200,
  ),
  floorId: floor.id,
  ...(isWeb(record.runUrl) ? { ciRunUrl: record.runUrl } : {}),
  ...(record.pullRequests.length === 0
    ? {}
    : { details: listed(record.pullRequests).join("\n") }),
});

/** Production was rolled back: nothing more until the Owner has seen it. */
export const rolledBackNotice = (
  floor: { readonly id: string; readonly name: string },
  record: DeploymentRecord,
): NewNotice => ({
  kind: "action",
  title: clip(
    `${floor.name}'s production was rolled back to ${short(record.commitSha)}`,
    200,
  ),
  floorId: floor.id,
  ...(isWeb(record.runUrl) ? { ciRunUrl: record.runUrl } : {}),
  details: [
    `Why: ${record.reason}`,
    ...(record.pullRequests.length === 0
      ? []
      : ["", "No longer in production:", ...listed(record.pullRequests)]),
    "",
    rollbackWarning(record.pullRequests),
    "Production is not offered again until you say that you have seen this. Staging carries on.",
  ].join("\n"),
  actions: [{ id: deploymentActions.seen, label: "I have seen it" }],
});
