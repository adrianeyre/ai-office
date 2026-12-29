import {
  coderTrialsSchema,
  defaultCoderTrialTokens,
  fairTrialIssues,
  issueSizes,
  maxCoderTrialTokens,
  maxSetupInstructions,
  maxTrialIssues,
  minCoderTrialTokens,
  minTrialIssues,
  trialAttemptDetailSchema,
  type CoderTrial,
  type CoderTrials,
  type CoderTrialStatus,
  type Floor,
  type IssueSize,
  type Setup,
  type SetupResult,
  type TrialAttempt,
  type TrialIssue,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type SyntheticEvent } from "react";

import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { Select } from "@/components/ui/select.tsx";
import { TableFrame } from "@/components/ui/table-frame.tsx";

import { getJson, postJson, readApiError, sendDelete } from "./api.ts";
import { floorQuery } from "./floors.ts";
import { formatTotal, useMoney } from "./money.ts";
import { sessionQuery } from "./session.ts";

// A Floor's Coder Trials in its settings (Coder Trials PRD, FR-463 to
// FR-474): the finished issues that qualify, starting a trial of two or
// three Set-ups over them, what each passed, and each attempt's diff and
// test output. Only "Use this Set-up", confirmed, changes the live Agent.

const floorPath = (floorId: string) =>
  `/api/floors/${encodeURIComponent(floorId)}/coder-trials`;

const coderTrialsQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "coder-trials"],
    queryFn: () => getJson(floorPath(floorId), coderTrialsSchema),
    // While it looks for issues or a trial runs, how far it is.
    refetchInterval: ({ state }) =>
      state.data?.check.running === true ||
      state.data?.trials.some(({ status }) => status === "running") === true
        ? 5000
        : false,
  });

/** Sends a change; its problem in words, or nothing when it was made. */
async function problemOf(
  send: () => Promise<Response>,
): Promise<string | undefined> {
  try {
    const response = await send();
    if (response.ok) {
      return undefined;
    }
    const { problems, message } = await readApiError(response);
    return problems?.join(" ") ?? message ?? "AI Office could not do that.";
  } catch (failure) {
    return failure instanceof Error ? failure.message : String(failure);
  }
}

const Problem = ({ text }: { readonly text: string | undefined }) =>
  text === undefined || text === "" ? null : (
    <p role="alert" className="text-sm text-destructive">
      {text}
    </p>
  );

const wholeNumber = (text: string): number =>
  /^\d+$/.test(text.trim()) ? Number(text) : Number.NaN;

const issuesText = (count: number): string =>
  `${String(count)} ${count === 1 ? "issue" : "issues"}`;
const sizeText = (size: IssueSize | null): string =>
  size === null
    ? "No Size"
    : `${size.slice(0, 1).toUpperCase()}${size.slice(1)}`;
const timeText = (milliseconds: number): string => {
  const minutes = Math.round(milliseconds / 60_000);
  return minutes < 1
    ? "Under a minute"
    : minutes < 60
      ? `${String(minutes)} min`
      : `${String(Math.floor(minutes / 60))} h ${String(minutes % 60)} min`;
};
/** A Set-up's name in a trial: the live Agent's, or by its number. */
const nameOf = (setup: number): string =>
  setup === 0 ? "Live Agent" : `Set-up ${String(setup + 1)}`;
const onOrOff = (on: boolean): string => (on ? "on" : "off");
/** Whether a trial's Set-ups differ in Brief Output (its PRD, FR-787). */
const differsInBrief = ({ setups }: Pick<CoderTrial, "setups">): boolean =>
  new Set(setups.map(({ briefOutput }) => briefOutput)).size > 1;

interface Changing {
  readonly floorId: string;
  readonly csrfToken: string | undefined;
  /** Reads the card's data again. */
  readonly onChanged: () => Promise<void>;
}

