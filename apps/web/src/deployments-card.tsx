import {
  deploymentSettingsSchema,
  deploymentWorkflowsSchema,
  type DeploymentSettings,
  type Floor,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { LoadingMessage } from "@/components/ui/spinner.tsx";

import { getJson } from "./api.ts";
import { DeploymentsPanel, useLiveDeployments } from "./deployments.tsx";
import { useFloorAction } from "./owner-action.ts";

// A Floor's Deployments in its settings (Deployments PRD, FR-435 to
// FR-437): the workflow to start and the Environments' names, checked on
// the default branch before they are saved, and the permission it needs.

const workflowsQuery = (
  floorId: string,
  names: Pick<DeploymentSettings, "production" | "staging">,
) =>
  queryOptions({
    queryKey: ["floors", floorId, "deployment-workflows", names],
    queryFn: () =>
      getJson(
        `/api/floors/${encodeURIComponent(floorId)}/deployments/workflows?${new URLSearchParams(
          {
            production: names.production,
            ...(names.staging === null ? {} : { staging: names.staging }),
          },
        ).toString()}`,
        deploymentWorkflowsSchema,
      ),
    placeholderData: (before) => before,
  });

export function DeploymentsCard({ floor }: { floor: Floor }) {
  const id = useId();
  const queryClient = useQueryClient();
  const kept = floor.deployments;
  const [workflow, setWorkflow] = useState(kept?.workflow ?? "");
  const [production, setProduction] = useState(
    kept?.production ?? "production",
  );
  const [staging, setStaging] = useState(
    kept === null ? "staging" : (kept.staging ?? ""),
  );
  const [saved, setSaved] = useState(false);
  const { busy, problem, ready, run, save } = useFloorAction(floor.id);
  const archived = floor.archivedAt !== null;
  const chosen = deploymentSettingsSchema.safeParse({
    // Its names are checked before a workflow is chosen.
    workflow: workflow === "" ? "none.yml" : workflow,
    production,
    staging: staging.trim() === "" ? null : staging,
  });
  const names =
    chosen.success && chosen.data !== null
      ? chosen.data
      : { production: "production", staging: null };
  const { data, error } = useQuery({
    ...workflowsQuery(floor.id, names),
    enabled: !archived,
  });
  useLiveDeployments(floor.id);
  const problems = data?.workflows.find(({ file }) => file === workflow);

  const change = async (deployments: DeploymentSettings | null) => {
    setSaved(false);
    setSaved(
      await run(deployments === null ? "off" : "save", async () => {
        await save({ deployments });
        await queryClient.invalidateQueries({
          queryKey: ["floors", floor.id, "deployments"],
        });
      }),
    );
  };

  return (
    <Card id="deployments">
      <CardHeader>
        <CardTitle>
          <h2>Deployments</h2>
        </CardTitle>
        <CardDescription>
          AI Office starts a GitHub Actions workflow you already have. Staging
          follows each merge. Production waits for you, every time. Your
          deployment credentials stay in GitHub.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {data?.permitted === false && (
          <p role="alert" className="text-sm text-destructive">
            The GitHub App lacks “Actions: Read and write”. To deploy, give it
            that on GitHub and accept the change. Everything else works without
            it.
          </p>
        )}
        {data?.permitted === null && (
          <p className="text-sm text-muted-foreground">
            An access token does not say what it may do. To deploy, it needs
            “Actions: Read and write”.
          </p>
        )}
        {error !== null && (
          <p role="alert" className="text-sm text-destructive">
            The repository&apos;s workflows could not be read: {error.message}
          </p>
        )}
        {data === undefined && error === null && !archived && (
          <LoadingMessage>Reading the workflows…</LoadingMessage>
        )}
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (chosen.success && workflow !== "") {
              void change(chosen.data);
            }
          }}
        >
          <fieldset
            disabled={archived || busy !== undefined || !ready}
            className="space-y-4"
          >
            <legend className="sr-only">How this Floor deploys</legend>
            <div className="space-y-1">
              <Label htmlFor={`${id}-workflow`}>Workflow</Label>
              <select
                id={`${id}-workflow`}
                className="h-9 w-full max-w-md rounded-md border bg-background px-3 text-sm"
                value={workflow}
                onChange={(event) => {
                  setWorkflow(event.target.value);
                  setSaved(false);
                }}
              >
                <option value="">Choose a workflow</option>
                {workflow !== "" && problems === undefined && (
                  <option value={workflow}>{workflow}</option>
                )}
                {data?.workflows.map(({ file, name }) => (
                  <option key={file} value={file}>
                    {name === file ? file : `${name} (${file})`}
                  </option>
                ))}
              </select>
              {data?.workflows.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No workflow on {floor.defaultBranch} can be started by hand:
                  it needs “workflow_dispatch”.
                </p>
              )}
              {data !== undefined &&
                workflow !== "" &&
                problems === undefined && (
                  <p role="alert" className="text-sm text-destructive">
                    {workflow} is not on {floor.defaultBranch}, or cannot be
                    started by hand.
                  </p>
                )}
            </div>
            <div className="grid max-w-md gap-4 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor={`${id}-production`}>
                  Production&apos;s name
                </Label>
                <Input
                  id={`${id}-production`}
                  value={production}
                  onChange={(event) => {
                    setProduction(event.target.value);
                    setSaved(false);
                  }}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-staging`}>
                  Staging&apos;s name (optional)
                </Label>
                <Input
                  id={`${id}-staging`}
                  value={staging}
                  onChange={(event) => {
                    setStaging(event.target.value);
                    setSaved(false);
                  }}
                />
              </div>
            </div>
            {!chosen.success && (
              <p role="alert" className="text-sm text-destructive">
                {chosen.error.issues.map(({ message }) => message).join(" ")}
              </p>
            )}
            {problems !== undefined && problems.problems.length > 0 && (
              <div className="space-y-1 text-sm">
                <p className="font-medium">
                  {problems.file} is not ready to deploy with:
                </p>
                <ul
                  aria-label="What the workflow lacks"
                  className="list-disc pl-5"
                >
                  {problems.problems.map((text) => (
                    <li key={text}>{text}</li>
                  ))}
                </ul>
              </div>
            )}
            {problems?.problems.length === 0 && (
              <p className="text-sm text-muted-foreground">
                It takes what AI Office gives it. Check that it deploys the
                commit it is given: AI Office cannot see that.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                disabled={
                  workflow === "" ||
                  !chosen.success ||
                  problems?.problems.length !== 0
                }
              >
                {busy === "save" ? "Saving…" : "Save"}
              </Button>
              {kept !== null && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setWorkflow("");
                    void change(null);
                  }}
                >
                  Stop deploying
                </Button>
              )}
            </div>
          </fieldset>
        </form>
        {problem !== undefined && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        <p role="status" className="text-sm text-muted-foreground">
          {saved &&
            (kept === null
              ? "Saved. Nothing is deployed from this Floor."
              : "Saved.")}
        </p>
        {kept !== null && !archived && <DeploymentsPanel floorId={floor.id} />}
      </CardContent>
    </Card>
  );
}
