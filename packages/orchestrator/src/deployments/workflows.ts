import type { RepositoryClient } from "@ai-office/github";
import {
  deploymentInputs,
  type DeploymentSettings,
  type DeploymentWorkflow,
} from "@ai-office/shared";
import { parse } from "yaml";

// Which of a repository's workflows can deploy it (Deployments PRD,
// FR-436): those on the default branch that `workflow_dispatch` starts, and
// what each lacks to be given a commit, an Environment and the Deployment's
// id. What it does with them cannot be read, so the guide says.

const folder = ".github/workflows";

type Mapping = Readonly<Record<string, unknown>>;
const mapping = (value: unknown): Mapping =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Mapping)
    : {};

/** Its `workflow_dispatch` inputs; undefined when it cannot be started so. */
const dispatchInputs = (workflow: Mapping): Mapping | undefined => {
  const on = workflow["on"];
  if (on === "workflow_dispatch") {
    return {};
  }
  if (Array.isArray(on)) {
    return on.includes("workflow_dispatch") ? {} : undefined;
  }
  const triggers = mapping(on);
  return "workflow_dispatch" in triggers
    ? mapping(mapping(triggers["workflow_dispatch"])["inputs"])
    : undefined;
};

const describe = {
  [deploymentInputs.commit]: "the commit to deploy",
  [deploymentInputs.environment]: "the Environment",
  [deploymentInputs.deployment]: "AI Office's id for the Deployment",
} as const;

/** What a workflow lacks, each in a sentence. */
export function workflowProblems(
  text: string,
  names: readonly string[],
): string[] | undefined {
  let workflow: Mapping;
  try {
    workflow = mapping(parse(text));
  } catch {
    return undefined;
  }
  const inputs = dispatchInputs(workflow);
  if (inputs === undefined) {
    return undefined;
  }
  const problems = Object.values(deploymentInputs)
    .filter((input) => !(input in inputs))
    .map(
      (input) =>
        `It has no input “${input}”, which is given ${describe[input]}.`,
    );
  const runName = workflow["run-name"];
  if (
    typeof runName !== "string" ||
    !new RegExp(
      String.raw`\$\{\{[^}]*\binputs\.${deploymentInputs.deployment}\b[^}]*\}\}`,
    ).test(runName)
  ) {
    problems.push(
      `Its run-name does not have \${{ inputs.${deploymentInputs.deployment} }}, by which AI Office finds its run.`,
    );
  }
  const environment = mapping(inputs[deploymentInputs.environment]);
  if (environment["type"] === "choice") {
    const choices = Array.isArray(environment["options"])
      ? environment["options"].map(String)
      : [];
    for (const name of names.filter((each) => !choices.includes(each))) {
      problems.push(
        `Its input “${deploymentInputs.environment}” does not offer “${name}”.`,
      );
    }
  }
  const ours: readonly string[] = Object.values(deploymentInputs);
  for (const [name, input] of Object.entries(inputs)) {
    const { required, default: fallback } = mapping(input);
    if (!ours.includes(name) && required === true && fallback === undefined) {
      problems.push(
        `It needs the input “${name}”, which AI Office does not give.`,
      );
    }
  }
  return problems;
}

/** The workflows that can be started by hand, by name (FR-435). */
export async function deploymentWorkflows(
  client: Pick<RepositoryClient, "listDirectory" | "getFileContent">,
  branch: string,
  settings: Pick<DeploymentSettings, "production" | "staging"> | null,
): Promise<DeploymentWorkflow[]> {
  const files = ((await client.listDirectory(folder, branch)) ?? []).filter(
    ({ name }) => /^[\w.-]+\.ya?ml$/.test(name),
  );
  const found: DeploymentWorkflow[] = [];
  for (const { name: file } of files) {
    const text = await client.getFileContent(`${folder}/${file}`, branch);
    const problems =
      text === undefined
        ? undefined
        : workflowProblems(
            text,
            settings === null
              ? []
              : [settings.staging, settings.production].filter(
                  (name) => name !== null,
                ),
          );
    if (text !== undefined && problems !== undefined) {
      const { name } = mapping(parse(text));
      found.push({
        file,
        name:
          typeof name === "string" && name.trim() !== ""
            ? name.trim().slice(0, 200)
            : file,
        problems,
      });
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}
