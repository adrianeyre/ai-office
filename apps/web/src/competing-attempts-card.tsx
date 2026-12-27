import {
  attemptLetters,
  competingModes,
  competitionDetailSchema,
  competitionsSchema,
  defaultCompetingAttempts,
  floorSchema,
  maxCompetingAttempts,
  minCompetingAttempts,
  type CompetingAttempt,
  type CompetingAttemptsSettings,
  type CompetingMode,
  type CompetingModel,
  type Competition,
  type Floor,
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
import { Label } from "@/components/ui/label.tsx";
import { TableFrame } from "@/components/ui/table-frame.tsx";
import { selectClass } from "@/lib/utils.ts";

import { getJson, readApiError, sendJson } from "./api.ts";
import { floorQuery, floorsQuery } from "./floors.ts";
import { formatTotal, useMoney, type Money } from "./money.ts";
import { sessionQuery } from "./session.ts";

// A Floor's Competing Attempts in its settings (Competing attempts PRD,
// FR-537, FR-545): which issues several Models each try first, with which
// Models, and for each issue what every attempt did, why one was chosen, by
// whom, and what they cost together.

const attemptsPath = (floorId: string) =>
  `/api/floors/${encodeURIComponent(floorId)}/competing-attempts`;

const competitionsQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "competing-attempts"],
    queryFn: () => getJson(attemptsPath(floorId), competitionsSchema),
    // While some compete, how far they are.
    refetchInterval: ({ state }) =>
      state.data?.competitions.some(({ status }) => status === "running") ===
      true
        ? 5000
        : false,
  });

const modeNames: Record<CompetingMode, string> = {
  off: "Off",
  large: "Large issues, and those I label compete",
  picked: "Only issues I label compete",
};

const keyOf = ({ aiProvider, model }: CompetingModel): string =>
  JSON.stringify([aiProvider, model]);

const Problem = ({ text }: { readonly text: string }) => (
  <p role="alert" className="text-sm text-destructive">
    {text}
  </p>
);

/** The setting itself, saved whole. */
function Settings({
  floor,
  settings,
  models,
}: {
  readonly floor: Floor;
  readonly settings: CompetingAttemptsSettings;
  readonly models: readonly CompetingModel[];
}) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const id = useId();
  const [mode, setMode] = useState(settings.mode);
  const [attempts, setAttempts] = useState(settings.attempts);
  const [chosen, setChosen] = useState<readonly string[]>(
    settings.models.map(keyOf),
  );
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string>();
  // One chosen before stays a choice, though no AI Account lists it now.
  const choices = new Map(
    [...models, ...settings.models].map((model) => [keyOf(model), model]),
  );
  const picked = Array.from(
    { length: attempts },
    (_, index) => chosen[index] ?? "",
  );

  const save = async (event: SyntheticEvent) => {
    event.preventDefault();
    setSaving(true);
    setProblem(undefined);
    try {
      const response = await sendJson(
        "PATCH",
        `/api/floors/${encodeURIComponent(floor.id)}`,
        {
          competingAttempts: {
            mode,
            attempts,
            models: picked.flatMap((key) => choices.get(key) ?? []),
          },
        },
        session?.csrfToken,
      );
      if (!response.ok) {
        const { problems, message } = await readApiError(response);
        setProblem(
          problems?.join(" ") ?? message ?? "The setting was not saved.",
        );
        return;
      }
      queryClient.setQueryData(
        floorQuery(floor.id).queryKey,
        floorSchema.parse(await response.json()),
      );
      await queryClient.invalidateQueries(floorsQuery);
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void save(event)}>
      <fieldset
        className="space-y-4"
        disabled={saving || floor.archivedAt !== null}
      >
        <div className="space-y-1">
          <Label htmlFor={`${id}-mode`}>Which issues</Label>
          <select
            id={`${id}-mode`}
            className={selectClass}
            value={mode}
            onChange={({ target }) => {
              setMode(
                competingModes.find((each) => each === target.value) ?? "off",
              );
            }}
          >
            {competingModes.map((each) => (
              <option key={each} value={each}>
                {modeNames[each]}
              </option>
            ))}
          </select>
        </div>
        {mode !== "off" && (
          <>
            <div className="space-y-1">
              <Label htmlFor={`${id}-attempts`}>Attempts</Label>
              <select
                id={`${id}-attempts`}
                className={selectClass}
                value={attempts}
                onChange={({ target }) => {
                  setAttempts(Number(target.value));
                }}
              >
                {Array.from(
                  { length: maxCompetingAttempts - minCompetingAttempts + 1 },
                  (_, index) => index + minCompetingAttempts,
                ).map((count) => (
                  <option key={count} value={count}>
                    {count}
                  </option>
                ))}
              </select>
            </div>
            {picked.map((key, index) => (
              <div key={index} className="space-y-1">
                <Label htmlFor={`${id}-model-${String(index)}`}>
                  Model {index + 1}
                </Label>
                <select
                  id={`${id}-model-${String(index)}`}
                  className={selectClass}
                  required
                  value={key}
                  onChange={({ target }) => {
                    setChosen(
                      picked.map((each, at) =>
                        at === index ? target.value : each,
                      ),
                    );
                  }}
                >
                  <option value="">Choose a Model</option>
                  {[...choices].map(([value, { aiProvider, model }]) => (
                    <option
                      key={value}
                      value={value}
                      disabled={value !== key && picked.includes(value)}
                    >
                      {model} ({aiProvider})
                    </option>
                  ))}
                </select>
              </div>
            ))}
            <p className="text-xs text-muted-foreground">
              Each attempt costs what working the issue once does. An issue is
              worked once when a Token Cap or Spend Cap might not cover them
              all.
              {floor.testCommand.trim() === "" &&
                " This Floor has no test command, so tests rule no attempt out."}
            </p>
          </>
        )}
        {problem !== undefined && <Problem text={problem} />}
        <Button type="submit" size="sm">
          Save
        </Button>
      </fieldset>
    </form>
  );
}

