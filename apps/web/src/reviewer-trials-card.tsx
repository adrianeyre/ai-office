import {
  defaultTrialTokens,
  fairTrialKnownBugs,
  maxKnownBugDescription,
  maxTrialModels,
  maxTrialTokens,
  minTrialKnownBugs,
  minTrialModels,
  minTrialTokens,
  reviewerTrialsSchema,
  type ConfirmedBreak,
  type Floor,
  type KnownBug,
  type ReviewerTrial,
  type ReviewerTrials,
  type ReviewerTrialStatus,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type SyntheticEvent } from "react";

import { Badge } from "@/components/ui/badge.tsx";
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
import { Select } from "@/components/ui/select.tsx";
import { TableFrame } from "@/components/ui/table-frame.tsx";

import { getJson, postJson, readApiError, sendDelete } from "./api.ts";
import { formatTotal, useMoney } from "./money.ts";
import { sessionQuery } from "./session.ts";

// A Floor's Reviewer Trials in its settings (Reviewer trials PRD, FR-370,
// FR-371, FR-372, FR-375, FR-378): the Known Bugs the Owner adds, starting a trial of
// two to four Models over them, and what each Model caught, wrongly blocked
// and cost. The Owner decides from it; nothing here changes a Model.

const floorPath = (floorId: string) =>
  `/api/floors/${encodeURIComponent(floorId)}`;

const reviewerTrialsQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "reviewer-trials"],
    queryFn: () =>
      getJson(`${floorPath(floorId)}/reviewer-trials`, reviewerTrialsSchema),
    // While one runs, what it has compared so far.
    refetchInterval: ({ state }) =>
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
  text === undefined ? null : (
    <p role="alert" className="text-sm text-destructive">
      {text}
    </p>
  );

const wholeNumber = (text: string): number =>
  /^\d+$/.test(text.trim()) ? Number(text) : Number.NaN;

const requests = (count: number): string =>
  `${String(count)} pull ${count === 1 ? "request" : "requests"}`;
const bugsText = (count: number): string =>
  `${String(count)} Known ${count === 1 ? "Bug" : "Bugs"}`;

interface Changing {
  readonly floorId: string;
  readonly csrfToken: string | undefined;
  /** Reads the card's data again. */
  readonly onChanged: () => Promise<void>;
}

/** What a break says of its Known Bug: the Owner gives its file and line. */
const brokeText = ({ checks }: ConfirmedBreak): string =>
  `Broke the default branch: ${checks.join(", ")} failed.`.slice(
    0,
    maxKnownBugDescription,
  );

