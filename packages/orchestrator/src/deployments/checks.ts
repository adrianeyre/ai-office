import {
  isGitHubError,
  type CheckRun,
  type RepositoryClient,
} from "@ai-office/github";
import type { DeploymentSettings } from "@ai-office/shared";

/** The workflow run a GitHub Actions check is a job of, by its page. */
const runIdOf = ({ htmlUrl }: CheckRun): number | undefined => {
  const id = /\/actions\/runs\/(\d+)(?:\/|$)/.exec(htmlUrl)?.[1];
  return id === undefined ? undefined : Number(id);
};

/**
 * A commit's check runs without those of the Floor's deployment workflow,
 * started by `workflow_dispatch`. GitHub lists such a run's jobs as checks
 * on the default branch's newest commit, whichever commit it deploys, so
 * they say nothing about that commit: a production Deployment that failed
 * does not break the branch, and Merge Watch must never re-run it, as only
 * the Owner starts one (ADR 0031). The same workflow's runs for a push are
 * checks like any other.
 */
export async function withoutDeployments(
  client: Pick<RepositoryClient, "workflowRuns">,
  settings: Pick<DeploymentSettings, "workflow"> | null,
  headSha: string,
  runs: readonly CheckRun[],
): Promise<readonly CheckRun[]> {
  if (settings === null || !runs.some((run) => runIdOf(run) !== undefined)) {
    return runs;
  }
  let ours: ReadonlySet<number>;
  try {
    ours = new Set(
      (await client.workflowRuns(settings.workflow, { headSha })).map(
        ({ id }) => id,
      ),
    );
  } catch (error) {
    // Without Actions, or the workflow, AI Office deploys nothing.
    if (
      isGitHubError(error) &&
      (error.status === 403 || error.status === 404)
    ) {
      return runs;
    }
    throw error;
  }
  return runs.filter((run) => {
    const id = runIdOf(run);
    return id === undefined || !ours.has(id);
  });
}
