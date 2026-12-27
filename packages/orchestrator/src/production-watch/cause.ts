import type { EventBus } from "@ai-office/events";
import type { RepositoryClient } from "@ai-office/github";
import type { ErrorSuspect } from "@ai-office/shared";

import type {
  DeploymentRecord,
  DeploymentStore,
} from "../deployments/store.ts";
import type { FloorRecord } from "../floors/store.ts";
import type { SentryFrame } from "./sentry.ts";
import type {
  ErrorFrame,
  ProductionErrorIssueRecord,
  ProductionErrorRecord,
} from "./store.ts";

// Where an error happened and what may have caused it (Production Watch
// PRD, FR-453, FR-457, FR-458). Everything here is a guess by time and by
// file, and nothing is counted from it.

const maxFrames = 5;
/** How many pull requests' files are read to put them in order. */
const maxRead = 100;
const dayMs = 24 * 60 * 60_000;

/**
 * The frames in the repository's own files, the top first. A frame's path
 * is as the program was built (`app:///src/a.ts`, `/srv/app/src/a.ts`), so
 * it is matched by its end; the path kept is the repository's.
 */
export function ownFrames(
  frames: readonly SentryFrame[],
  files: readonly string[],
): ErrorFrame[] {
  const known = new Set(files);
  const byName = new Map<string, string[]>();
  for (const file of files) {
    const name = file.slice(file.lastIndexOf("/") + 1);
    byName.set(name, [...(byName.get(name) ?? []), file]);
  }
  const find = (raw: string): string | undefined => {
    const path = raw
      .replaceAll("\\", "/")
      .replace(/^[\w+.-]+:\/\/[^/]*\//, "")
      .split("/")
      .filter((part) => part !== "" && part !== ".")
      .join("/");
    if (known.has(path)) {
      return path;
    }
    const alike = byName.get(path.slice(path.lastIndexOf("/") + 1)) ?? [];
    // Built from the repository's root: the longest of its files it ends in.
    const [whole] = alike
      .filter((file) => file.includes("/") && path.endsWith(`/${file}`))
      .sort((a, b) => b.length - a.length);
    if (whole !== undefined) {
      return whole;
    }
    // Built from a folder of it: only when one file alone could be meant.
    const inside = alike.filter((file) => file.endsWith(`/${path}`));
    return path.includes("/") && inside.length === 1 ? inside[0] : undefined;
  };
  const found: ErrorFrame[] = [];
  for (const { path, function: name, line } of frames) {
    const file = find(path);
    if (
      file !== undefined &&
      !found.some((each) => each.file === file && each.line === line)
    ) {
      found.push({ file, function: name, line });
    }
    if (found.length === maxFrames) {
      break;
    }
  }
  return found;
}

export interface CauseOptions {
  readonly deployments: Pick<DeploymentStore, "inState" | "recent">;
  readonly events: Pick<EventBus, "history">;
  /** A pull request's title, on one line and redacted. */
  readonly plain: (text: string) => string;
}

export function createCauses({ deployments, events, plain }: CauseOptions) {
  /** The production Deployment an error first seen then was seen in. */
  const seenIn = async (
    floorId: string,
    at: Date,
  ): Promise<DeploymentRecord | undefined> =>
    (await deployments.recent(floorId, 200))
      .filter(
        ({ environment, state, startedAt }) =>
          environment === "production" &&
          startedAt !== null &&
          startedAt <= at &&
          // Under way still, it may be what some people have already.
          ["starting", "running", "waiting_for_github", "succeeded"].includes(
            state,
          ),
      )
      .sort(
        (a, b) => (b.startedAt?.getTime() ?? 0) - (a.startedAt?.getTime() ?? 0),
      )[0];

  return {
    /** What may have caused it, those that changed its files first. */
    async suspects(
      floor: FloorRecord,
      client: RepositoryClient,
      error: Pick<ProductionErrorRecord, "firstSeen">,
      frames: readonly ErrorFrame[],
    ): Promise<{ suspects: ErrorSuspect[]; certain: boolean }> {
      const deployment =
        floor.deployments === null
          ? undefined
          : await seenIn(floor.id, error.firstSeen);
      const pullRequests =
        deployment === undefined
          ? (
              await client.pullRequestsMergedSince(
                new Date(error.firstSeen.getTime() - dayMs),
              )
            )
              .filter(
                ({ mergedAt }) =>
                  Date.parse(mergedAt) <= error.firstSeen.getTime(),
              )
              .sort((a, b) => b.mergedAt.localeCompare(a.mergedAt))
              .map(({ number, title, htmlUrl }) => ({
                number,
                title,
                url: htmlUrl,
              }))
          : // A rollback only takes pull requests out.
            deployment.rollsBack === null
            ? deployment.pullRequests
            : [];
      const files = [...new Set(frames.map(({ file }) => file))];
      const suspects: ErrorSuspect[] = [];
      for (const [index, { number, title, url }] of pullRequests.entries()) {
        const changed =
          files.length === 0 || index >= maxRead
            ? []
            : (await client.listPullRequestFiles(number)).flatMap(
                ({ path, previousPath }) => [path, previousPath ?? path],
              );
        suspects.push({
          number,
          title: plain(title),
          url,
          file: files.find((file) => changed.includes(file)) ?? null,
        });
      }
      const rank = ({ file }: ErrorSuspect): number =>
        file === null ? files.length : files.indexOf(file);
      return {
        suspects: suspects.sort((a, b) => rank(a) - rank(b)),
        certain: deployment !== undefined,
      };
    },

    /**
     * Whether an error whose issue was closed has come back since: seen
     * where its fix was already live (FR-457).
     */
    async returned(
      floor: FloorRecord,
      client: RepositoryClient,
      record: ProductionErrorIssueRecord,
      lastSeen: Date,
    ): Promise<boolean> {
      const { issue, closedAt } = record;
      if (issue === null || closedAt === null) {
        return false;
      }
      const [merged] = await events.history({
        filter: { floorId: floor.id, issue, types: ["pull_request.merged"] },
        limit: 1,
      });
      const fix =
        merged?.event.type === "pull_request.merged"
          ? { sha: merged.event.sha, at: new Date(merged.occurredAt) }
          : undefined;
      if (floor.deployments === null) {
        return lastSeen > (fix?.at ?? closedAt);
      }
      // What was live when it was last seen, a rollback included.
      const [live] = (
        await deployments.inState(floor.id, "production", "succeeded", 200)
      )
        .filter(({ endedAt }) => endedAt !== null && endedAt <= lastSeen)
        .sort(
          (a, b) => (b.endedAt?.getTime() ?? 0) - (a.endedAt?.getTime() ?? 0),
        );
      if (live === undefined) {
        return false;
      }
      return fix === undefined
        ? (live.endedAt ?? closedAt) > closedAt
        : live.commitSha === fix.sha ||
            (await client.compareBranches(fix.sha, live.commitSha)).behindBy ===
              0;
    },
  };
}