function ConfirmedBreaks({
  breaks,
  onChosen,
}: {
  readonly breaks: readonly ConfirmedBreak[];
  readonly onChosen: (chosen: ConfirmedBreak) => void;
}) {
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium">Found by Merge Watch</h4>
      <p className="text-sm text-muted-foreground">
        Pull requests that broke the default branch, whose revert you merged or
        whose fix you asked for. Use one as a Known Bug by giving the file and
        line that were wrong.
      </p>
      <ul
        aria-label="Found by Merge Watch"
        className="max-h-64 divide-y overflow-y-auto rounded-lg border"
      >
        {breaks.map((each) => (
          <li
            key={each.pullRequest}
            className="item-row flex items-start gap-3 p-3 text-sm"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <p className="break-words">
                <a
                  href={each.url}
                  target="_blank"
                  rel="noreferrer"
                  className="underline"
                >
                  #{each.pullRequest}
                </a>{" "}
                <bdi>{each.title}</bdi>
              </p>
              <p className="break-words text-muted-foreground">
                Broke {each.checks.join(", ")}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={`Use #${String(each.pullRequest)} as a Known Bug`}
              onClick={() => {
                onChosen(each);
              }}
            >
              Use
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AddKnownBug({
  floorId,
  csrfToken,
  onChanged,
  from,
}: Changing & {
  /** The break it is filled in from. */
  readonly from: ConfirmedBreak | undefined;
}) {
  const id = useId();
  const empty = { pullRequest: "", path: "", line: "", description: "" };
  const [bug, setBug] = useState(
    from === undefined
      ? empty
      : {
          ...empty,
          pullRequest: String(from.pullRequest),
          description: brokeText(from),
        },
  );
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (from !== undefined) {
      // What the Owner gives next.
      file.current?.focus();
    }
  }, [from]);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [added, setAdded] = useState(false);
  const field = (name: keyof typeof empty) => ({
    id: `${id}-${name}`,
    required: true,
    autoComplete: "off",
    value: bug[name],
    onChange: (event: { readonly target: { readonly value: string } }) => {
      setBug({ ...bug, [name]: event.target.value });
    },
  });

  const add = async (event: SyntheticEvent) => {
    event.preventDefault();
    setPending(true);
    setAdded(false);
    const failed = await problemOf(() =>
      postJson(
        `${floorPath(floorId)}/known-bugs`,
        {
          pullRequest: wholeNumber(bug.pullRequest),
          path: bug.path,
          line: wholeNumber(bug.line),
          description: bug.description,
        },
        csrfToken,
      ),
    );
    setPending(false);
    setProblem(failed);
    if (failed === undefined) {
      // The same pull request often has another.
      setBug({ ...empty, pullRequest: bug.pullRequest });
      setAdded(true);
      await onChanged();
    }
  };

  return (
    <form
      aria-label="Add a Known Bug"
      onSubmit={(event) => void add(event)}
      className="space-y-3 rounded-lg border p-3"
    >
      <div className="grid gap-3 sm:grid-cols-[8rem_1fr_6rem]">
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-pullRequest`}>Pull request</Label>
          <Input inputMode="numeric" {...field("pullRequest")} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-path`}>File</Label>
          <Input ref={file} placeholder="src/basket.ts" {...field("path")} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-line`}>Line</Label>
          <Input inputMode="numeric" {...field("line")} />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-description`}>What was wrong</Label>
        <Input
          maxLength={maxKnownBugDescription}
          aria-describedby={`${id}-hint`}
          {...field("description")}
        />
        <p id={`${id}-hint`} className="text-sm text-muted-foreground">
          The line as the pull request left it when it was reviewed. No Model is
          told any of this.
        </p>
      </div>
      <Problem text={problem} />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="outline" pending={pending}>
          {pending ? "Adding…" : "Add Known Bug"}
        </Button>
        <p role="status" className="text-sm text-muted-foreground empty:hidden">
          {added && "Added."}
        </p>
      </div>
    </form>
  );
}