const testsText = ({ tests, failingTests }: CompetingAttempt): string => {
  switch (tests) {
    case null:
      return "–";
    case "passed":
      return "Passed";
    case "failed":
      return failingTests === null
        ? "Failed"
        : `${String(failingTests)} failed`;
    case "could_not_run":
      return "Could not run";
    case "no_command":
      return "No test command";
  }
};

const attemptStatusNames: Record<CompetingAttempt["status"], string> = {
  running: "Running",
  finished: "Finished",
  failed: "Not finished",
  no_change: "No commit",
  not_run: "Not run",
};

const statuses = {
  running: { name: "Running", tone: "info" },
  chosen: { name: "Chosen", tone: "success" },
  all_failed: { name: "All failed", tone: "warning" },
  nothing: { name: "Nothing to choose", tone: "danger" },
  interrupted: { name: "Interrupted", tone: "neutral" },
} as const satisfies Record<
  Competition["status"],
  { readonly name: string; readonly tone: string }
>;

/** Who or what chose. */
const choserText = ({ chosenBy, reviewer }: Competition): string => {
  switch (chosenBy) {
    case null:
      return "";
    case "reviewer":
      return `Chosen by ${reviewer ?? "a reviewer"}, who was not told which Model wrote which.`;
    case "tests":
      return "Chosen by the tests.";
    case "smallest":
      return "Chosen as the smallest change.";
    case "fewest_failures":
      return "Chosen for the fewest failing tests.";
  }
};

const costText = (cost: number | null, money: Money): string =>
  cost === null ? "No price" : formatTotal(cost, money);

/** Each attempt's diff and test output, read when asked for. */
function Details({
  floorId,
  competition: { id, status, attempts },
}: {
  readonly floorId: string;
  readonly competition: Competition;
}) {
  const { data, error } = useQuery({
    // Read again as each attempt ends.
    queryKey: [
      "floors",
      floorId,
      "competing-attempts",
      id,
      status,
      attempts.map((attempt) => [attempt.status, attempt.tests]),
    ],
    queryFn: () =>
      getJson(
        `${attemptsPath(floorId)}/${String(id)}`,
        competitionDetailSchema,
      ),
  });
  if (error !== null) {
    return <Problem text="The attempts could not be loaded." />;
  }
  return data?.attempts.map(({ letter, model, diff, testOutput }) => (
    <section key={letter} aria-label={`Attempt ${letter}, ${model}`}>
      <h4 className="font-medium">
        Attempt {letter}, {model}
      </h4>
      {[
        ["Diff", diff, "It made no change."],
        ["Test output", testOutput, "No tests were run."],
      ].map(([name = "", text = "", none]) => (
        <div key={name} className="mt-2">
          <h5 className="text-muted-foreground">{name}</h5>
          {text === "" ? (
            <p>{none}</p>
          ) : (
            <pre
              // Scrolled with the keyboard too.
              tabIndex={0}
              aria-label={`${name} of attempt ${letter}`}
              className="max-h-80 overflow-auto rounded-lg bg-muted p-3 text-xs"
            >
              {text}
            </pre>
          )}
        </div>
      ))}
    </section>
  ));
}

