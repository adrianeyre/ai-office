import { z } from "zod";

// Deployments (Deployments PRD, FR-435 to FR-448; ADR 0031): one run of the
// repository's own deployment workflow, for one Environment and one commit.
// The server, the orchestrator and the web app share these.

/** The two Environments a Floor may have, in the order a commit goes. */
export const environmentKinds = ["staging", "production"] as const;
export type EnvironmentKind = (typeof environmentKinds)[number];

/** What an Environment is called, as the workflow is given it. */
export const environmentNameSchema = z
  .string({ error: "Name the Environment as your workflow knows it." })
  .trim()
  .min(1, { error: "Name the Environment as your workflow knows it." })
  .max(100, { error: "Use at most 100 characters for an Environment." })
  .regex(/^[\w ./-]+$/, {
    error:
      "An Environment's name has only letters, digits, spaces, dots, slashes, hyphens and underscores.",
  });

/** A workflow's file, in `.github/workflows/`. */
export const workflowFileSchema = z
  .string({ error: "Choose a workflow." })
  .regex(/^[\w.-]+\.ya?ml$/, {
    error: "A workflow is a file in .github/workflows, such as deploy.yml.",
  })
  .max(100, { error: "Use at most 100 characters for the workflow's file." });

/** The workflow and Environments the Owner chose; null deploys nothing. */
export const deploymentSettingsSchema = z
  .strictObject({
    workflow: workflowFileSchema,
    production: environmentNameSchema,
    /** Deployed by itself after a merge; null for no staging. */
    staging: environmentNameSchema.nullable(),
  })
  .refine(
    ({ production, staging }) =>
      staging?.toLowerCase() !== production.toLowerCase(),
    {
      error: "Staging and production are different Environments.",
      path: ["staging"],
    },
  )
  .nullable();
export type DeploymentSettings = NonNullable<
  z.infer<typeof deploymentSettingsSchema>
>;

/** The inputs a deployment workflow takes (FR-436). */
export const deploymentInputs = {
  commit: "commit",
  environment: "environment",
  deployment: "deployment_id",
} as const;

export const deploymentStates = [
  /** Waits for the one under way in its Environment. */
  "waiting",
  /** GitHub is asked for it, and its run is not seen yet. */
  "starting",
  "running",
  /** Held by the GitHub Environment's own protection rules. */
  "waiting_for_github",
  "succeeded",
  "failed",
  "cancelled",
  /** Its run was never found, or did not end in time: never a success. */
  "unknown",
] as const;
export type DeploymentState = (typeof deploymentStates)[number];

/** The states of one under way: an Environment has at most one. */
export const activeDeploymentStates = [
  "starting",
  "running",
  "waiting_for_github",
] as const satisfies readonly DeploymentState[];
/** How one ends. */
export const endedDeploymentStates = [
  "succeeded",
  "failed",
  "cancelled",
  "unknown",
] as const satisfies readonly DeploymentState[];
export type EndedDeploymentState = (typeof endedDeploymentStates)[number];

export const deploymentStateNames: Readonly<Record<DeploymentState, string>> = {
  waiting: "Waiting for the one before",
  starting: "Starting",
  running: "Running",
  waiting_for_github: "Waiting for GitHub's protection rules",
  succeeded: "Succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
  unknown: "Unknown",
};

const time = z.iso.datetime({ offset: true });
export const commitShaSchema = z
  .string()
  .regex(/^[0-9a-f]{40}$/, { error: "A commit is 40 hex digits." });

/** A pull request a Deployment brings, or a rollback takes out. */
export const deployedPullRequestSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  /** Whether it changed a database migration, where that was looked at. */
  migration: z.boolean().optional(),
});
export type DeployedPullRequest = z.infer<typeof deployedPullRequestSchema>;

export const deploymentSchema = z.object({
  id: z.string(),
  environment: z.enum(environmentKinds),
  /** Its name when it was started. */
  environmentName: z.string(),
  commitSha: z.string(),
  state: z.enum(deploymentStates),
  rollback: z.boolean(),
  /** What it brings, or what a rollback takes out. */
  pullRequests: z.array(deployedPullRequestSchema),
  /** Why it failed or is unknown, or was rolled back; empty otherwise. */
  reason: z.string(),
  runUrl: z.string().nullable(),
  createdAt: time,
  endedAt: time.nullable(),
});
export type Deployment = z.infer<typeof deploymentSchema>;