function KnownBugs({
  bugs,
  breaks,
  floorId,
  csrfToken,
  archived,
  onChanged,
}: Changing & {
  readonly bugs: readonly KnownBug[];
  readonly breaks: readonly ConfirmedBreak[];
  readonly archived: boolean;
}) {
  const [problem, setProblem] = useState<string>();
  const [deleting, setDeleting] = useState<number>();
  const [chosen, setChosen] = useState<{
    readonly from: ConfirmedBreak;
    /** Each choice fills the form in afresh. */
    readonly turn: number;
  }>();

  const remove = async (id: number) => {
    setDeleting(id);
    setProblem(
      await problemOf(() =>
        sendDelete(`${floorPath(floorId)}/known-bugs/${String(id)}`, csrfToken),
      ),
    );
    await onChanged();
    setDeleting(undefined);
  };

  return (
    <section aria-labelledby="known-bugs-heading" className="space-y-3">
      <h3 id="known-bugs-heading" className="font-medium">
        Known Bugs
      </h3>
      {bugs.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          None yet. Add bugs that past pull requests are known to have had.
        </p>
      ) : (
        <ul
          aria-label="Known Bugs"
          className="max-h-96 divide-y overflow-y-auto rounded-lg border"
        >
          {bugs.map((bug) => (
            <li
              key={bug.id}
              className="item-row flex items-start gap-3 p-3 text-sm"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <p className="break-words">
                  <bdi>{bug.description}</bdi>
                </p>
                <p className="break-words text-muted-foreground">
                  <a
                    href={bug.url}
                    target="_blank"
                    rel="noreferrer"
                    className="underline"
                  >
                    #{bug.pullRequest}
                  </a>{" "}
                  at <code>{bug.headSha.slice(0, 7)}</code>
                  {!bug.reviewed && " (never reviewed by AI Office)"},{" "}
                  <code className="break-all">
                    {bug.path}:{bug.line}
                  </code>
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={`Delete the Known Bug at ${bug.path}:${String(bug.line)} on #${String(bug.pullRequest)}`}
                disabled={deleting !== undefined}
                onClick={() => void remove(bug.id)}
              >
                Delete
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Problem text={problem} />
      {!archived && breaks.length > 0 && (
        <ConfirmedBreaks
          breaks={breaks}
          onChosen={(from) => {
            setChosen({ from, turn: (chosen?.turn ?? 0) + 1 });
          }}
        />
      )}
      {!archived && (
        <AddKnownBug
          key={chosen?.turn ?? 0}
          from={chosen?.from}
          floorId={floorId}
          csrfToken={csrfToken}
          onChanged={onChanged}
        />
      )}
    </section>
  );
}

function StartTrial({
  data,
  floorId,
  csrfToken,
  onChanged,
}: Changing & { readonly data: ReviewerTrials }) {
  const id = useId();
  const [models, setModels] = useState<readonly string[]>(
    Array.from({ length: maxTrialModels }, () => ""),
  );
  const [tokens, setTokens] = useState(String(defaultTrialTokens));
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const chosen = models.filter((model) => model !== "");
  const running = data.trials.some(({ status }) => status === "running");
  const missing = minTrialKnownBugs - data.knownBugs.length;
  const providers = [...new Set(data.models.map((each) => each.aiProvider))];

  const start = async (event: SyntheticEvent) => {
    event.preventDefault();
    setPending(true);
    setProblem(
      await problemOf(() =>
        postJson(
          `${floorPath(floorId)}/reviewer-trials`,
          { models: chosen, tokenLimit: wholeNumber(tokens) },
          csrfToken,
        ),
      ),
    );
    await onChanged();
    setPending(false);
  };

  return (
    <form
      aria-label="Start a Reviewer Trial"
      onSubmit={(event) => void start(event)}
      className="space-y-3 rounded-lg border p-3"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {models.map((model, index) => (
          <div key={index} className="space-y-1.5">
            <Label htmlFor={`${id}-model-${String(index)}`}>
              Model {index + 1}
              {index >= minTrialModels && " (optional)"}
            </Label>
            <Select
              id={`${id}-model-${String(index)}`}
              required={index < minTrialModels}
              value={model}
              onChange={(event) => {
                setModels(models.with(index, event.target.value));
              }}
            >
              <option value="">
                {index < minTrialModels ? "Choose a Model" : "None"}
              </option>
              {providers.map((aiProvider) => (
                <optgroup key={aiProvider} label={aiProvider}>
                  {data.models
                    .filter((each) => each.aiProvider === aiProvider)
                    .map((each) => (
                      <option
                        key={each.model}
                        value={each.model}
                        disabled={
                          each.model !== model && chosen.includes(each.model)
                        }
                      >
                        {each.model}
                      </option>
                    ))}
                </optgroup>
              ))}
            </Select>
          </div>
        ))}
      </div>
      <div className="max-w-60 space-y-1.5">
        <Label htmlFor={`${id}-tokens`}>Token limit</Label>
        <Input
          id={`${id}-tokens`}
          type="number"
          required
          min={minTrialTokens}
          max={maxTrialTokens}
          step={1}
          aria-describedby={`${id}-tokens-hint`}
          value={tokens}
          onChange={(event) => {
            setTokens(event.target.value);
          }}
        />
      </div>
      <p id={`${id}-tokens-hint`} className="text-sm text-muted-foreground">
        For all the Models together. The trial stops when what is left would not
        cover the next pull request, and compares those it finished.
      </p>
      {missing > 0 ? (
        <p className="text-sm">
          A trial needs at least {minTrialKnownBugs} Known Bugs: add {missing}{" "}
          more.
        </p>
      ) : (
        data.knownBugs.length < fairTrialKnownBugs && (
          <p className="text-sm">
            With fewer than {fairTrialKnownBugs} Known Bugs, the results will be
            marked as too few to compare.
          </p>
        )
      )}
      <Problem text={problem} />
      <Button
        type="submit"
        pending={pending}
        disabled={missing > 0 || running || chosen.length < minTrialModels}
      >
        {running ? "A trial is running" : "Start trial"}
      </Button>
    </form>
  );
}

const statuses: Record<
  ReviewerTrialStatus,
  readonly [
    text: string,
    tone: "neutral" | "info" | "success" | "warning" | "danger",
  ]
> = {
  running: ["Running", "info"],
  finished: ["Finished", "success"],
  out_of_tokens: ["Token limit reached", "warning"],
  stopped: ["Stopped", "neutral"],
  interrupted: ["Cut short by a restart", "warning"],
  failed: ["Failed", "danger"],
};

function Trial({
  trial,
  floorId,
  csrfToken,
  onChanged,
}: Changing & { readonly trial: ReviewerTrial }) {
  const money = useMoney();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [status, tone] = statuses[trial.status];
  const running = trial.status === "running";
  const url = `${floorPath(floorId)}/reviewer-trials/${String(trial.id)}`;
  const at = new Date(trial.startedAt).toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });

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
          <h4 className="font-medium">{at}</h4>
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
          {trial.comparedPullRequests} of {requests(trial.pullRequests)}{" "}
          compared, with {bugsText(trial.comparedBugs)}.{" "}
          {trial.tokensUsed.toLocaleString("en-GB")} of{" "}
          {trial.tokenLimit.toLocaleString("en-GB")} tokens used.
          {!running &&
            trial.tooFew &&
            ` A fair comparison needs at least ${String(fairTrialKnownBugs)} Known Bugs.`}
        </p>
        <Problem text={problem} />
        <TableFrame label={`Results of ${at}, scrollable`}>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left">
                {["Model", "Caught", "Wrong blocks", "Unreadable"].map(
                  (name) => (
                    <th key={name} scope="col" className="px-2 py-2">
                      {name}
                    </th>
                  ),
                )}
                <th scope="col" className="px-2 py-2">
                  Tokens
                </th>
                <th scope="col" className="px-2 py-2">
                  Est. cost
                </th>
              </tr>
            </thead>
            <tbody>
              {trial.results.map((result) => (
                <tr key={result.model} className="border-b">
                  <th scope="row" className="px-2 py-2 text-left font-medium">
                    {result.model}
                  </th>
                  <td className="px-2 py-2 tabular-nums">
                    {result.caught} of {trial.comparedBugs}
                  </td>
                  <td className="px-2 py-2 tabular-nums">
                    {result.wrongBlocks.length}
                  </td>
                  <td className="px-2 py-2 tabular-nums">
                    {result.unreadable}
                  </td>
                  <td className="px-2 py-2 tabular-nums">
                    {result.tokens.toLocaleString("en-GB")}
                  </td>
                  <td className="px-2 py-2 tabular-nums">
                    {result.cost === null
                      ? "No price"
                      : formatTotal(result.cost, money)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableFrame>
        {trial.results
          .filter(({ wrongBlocks }) => wrongBlocks.length > 0)
          .map(({ model, wrongBlocks }) => (
            <details key={model}>
              <summary className="cursor-pointer">
                What {model} wrongly blocked ({wrongBlocks.length})
              </summary>
              <p className="mt-2 text-muted-foreground">
                None is near a Known Bug, but it may have found a bug you
                don&apos;t know of.
              </p>
              <ul className="mt-2 max-h-80 space-y-2 overflow-y-auto">
                {wrongBlocks.map((block, index) => (
                  <li key={index} className="rounded-lg bg-muted p-3">
                    <code className="break-all">
                      #{block.pullRequest} {block.path}:{block.line}
                    </code>
                    <p
                      dir="auto"
                      className="mt-1 break-words whitespace-pre-wrap"
                    >
                      {block.body}
                    </p>
                  </li>
                ))}
              </ul>
            </details>
          ))}
      </article>
    </li>
  );
}

export function ReviewerTrialsCard({ floor }: { readonly floor: Floor }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const { data, error } = useQuery(reviewerTrialsQuery(floor.id));
  const archived = floor.archivedAt !== null;
  const changing: Changing = {
    floorId: floor.id,
    csrfToken: session?.csrfToken,
    onChanged: () =>
      queryClient.invalidateQueries(reviewerTrialsQuery(floor.id)),
  };
  return (
    <Card id="reviewer-trials">
      <CardHeader>
        <CardTitle>
          <h2>Reviewer trials</h2>
        </CardTitle>
        <CardDescription>
          Compare reviewer Models over past pull requests whose bugs you know. A
          trial changes nothing on GitHub, and does not count on the Scorecard.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {error !== null && (
          <Problem text="The Floor's Reviewer Trials could not be loaded." />
        )}
        {data !== undefined && (
          <>
            <KnownBugs
              {...changing}
              bugs={data.knownBugs}
              breaks={data.breaks}
              archived={archived}
            />
            <section aria-labelledby="trials-heading" className="space-y-3">
              <h3 id="trials-heading" className="font-medium">
                Trials
              </h3>
              {!archived && <StartTrial {...changing} data={data} />}
              {data.trials.length > 0 && (
                <ul aria-label="Trials" className="space-y-3">
                  {data.trials.map((trial) => (
                    <Trial key={trial.id} {...changing} trial={trial} />
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </CardContent>
    </Card>
  );
}