function Issues({
  data,
  chosen,
  onChosen,
  floorId,
  csrfToken,
  archived,
  onChanged,
}: Changing & {
  readonly data: CoderTrials;
  readonly chosen: readonly number[];
  readonly onChosen: (issues: readonly number[]) => void;
  readonly archived: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { check } = data;
  const qualify = data.issues.filter(({ qualifies }) => qualifies);
  const others = data.issues.filter(({ qualifies }) => !qualifies);
  const look = async () => {
    setPending(true);
    setProblem(
      await problemOf(() =>
        postJson(`${floorPath(floorId)}/check`, {}, csrfToken),
      ),
    );
    await onChanged();
    setPending(false);
  };
  const link = (issue: TrialIssue) => (
    <>
      <a
        href={issue.url}
        target="_blank"
        rel="noreferrer"
        className="underline"
      >
        #{issue.issue}
      </a>{" "}
      <bdi>{issue.title}</bdi>
    </>
  );
  return (
    <section aria-labelledby="trial-issues-heading" className="space-y-3">
      <h3 id="trial-issues-heading" className="font-medium">
        Finished issues
      </h3>
      <p className="text-sm text-muted-foreground">
        An issue qualifies when one pull request of its own added tests that
        fail where its work began and pass on what was merged. Finding them runs
        this Floor&apos;s tests many times, and uses no tokens.
      </p>
      {!archived && data.unavailable === "" && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            pending={pending || check.running}
            onClick={() => void look()}
          >
            {check.running
              ? "Looking…"
              : data.issues.length === 0
                ? "Find issues that qualify"
                : "Look again"}
          </Button>
          <p role="status" className="text-sm text-muted-foreground">
            {check.running &&
              check.total > 0 &&
              `${String(check.checked)} of up to ${String(check.total)} looked at.`}
          </p>
        </div>
      )}
      <Problem text={problem ?? check.problem} />
      {qualify.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">
            {chosen.length} of {issuesText(qualify.length)} chosen
          </legend>
          <ul className="max-h-80 divide-y overflow-y-auto rounded-lg border">
            {qualify.map((issue) => (
              <li
                key={issue.issue}
                className="item-row flex items-start gap-3 p-3"
              >
                <input
                  id={`trial-issue-${String(issue.issue)}`}
                  type="checkbox"
                  className="mt-1"
                  aria-label={`Use #${String(issue.issue)}`}
                  checked={chosen.includes(issue.issue)}
                  disabled={
                    archived ||
                    (!chosen.includes(issue.issue) &&
                      chosen.length >= maxTrialIssues)
                  }
                  onChange={(event) => {
                    onChosen(
                      event.target.checked
                        ? [...chosen, issue.issue]
                        : chosen.filter((each) => each !== issue.issue),
                    );
                  }}
                />
                <p className="min-w-0 flex-1 text-sm break-words">
                  {link(issue)}
                </p>
                <Badge>{sizeText(issue.size)}</Badge>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
      {others.length > 0 && (
        <details open={qualify.length < minTrialIssues}>
          <summary className="cursor-pointer text-sm">
            {issuesText(others.length)} that{" "}
            {others.length === 1 ? "does" : "do"} not qualify
          </summary>
          <ul className="mt-2 max-h-80 divide-y overflow-y-auto rounded-lg border">
            {others.map((issue) => (
              <li key={issue.issue} className="item-row space-y-1 p-3 text-sm">
                <p className="break-words">{link(issue)}</p>
                <p className="break-words text-muted-foreground">
                  {issue.reason}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function SetupFields({
  legend,
  data,
  setup,
  optional,
  onChange,
}: {
  readonly legend: string;
  readonly data: CoderTrials;
  readonly setup: Setup | undefined;
  readonly optional: boolean;
  readonly onChange: (model: string, changes: Partial<Setup>) => void;
}) {
  const id = useId();
  const providers = [...new Set(data.models.map((each) => each.aiProvider))];
  const value =
    setup === undefined ? "" : `${setup.aiProvider}\n${setup.model}`;
  return (
    <fieldset className="min-w-0 space-y-3 rounded-lg border p-3">
      <legend className="px-1 text-sm font-medium">{legend}</legend>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-model`}>Model</Label>
        <Select
          id={`${id}-model`}
          required={!optional}
          value={value}
          onChange={(event) => {
            onChange(event.target.value, {});
          }}
        >
          <option value="">{optional ? "None" : "Choose a Model"}</option>
          {providers.map((aiProvider) => (
            <optgroup key={aiProvider} label={aiProvider}>
              {data.models
                .filter((each) => each.aiProvider === aiProvider)
                .map(({ model }) => (
                  <option key={model} value={`${aiProvider}\n${model}`}>
                    {model}
                  </option>
                ))}
            </optgroup>
          ))}
        </Select>
      </div>
      {setup !== undefined && (
        <>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-instructions`}>Instructions</Label>
            <textarea
              id={`${id}-instructions`}
              className="min-h-24 w-full rounded-md border bg-background px-3 py-2 text-sm"
              maxLength={maxSetupInstructions}
              value={setup.instructions}
              onChange={(event) => {
                onChange(value, { instructions: event.target.value });
              }}
            />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={setup.briefOutput ?? false}
              onChange={(event) => {
                onChange(value, { briefOutput: event.target.checked });
              }}
            />
            Brief Output
          </label>
          {data.skills.length > 0 && (
            <details>
              <summary className="cursor-pointer text-sm">
                Skills:{" "}
                {setup.skills === null
                  ? "all"
                  : `${String(setup.skills.length)} of ${String(data.skills.length)}`}
              </summary>
              <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto">
                {data.skills.map((skill) => (
                  <li key={skill}>
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={setup.skills?.includes(skill) ?? true}
                        onChange={(event) => {
                          const kept = setup.skills ?? data.skills;
                          const next = event.target.checked
                            ? [...kept, skill]
                            : kept.filter((each) => each !== skill);
                          onChange(value, {
                            skills: data.skills.every((each) =>
                              next.includes(each),
                            )
                              ? null
                              : next,
                          });
                        }}
                      />
                      {skill}
                    </label>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </fieldset>
  );
}

function StartTrial({
  data,
  chosen,
  floorId,
  csrfToken,
  onChanged,
}: Changing & {
  readonly data: CoderTrials;
  readonly chosen: readonly number[];
}) {
  const id = useId();
  const [agentId, setAgentId] = useState(data.coders[0]?.id ?? "");
  const [setups, setSetups] = useState<readonly (Setup | undefined)[]>([
    undefined,
    undefined,
  ]);
  const [tokens, setTokens] = useState(String(defaultCoderTrialTokens));
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const live = data.coders.find((coder) => coder.id === agentId)?.setup;
  const running = data.trials.some(({ status }) => status === "running");
  const given = setups.filter((setup) => setup !== undefined);

  const start = async (event: SyntheticEvent) => {
    event.preventDefault();
    setPending(true);
    setProblem(
      await problemOf(() =>
        postJson(
          floorPath(floorId),
          {
            agentId,
            setups: given,
            issues: chosen,
            tokenLimit: wholeNumber(tokens),
          },
          csrfToken,
        ),
      ),
    );
    await onChanged();
    setPending(false);
  };

  if (live === undefined) {
    return (
      <p className="text-sm">
        This Floor has no coder whose Model is known, so there is nothing to
        compare with.
      </p>
    );
  }
  return (
    <form
      aria-label="Start a Coder Trial"
      onSubmit={(event) => void start(event)}
      className="space-y-3 rounded-lg border p-3"
    >
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-agent`}>Coder</Label>
        <Select
          id={`${id}-agent`}
          value={agentId}
          onChange={(event) => {
            setAgentId(event.target.value);
          }}
        >
          {data.coders.map((coder) => (
            <option key={coder.id} value={coder.id}>
              {coder.name}
            </option>
          ))}
        </Select>
        <p className="text-sm text-muted-foreground">
          Its own Set-up always takes part: {live.model}, with its instructions
          and Skills as they are now, and Brief Output{" "}
          {onOrOff(live.briefOutput ?? false)} as this Floor has it.
        </p>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {setups.map((setup, at) => (
          <SetupFields
            key={at}
            legend={`${nameOf(at + 1)}${at === 0 ? "" : " (optional)"}`}
            data={data}
            setup={setup}
            optional={at > 0}
            onChange={(model, changes) => {
              const [aiProvider = "", name = ""] = model.split("\n");
              setSetups(
                setups.with(
                  at,
                  model === ""
                    ? undefined
                    : {
                        ...(setup ?? live),
                        ...changes,
                        aiProvider,
                        model: name,
                      },
                ),
              );
            }}
          />
        ))}
      </div>
      <div className="max-w-60 space-y-1.5">
        <Label htmlFor={`${id}-tokens`}>Token limit</Label>
        <Input
          id={`${id}-tokens`}
          type="number"
          required
          min={minCoderTrialTokens}
          max={maxCoderTrialTokens}
          step={1}
          aria-describedby={`${id}-tokens-hint`}
          value={tokens}
          onChange={(event) => {
            setTokens(event.target.value);
          }}
        />
      </div>
      <p id={`${id}-tokens-hint`} className="text-sm text-muted-foreground">
        For all the Set-ups together:{" "}
        {defaultCoderTrialTokens.toLocaleString("en-GB")} unless you change it.
        The trial stops when what is left should not cover the next issue, and
        compares those it finished. Token Caps and Spend Caps apply too.
      </p>
      {chosen.length < minTrialIssues ? (
        <p className="text-sm">
          A trial needs at least {minTrialIssues} issues that qualify:{" "}
          {chosen.length} chosen.
        </p>
      ) : (
        chosen.length < fairTrialIssues && (
          <p className="text-sm">
            With fewer than {fairTrialIssues} issues, the results will be marked
            as too few to compare.
          </p>
        )
      )}
      <Problem text={problem} />
      <Button
        type="submit"
        pending={pending}
        disabled={
          running || chosen.length < minTrialIssues || given.length === 0
        }
      >
        {running ? "A trial is running" : "Start trial"}
      </Button>
    </form>
  );
}

const statuses: Record<
  CoderTrialStatus,
  readonly [
    text: string,
    tone: "neutral" | "info" | "success" | "warning" | "danger",
  ]
> = {
  running: ["Running", "info"],
  finished: ["Finished", "success"],
  out_of_tokens: ["Token limit reached", "warning"],
  capped: ["Stopped at a cap", "warning"],
  stopped: ["Stopped", "neutral"],
  interrupted: ["Cut short by a restart", "warning"],
  failed: ["Failed", "danger"],
};

/** "9 of 12", and what it is once unfair failures count. */
const Passed = ({
  passed,
  passedWithUnfair,
  issues,
}: Pick<SetupResult, "passed" | "passedWithUnfair" | "issues">) => (
  <>
    {passed} of {issues}
    {passedWithUnfair > passed && (
      <span className="block text-muted-foreground">
        {passedWithUnfair} without unfair failures
      </span>
    )}
  </>
);

function AttemptDialog({
  url,
  attempt,
  onClose,
}: {
  readonly url: string;
  readonly attempt: TrialAttempt;
  readonly onClose: () => void;
}) {
  const { data, error } = useQuery({
    queryKey: ["coder-trial-attempt", url],
    queryFn: () => getJson(url, trialAttemptDetailSchema),
  });
  const name = `#${String(attempt.issue)}, ${nameOf(attempt.setup)}`;
  return (
    <Dialog
      open
      onClose={onClose}
      title={name}
      closeLabel="Close the attempt"
      className="max-w-4xl"
    >
      <div className="space-y-4 text-sm">
        {error !== null && <Problem text="It could not be loaded." />}
        {data !== undefined && (
          <>
            <h3 className="font-medium">What it changed</h3>
            <pre className="overflow-x-auto rounded-lg bg-muted p-3">
              {data.diff === "" ? "Nothing." : data.diff}
            </pre>
            <h3 className="font-medium">What the tests said</h3>
            <pre className="overflow-x-auto rounded-lg bg-muted p-3">
              {data.output === "" ? "Nothing." : data.output}
            </pre>
          </>
        )}
      </div>
    </Dialog>
  );
}

function UseDialog({
  trial,
  setup,
  briefOutput,
  pending,
  onClose,
  onUse,
}: {
  readonly trial: CoderTrial;
  readonly setup: number;
  /** Whether the Floor has Brief Output on now. */
  readonly briefOutput: boolean;
  readonly pending: boolean;
  readonly onClose: () => void;
  readonly onUse: (sizes: readonly IssueSize[] | null) => void;
}) {
  const [every, setEvery] = useState(true);
  const [sizes, setSizes] = useState<readonly IssueSize[]>(["small"]);
  const chosen = trial.setups[setup];
  const briefChanges =
    chosen?.briefOutput !== undefined && chosen.briefOutput !== briefOutput;
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Use ${nameOf(setup)}?`}
      closeLabel="Keep the live Agent as it is"
      footer={
        <Button
          type="button"
          pending={pending}
          disabled={!every && sizes.length === 0}
          onClick={() => {
            onUse(every ? null : sizes);
          }}
        >
          Use this Set-up
        </Button>
      }
    >
      <div className="space-y-3 text-sm">
        <p>
          {trial.agentName} works with {chosen?.model}, and this Set-up&apos;s
          instructions and Skills, from its next task. You can put it back.
        </p>
        {briefChanges && (
          <p>
            It also turns Brief Output {onOrOff(chosen.briefOutput ?? false)}{" "}
            for all of this Floor&apos;s Agents, so it is for every issue.
          </p>
        )}
        <fieldset className="space-y-2">
          <legend className="font-medium">For</legend>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="use-for"
              checked={every}
              onChange={() => {
                setEvery(true);
              }}
            />
            Every issue
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="use-for"
              disabled={briefChanges}
              checked={!every}
              onChange={() => {
                setEvery(false);
              }}
            />
            Issues of these Sizes only
          </label>
          {!every && (
            <div className="flex flex-wrap gap-4 pl-6">
              {issueSizes.map((size) => (
                <label key={size} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={sizes.includes(size)}
                    onChange={(event) => {
                      setSizes(
                        event.target.checked
                          ? [...sizes, size]
                          : sizes.filter((each) => each !== size),
                      );
                    }}
                  />
                  {sizeText(size)}
                </label>
              ))}
            </div>
          )}
        </fieldset>
      </div>
    </Dialog>
  );
}

function Attempts({
  trial,
  url,
  pending,
  onUnfair,
}: {
  readonly trial: CoderTrial;
  readonly url: string;
  readonly pending: boolean;
  readonly onUnfair: (attempt: TrialAttempt) => void;
}) {
  const [open, setOpen] = useState<TrialAttempt>();
  return (
    <details>
      <summary className="cursor-pointer">
        Each attempt ({trial.attempts.length})
      </summary>
      <ul
        aria-label="Attempts"
        className="mt-2 max-h-96 divide-y overflow-y-auto rounded-lg border"
      >
        {trial.attempts.map((attempt) => {
          const name = `#${String(attempt.issue)}, ${nameOf(attempt.setup)}`;
          return (
            <li
              key={`${String(attempt.issue)}-${String(attempt.setup)}`}
              className="item-row flex flex-wrap items-center gap-2 p-3"
            >
              <p className="min-w-40 flex-1 break-words">
                #{attempt.issue} <bdi>{attempt.title}</bdi>
                <span className="block text-muted-foreground">
                  {nameOf(attempt.setup)}
                </span>
              </p>
              <Badge
                tone={
                  attempt.passed
                    ? "success"
                    : attempt.unfair
                      ? "warning"
                      : "danger"
                }
              >
                {attempt.passed
                  ? "Passed"
                  : attempt.unfair
                    ? "Unfairly failed"
                    : "Failed"}
              </Badge>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={`Read ${name}`}
                onClick={() => {
                  setOpen(attempt);
                }}
              >
                Read
              </Button>
              {!attempt.passed && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  aria-label={`${attempt.unfair ? "Count" : "Mark"} ${name} as ${attempt.unfair ? "a fair" : "an unfair"} failure`}
                  onClick={() => {
                    onUnfair(attempt);
                  }}
                >
                  {attempt.unfair ? "It was fair" : "Mark unfair"}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {open !== undefined && (
        <AttemptDialog
          url={`${url}/attempts/${String(open.issue)}/${String(open.setup)}`}
          attempt={open}
          onClose={() => {
            setOpen(undefined);
          }}
        />
      )}
    </details>
  );
}

function Trial({
  trial,
  briefOutput,
  floorId,
  csrfToken,
  archived,
  onChanged,
}: Changing & {
  readonly trial: CoderTrial;
  readonly briefOutput: boolean;
  readonly archived: boolean;
}) {
  const money = useMoney();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [using, setUsing] = useState<number>();
  const [status, tone] = statuses[trial.status];
  const running = trial.status === "running";
  const url = `${floorPath(floorId)}/${String(trial.id)}`;
  const at = new Date(trial.startedAt).toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const { use } = trial;
  const inUse = use !== null && use.putBackAt === null ? use : undefined;

  const change = async (send: () => Promise<Response>) => {
    setPending(true);
    setProblem(await problemOf(send));
    await onChanged();
    setPending(false);
  };

  return (
    <li>
      <article
        aria-label={`Trial of ${at}`}
        className="item-row space-y-3 rounded-lg border p-3 text-sm"
      >
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="font-medium">
            {trial.agentName}, {at}
          </h4>
          <Badge tone={tone}>{status}</Badge>
          {!running && trial.tooFew && (
            <Badge tone="warning">Too few to compare</Badge>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="ml-auto"
            pending={pending}
            aria-label={`${running ? "Stop" : "Delete"} the trial of ${at}`}
            onClick={() =>
              void change(() =>
                running
                  ? postJson(`${url}/stop`, {}, csrfToken)
                  : sendDelete(url, csrfToken),
              )
            }
          >
            {running ? "Stop" : "Delete"}
          </Button>
        </div>
        {trial.reason !== "" && <p className="break-words">{trial.reason}</p>}
        <p className="text-muted-foreground">
          {trial.compared} of {issuesText(trial.issues.length)} compared.{" "}
          {trial.tokensUsed.toLocaleString("en-GB")} of{" "}
          {trial.tokenLimit.toLocaleString("en-GB")} tokens used.
          {!running &&
            trial.tooFew &&
            ` A fair comparison needs at least ${String(fairTrialIssues)} issues.`}
        </p>
        <Problem text={problem} />
        <TableFrame label={`Results of ${at}, scrollable`}>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left">
                {[
                  "Set-up",
                  "Passed",
                  ...issueSizes.map(sizeText),
                  "Tokens",
                  "Est. cost",
                  "Time",
                ].map((name) => (
                  <th key={name} scope="col" className="px-2 py-2">
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {trial.results.map((result) => (
                <tr key={result.setup} className="border-b align-top">
                  <th scope="row" className="px-2 py-2 text-left font-medium">
                    {nameOf(result.setup)}
                    <span className="block font-normal text-muted-foreground">
                      {trial.setups[result.setup]?.model}
                      {differsInBrief(trial) &&
                        `, Brief Output ${onOrOff(trial.setups[result.setup]?.briefOutput ?? false)}`}
                    </span>
                  </th>
                  <td className="px-2 py-2 tabular-nums">
                    <Passed {...result} />
                  </td>
                  {issueSizes.map((size) => {
                    const own = result.bySize.find(
                      (each) => each.size === size,
                    );
                    return (
                      <td key={size} className="px-2 py-2 tabular-nums">
                        {own === undefined ? "None" : <Passed {...own} />}
                      </td>
                    );
                  })}
                  <td className="px-2 py-2 tabular-nums">
                    {result.tokens.toLocaleString("en-GB")}
                  </td>
                  <td className="px-2 py-2 tabular-nums">
                    {result.cost === null
                      ? "No price"
                      : formatTotal(result.cost, money)}
                  </td>
                  <td className="px-2 py-2 tabular-nums">
                    {timeText(result.milliseconds)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableFrame>
        <p className="text-muted-foreground">
          An attempt cannot use the web or MCP Servers, so work that needs them
          does worse here than it would live.
        </p>
        {trial.setups.map((setup, index) => (
          <details key={index}>
            <summary className="cursor-pointer">
              What {nameOf(index)} was
            </summary>
            <dl className="mt-2 space-y-2 rounded-lg bg-muted p-3">
              <div>
                <dt className="font-medium">Model</dt>
                <dd>
                  {setup.model} ({setup.aiProvider})
                </dd>
              </div>
              <div>
                <dt className="font-medium">Instructions</dt>
                <dd className="break-words whitespace-pre-wrap">
                  {setup.instructions === "" ? "None" : setup.instructions}
                </dd>
              </div>
              <div>
                <dt className="font-medium">Brief Output</dt>
                <dd>
                  {setup.briefOutput === undefined
                    ? "As the Floor had it"
                    : setup.briefOutput
                      ? "On"
                      : "Off"}
                </dd>
              </div>
              <div>
                <dt className="font-medium">Skills</dt>
                <dd>
                  {setup.skills === null
                    ? "All its Role has"
                    : setup.skills.length === 0
                      ? "None"
                      : setup.skills.join(", ")}
                </dd>
              </div>
            </dl>
          </details>
        ))}
        {trial.leftOut.length > 0 && (
          <details>
            <summary className="cursor-pointer">
              Left out for every Set-up ({trial.leftOut.length})
            </summary>
            <ul className="mt-2 space-y-1">
              {trial.leftOut.map(({ issue, reason }) => (
                <li key={issue} className="break-words">
                  #{issue}: {reason}
                </li>
              ))}
            </ul>
          </details>
        )}
        {trial.attempts.length > 0 && (
          <Attempts
            trial={trial}
            url={url}
            pending={pending}
            onUnfair={({ issue, setup, unfair }) =>
              void change(() =>
                postJson(
                  `${url}/unfair`,
                  { issue, setup, unfair: !unfair },
                  csrfToken,
                ),
              )
            }
          />
        )}
        {inUse !== undefined && (
          <div className="flex flex-wrap items-center gap-3">
            <p>
              {trial.agentName} was given {nameOf(inUse.setup)}
              {inUse.sizes === null
                ? "."
                : ` for ${inUse.sizes.join(" and ")} issues.`}
            </p>
            {!archived && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                pending={pending}
                onClick={() =>
                  void change(() => postJson(`${url}/put-back`, {}, csrfToken))
                }
              >
                Put back
              </Button>
            )}
          </div>
        )}
        {!running && !archived && inUse === undefined && trial.compared > 0 && (
          <div className="flex flex-wrap gap-2">
            {trial.setups.slice(1).map((_, index) => (
              <Button
                key={index}
                type="button"
                size="sm"
                variant="outline"
                aria-label={`Use ${nameOf(index + 1)}`}
                onClick={() => {
                  setUsing(index + 1);
                }}
              >
                Use {nameOf(index + 1)}
              </Button>
            ))}
          </div>
        )}
        {using !== undefined && (
          <UseDialog
            trial={trial}
            setup={using}
            briefOutput={briefOutput}
            pending={pending}
            onClose={() => {
              setUsing(undefined);
            }}
            onUse={(sizes) =>
              void change(() =>
                postJson(`${url}/use`, { setup: using, sizes }, csrfToken),
              ).then(() => {
                setUsing(undefined);
              })
            }
          />
        )}
      </article>
    </li>
  );
}

function Trials({
  data,
  briefOutput,
  archived,
  ...changing
}: Changing & {
  readonly data: CoderTrials;
  readonly briefOutput: boolean;
  readonly archived: boolean;
}) {
  /** What the Owner chose, in place of AI Office's suggestion. */
  const [picked, setPicked] = useState<readonly number[]>();
  const chosen = (picked ?? data.suggested).filter((issue) =>
    data.issues.some((each) => each.issue === issue && each.qualifies),
  );
  return (
    <>
      {data.unavailable !== "" && <p className="text-sm">{data.unavailable}</p>}
      <Issues
        {...changing}
        data={data}
        archived={archived}
        chosen={chosen}
        onChosen={setPicked}
      />
      <section aria-labelledby="coder-trials-heading" className="space-y-3">
        <h3 id="coder-trials-heading" className="font-medium">
          Trials
        </h3>
        {!archived && data.unavailable === "" && data.issues.length > 0 && (
          <StartTrial {...changing} data={data} chosen={chosen} />
        )}
        {data.trials.length === 0 && (
          <p className="text-sm text-muted-foreground">None yet.</p>
        )}
        {data.trials.length > 0 && (
          <ul aria-label="Coder Trials" className="space-y-3">
            {data.trials.map((trial) => (
              <Trial
                key={trial.id}
                {...changing}
                trial={trial}
                briefOutput={briefOutput}
                archived={archived}
              />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export function CoderTrialsCard({ floor }: { readonly floor: Floor }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const { data, error } = useQuery(coderTrialsQuery(floor.id));
  return (
    <Card id="coder-trials">
      <CardHeader>
        <CardTitle>
          <h2>Coder trials</h2>
        </CardTitle>
        <CardDescription>
          Try another Model, instructions or Skills, or Brief Output, for a
          coder on issues it has finished, scored by the tests that were merged.
          A trial changes nothing on GitHub, and does not count on the
          Scorecard.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {error !== null && (
          <Problem text="The Floor's Coder Trials could not be loaded." />
        )}
        {data !== undefined && (
          <Trials
            data={data}
            briefOutput={floor.briefOutput}
            archived={floor.archivedAt !== null}
            floorId={floor.id}
            csrfToken={session?.csrfToken}
            onChanged={() =>
              Promise.all([
                queryClient.invalidateQueries(coderTrialsQuery(floor.id)),
                // A Set-up may have changed the Floor's Brief Output.
                queryClient.invalidateQueries(floorQuery(floor.id)),
              ]).then(() => undefined)
            }
          />
        )}
      </CardContent>
    </Card>
  );
}