/** One Environment, as the Floor shows it (FR-447). */
export const environmentStatusSchema = z.object({
  kind: z.enum(environmentKinds),
  name: z.string(),
  /** The last that succeeded there: what is live. */
  live: deploymentSchema.nullable(),
  active: deploymentSchema.nullable(),
  waiting: deploymentSchema.nullable(),
  /** The last that ended, however it did. */
  latest: deploymentSchema.nullable(),
  /** Merged pull requests that are not live there yet; null until known. */
  notLive: z.number().int().nonnegative().nullable(),
});
export type EnvironmentStatus = z.infer<typeof environmentStatusSchema>;

/** `GET /api/floors/:floorId/deployments`. */
export const floorDeploymentsSchema = z.object({
  /** Whether the Floor deploys at all: nothing is shown when it does not. */
  configured: z.boolean(),
  environments: z.array(environmentStatusSchema),
  /** The commit **Deploy** is offered for, and what it brings (FR-439). */
  ready: z
    .object({
      commitSha: commitShaSchema,
      pullRequests: z.array(deployedPullRequestSchema),
    })
    .nullable(),
  /** Why production cannot be deployed now; null while it can. */
  notReady: z.string().nullable(),
  /** Offered after a failed production Deployment (FR-445). */
  rollback: z
    .object({
      deploymentId: z.string(),
      commitSha: commitShaSchema,
      pullRequests: z.array(deployedPullRequestSchema),
    })
    .nullable(),
  /** A rollback the Owner has not said they saw (FR-446). */
  rolledBack: deploymentSchema.nullable(),
  /** The latest, newest first. */
  recent: z.array(deploymentSchema),
  /** Why GitHub could not be read; null while it can. */
  problem: z.string().nullable(),
});
export type FloorDeployments = z.infer<typeof floorDeploymentsSchema>;

/** One workflow of the default branch that can be started by hand. */
export const deploymentWorkflowSchema = z.object({
  file: z.string(),
  name: z.string(),
  /** What it lacks for the Environments chosen (FR-436), in words. */
  problems: z.array(z.string()),
});
export type DeploymentWorkflow = z.infer<typeof deploymentWorkflowSchema>;

/** `GET /api/floors/:floorId/deployments/workflows`. */
export const deploymentWorkflowsSchema = z.object({
  /**
   * Whether the connection has **Actions: read and write**; null for an
   * access token, which does not say.
   */
  permitted: z.boolean().nullable(),
  workflows: z.array(deploymentWorkflowSchema),
});
export type DeploymentWorkflows = z.infer<typeof deploymentWorkflowsSchema>;

/** `POST /api/floors/:floorId/deployments`: the commit the Owner was shown. */
export const deployRequestSchema = z.strictObject({
  commitSha: commitShaSchema,
});
/** `POST /api/floors/:floorId/deployments/:id/roll-back`. */
export const rollBackRequestSchema = deployRequestSchema;

/** `GET /api/floors/:floorId/deployments/merged`: newest merge first. */
export const mergedIssuesSchema = z.object({
  issues: z.array(
    z.object({
      issue: z.number().int().positive(),
      pullRequests: z.array(z.number().int().positive()),
      /** Each Environment, and whether all of them are live there. */
      environments: z.array(
        z.object({
          kind: z.enum(environmentKinds),
          name: z.string(),
          live: z.boolean(),
        }),
      ),
    }),
  ),
});
export type MergedIssues = z.infer<typeof mergedIssuesSchema>;

/** The actions of a Deployment's Notices. */
export const deploymentActions = {
  deploy: "deployment_deploy",
  rollBack: "deployment_roll_back",
  /** The Owner has seen that production was rolled back, and why. */
  seen: "deployment_rollback_seen",
} as const;

export const deploymentErrorCodes = {
  notConfigured: "deployments_not_configured",
  notFound: "deployment_not_found",
  /** The commit shown is not one production may have, or no longer. */
  notReady: "deployment_not_ready",
  /** One is under way in the Environment. */
  underWay: "deployment_under_way",
  githubFailed: "deployment_github_failed",
} as const;
export type DeploymentErrorCode =
  (typeof deploymentErrorCodes)[keyof typeof deploymentErrorCodes];