function Result({
  floorId,
  competition,
}: {
  readonly floorId: string;
  readonly competition: Competition;
}) {
  const money = useMoney();
  const [open, setOpen] = useState(false);
  const { issue, issueTitle, issueUrl, attempts } = competition;
  const status = statuses[competition.status];
  return (
    <li>
      <article
        aria-label={`Attempts at #${String(issue)}`}
        className="space-y-3 rounded-lg border p-4 text-sm"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={status.tone}>{status.name}</Badge>
          <a
            href={issueUrl}
            target="_blank"
            rel="noreferrer"
            className="font-medium hover:underline"
          >
            #{issue}
          </a>
          <span dir="auto" className="min-w-0 break-words">
            {issueTitle}
          </span>
          <time
            dateTime={competition.startedAt}
            className="text-muted-foreground"
          >
            {new Date(competition.startedAt).toLocaleString("en-GB", {
              dateStyle: "medium",
              timeStyle: "short",
            })}
          </time>
        </div>
        {competition.status === "interrupted" && (
          <p>It was stopped part-way, so its attempts were thrown away.</p>
        )}
        {competition.reason !== "" && (
          <p dir="auto" className="break-words">
            {competition.reason}
          </p>
        )}
        <p className="text-muted-foreground">
          {choserText(competition)} Together:{" "}
          {competition.tokens.toLocaleString("en-GB")} tokens, est. cost{" "}
          {costText(competition.cost, money)}.
        </p>
        {attempts.length > 0 && (
          <>
            <TableFrame
              label={`Attempts at #${String(issue)} as a table, scrollable`}
            >
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left">
                    {[
                      "Attempt",
                      "Model",
                      "Result",
                      "Tests",
                      "Lines changed",
                      "Tokens",
                      "Est. cost",
                    ].map((name) => (
                      <th key={name} scope="col" className="px-2 py-2">
                        {name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {attempts.map((attempt) => (
                    <tr key={attempt.letter} className="border-b">
                      <th scope="row" className="px-2 py-2 text-left">
                        {attempt.letter}
                      </th>
                      <td className="px-2 py-2">{attempt.model}</td>
                      <td className="px-2 py-2">
                        {attempt.chosen
                          ? "Carried on"
                          : attemptStatusNames[attempt.status]}
                        {attempt.problem !== "" && (
                          <span className="block text-muted-foreground">
                            {attempt.problem}
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-2">{testsText(attempt)}</td>
                      <td className="px-2 py-2 tabular-nums">
                        {attempt.changedLines.toLocaleString("en-GB")}
                      </td>
                      <td className="px-2 py-2 tabular-nums">
                        {attempt.tokens.toLocaleString("en-GB")}
                      </td>
                      <td className="px-2 py-2 tabular-nums">
                        {costText(attempt.cost, money)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableFrame>
            <details
              onToggle={({ currentTarget }) => {
                setOpen(currentTarget.open);
              }}
            >
              <summary className="cursor-pointer">
                Diffs and test output
              </summary>
              <div className="mt-3 space-y-4">
                {open && (
                  <Details floorId={floorId} competition={competition} />
                )}
              </div>
            </details>
          </>
        )}
      </article>
    </li>
  );
}

export function CompetingAttemptsCard({ floor }: { readonly floor: Floor }) {
  const { data, error } = useQuery(competitionsQuery(floor.id));
  const settings = floor.competingAttempts ?? defaultCompetingAttempts;
  return (
    <Card id="competing-attempts">
      <CardHeader>
        <CardTitle>
          <h2>Competing Attempts</h2>
        </CardTitle>
        <CardDescription>
          Two or three Models each try the same hard issue. Tests rule out
          failures, and a reviewer who is not told which Model wrote which picks
          the one that becomes the pull request.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {error !== null && (
          <Problem text="The Floor's Competing Attempts could not be loaded." />
        )}
        {data !== undefined && (
          <>
            <Settings
              // What is saved, from here or elsewhere, is what is shown.
              key={JSON.stringify(settings)}
              floor={floor}
              settings={settings}
              models={data.models}
            />
            {data.competitions.length > 0 && (
              <section
                aria-labelledby="competitions-heading"
                className="space-y-3"
              >
                <h3 id="competitions-heading" className="font-medium">
                  Issues
                </h3>
                <p className="text-xs text-muted-foreground">
                  Kept for 90 days. Attempts are lettered{" "}
                  {attemptLetters.join(", ")} in random order.
                </p>
                <ul aria-label="Issues tried" className="space-y-3">
                  {data.competitions.map((competition) => (
                    <Result
                      key={competition.id}
                      floorId={floor.id}
                      competition={competition}
                    />
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
