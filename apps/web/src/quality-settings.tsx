import {
  briefOutputTotalsSchema,
  budgetOverviewSchema,
  designerRole,
  floorSchema,
  maxBudgetPages,
  missingForQuality,
  speedBlocksAfter,
  testStrengthSettingLabels,
  testStrengthSettings,
  type Floor,
  type FloorSettingsUpdate,
  type QualityMeans,
  type TestStrengthSetting,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type ReactNode } from "react";
import { useForm, useWatch } from "react-hook-form";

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
import { selectClass } from "@/lib/utils.ts";

import { getJson, readApiError, sendJson } from "./api.ts";
import { agentsQuery, floorQuery, floorsQuery } from "./floors.ts";
import { sessionQuery } from "./session.ts";

// A Floor's checks on its pull requests' quality, each off until the Owner
// turns it on: Test Strength (its PRD, FR-423), Regression Budgets (their
// PRD, FR-546 to FR-553) and Exploratory QA (its PRD, FR-570). Each card
// says what the Floor still lacks for it, as the server would refuse it. And
// Brief Output (its PRD, FR-786), with what it has saved.

/** Saves some of a Floor's settings; resolves with why it did not. */
export function useSaveFloor(floor: Floor) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  return {
    ready: session !== undefined && floor.archivedAt === null,
    save: async (update: FloorSettingsUpdate): Promise<string | undefined> => {
      try {
        const response = await sendJson(
          "PATCH",
          `/api/floors/${encodeURIComponent(floor.id)}`,
          update,
          session?.csrfToken,
        );
        if (!response.ok) {
          const { problems, message } = await readApiError(response);
          return (
            problems?.join(" ") ?? message ?? "The settings were not saved."
          );
        }
        queryClient.setQueryData(
          floorQuery(floor.id).queryKey,
          floorSchema.parse(await response.json()),
        );
        await queryClient.invalidateQueries(floorsQuery);
        return undefined;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    },
  };
}

const budgetOverviewQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "regression-budgets"],
    queryFn: () =>
      getJson(
        `/api/floors/${encodeURIComponent(floorId)}/regression-budgets`,
        budgetOverviewSchema,
      ),
  });

/** Whether the Floor has a QA Agent; undefined until its team is known. */
const useQaAgent = (floor: Floor): boolean | undefined => {
  const { data: agents } = useQuery(agentsQuery(floor.id));
  return agents?.some(
    ({ stage, role, leavingAt }) =>
      stage === "qa" && role !== designerRole && leavingAt === null,
  );
};

const listed = (items: readonly string[]): string =>
  new Intl.ListFormat("en-GB").format(items);

/** What the Floor lacks, once its team is known. */
function Missing({ id, items }: { id: string; items: readonly string[] }) {
  return items.length === 0 ? null : (
    <p id={id} className="text-sm font-medium text-tone-warning-foreground">
      It needs {listed(items)} first.
    </p>
  );
}

/** One card with its own form, saved on its own. */
function SettingsCard({
  anchor,
  title,
  description,
  dirty,
  ready,
  onSave,
  children,
}: {
  anchor: string;
  title: string;
  description: ReactNode;
  dirty: boolean;
  ready: boolean;
  /** Saves it; resolves with why it was not saved. */
  onSave: () => Promise<string | undefined>;
  children: ReactNode;
}) {
  const id = useId();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string>();
  const submit = async () => {
    setSaving(true);
    setSaved(false);
    const why = await onSave();
    setProblem(why);
    setSaved(why === undefined);
    setSaving(false);
  };
  return (
    <Card id={anchor}>
      <CardHeader>
        <CardTitle>
          <h2 id={id}>{title}</h2>
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          noValidate
          aria-labelledby={id}
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <fieldset disabled={!ready || saving} className="space-y-4">
            {children}
          </fieldset>
          {problem !== undefined && (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          {saved && !dirty && (
            <p role="status" className="text-sm">
              Saved.
            </p>
          )}
          <Button
            type="submit"
            size="sm"
            pending={saving}
            disabled={!dirty || !ready || saving}
          >
            {saving ? "Saving…" : `Save ${title}`}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function NumberField({
  id,
  label,
  hint,
  ...input
}: {
  id: string;
  label: string;
  hint?: string;
} & React.ComponentProps<typeof Input>) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        aria-describedby={hint === undefined ? undefined : `${id}-hint`}
        {...input}
      />
      {hint !== undefined && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

const testStrengthHints: Record<TestStrengthSetting, string> = {
  off: "Nothing is measured, and QA works as it always has.",
  report:
    "QA's comment lists each break no test noticed, and the pull request moves on.",
  required:
    "A break no test notices, that QA neither writes a test for nor excuses with a reason, fails the round.",
};

export function TestStrengthCard({ floor }: { floor: Floor }) {
  const { ready, save } = useSaveFloor(floor);
  const qaAgent = useQaAgent(floor);
  const values = {
    testStrength: floor.testStrength,
    minutes: String(floor.testStrengthMinutes),
  };
  const { register, control, getValues, reset, formState } = useForm({
    defaultValues: values,
  });
  const chosen = useWatch({ control, name: "testStrength" });
  const missing =
    qaAgent === undefined
      ? []
      : missingForQuality.testStrength(floor, {
          qaAgent,
          speedMeasured: 0,
        });
  return (
    <SettingsCard
      anchor="floor-test-strength"
      title="Test Strength"
      description="Before QA reports, AI Office plants up to 30 small breaks in the lines a pull request changes, one at a time on a throwaway copy, and runs the Test command on each. The share your tests notice is its Test Strength. It asks no Model."
      dirty={formState.isDirty}
      ready={ready}
      onSave={async () => {
        const now = getValues();
        const why = await save({
          testStrength: now.testStrength,
          testStrengthMinutes: Number(now.minutes),
        });
        if (why === undefined) {
          reset(now);
        }
        return why;
      }}
    >
      <Missing id="floor-test-strength-missing" items={missing} />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="floor-test-strength-setting">When it is used</Label>
          <select
            id="floor-test-strength-setting"
            className={selectClass}
            aria-describedby="floor-test-strength-setting-hint"
            {...register("testStrength")}
          >
            {testStrengthSettings.map((setting) => (
              <option
                key={setting}
                value={setting}
                // It starts at Report only, and needs what it needs.
                disabled={
                  setting !== floor.testStrength &&
                  setting !== "off" &&
                  (missing.length > 0 ||
                    (setting === "required" && floor.testStrength === "off"))
                }
              >
                {testStrengthSettingLabels[setting]}
              </option>
            ))}
          </select>
          <p
            id="floor-test-strength-setting-hint"
            className="text-xs text-muted-foreground"
          >
            {testStrengthHints[chosen]}
            {floor.testStrength === "off" &&
              " Required can be chosen once it is at Report only."}
          </p>
        </div>
        <NumberField
          id="floor-test-strength-minutes"
          label="Time limit (minutes)"
          hint="From 5 to 60. What is not tried by then is said, not guessed."
          min={5}
          max={60}
          {...register("minutes")}
        />
      </div>
    </SettingsCard>
  );
}

export function RegressionBudgetsCard({ floor }: { floor: Floor }) {
  const { ready, save } = useSaveFloor(floor);
  const qaAgent = useQaAgent(floor);
  const { data } = useQuery(budgetOverviewQuery(floor.id));
  const { register, control, getValues, reset, formState } = useForm({
    defaultValues: {
      on: floor.regressionBudgets,
      build: floor.budgetBuildCommand,
      output: floor.budgetBuildOutput,
      pages: floor.budgetPages.join("\n"),
      percent: String(floor.budgetBundlePercent),
      kb: String(floor.budgetBundleKb),
      speedBlocks: floor.budgetSpeedBlocks,
    },
  });
  const [build, output] = useWatch({ control, name: ["build", "output"] });
  const speedMeasured = data?.speedMeasured ?? 0;
  const means: QualityMeans | undefined =
    qaAgent === undefined ? undefined : { qaAgent, speedMeasured };
  const missing =
    means === undefined
      ? []
      : missingForQuality.regressionBudgets(
          { ...floor, budgetBuildCommand: build, budgetBuildOutput: output },
          means,
        );
  const speedLater =
    !floor.budgetSpeedBlocks && speedMeasured < speedBlocksAfter;
  return (
    <SettingsCard
      anchor="floor-regression-budgets"
      title="Regression Budgets"
      description="Before QA reports, AI Office measures what a pull request does to the bundle's size, accessibility and page speed, against the default branch it was made from. Growth past the limits, or a new serious accessibility problem, goes back to the coder with its cause."
      dirty={formState.isDirty}
      ready={ready}
      onSave={async () => {
        const now = getValues();
        const why = await save({
          regressionBudgets: now.on,
          budgetBuildCommand: now.build,
          budgetBuildOutput: now.output,
          budgetPages: now.pages
            .split("\n")
            .map((page) => page.trim())
            .filter((page) => page !== ""),
          budgetBundlePercent:
            now.percent.trim() === "" ? Number.NaN : Number(now.percent),
          budgetBundleKb: now.kb.trim() === "" ? Number.NaN : Number(now.kb),
          budgetSpeedBlocks: now.speedBlocks,
        });
        if (why === undefined) {
          reset(now);
        }
        return why;
      }}
    >
      <Missing id="floor-regression-budgets-missing" items={missing} />
      <div className="flex items-center gap-2">
        <input
          id="floor-regression-budgets-on"
          type="checkbox"
          className="size-4"
          {...register("on")}
        />
        <Label htmlFor="floor-regression-budgets-on">
          Measure every pull request
        </Label>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="floor-budget-build-command">Build command</Label>
          <Input
            id="floor-budget-build-command"
            className="font-mono"
            aria-describedby="floor-budget-build-command-hint"
            {...register("build")}
          />
          <p
            id="floor-budget-build-command-hint"
            className="text-xs text-muted-foreground"
          >
            Builds the app, after the setup command. Empty measures no bundle.
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="floor-budget-build-output">Build folder</Label>
          <Input
            id="floor-budget-build-output"
            className="font-mono"
            placeholder="dist"
            aria-describedby="floor-budget-build-output-hint"
            {...register("output")}
          />
          <p
            id="floor-budget-build-output-hint"
            className="text-xs text-muted-foreground"
          >
            Where it leaves its files, from the top of the repository.
          </p>
        </div>
        <NumberField
          id="floor-budget-percent"
          label="Bundle limit (%)"
          hint="A bundle that grows past both limits goes back to the coder."
          min={0}
          max={100}
          step="any"
          {...register("percent")}
        />
        <NumberField
          id="floor-budget-kb"
          label="Bundle limit (kB, gzipped)"
          min={0}
          {...register("kb")}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="floor-budget-pages">Pages to measure</Label>
        <textarea
          id="floor-budget-pages"
          rows={3}
          spellCheck={false}
          className="w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-sm"
          aria-describedby="floor-budget-pages-hint"
          {...register("pages")}
        />
        <p
          id="floor-budget-pages-hint"
          className="text-xs text-muted-foreground"
        >
          One path a line, up to {maxBudgetPages}, that need no sign-in. They
          are served by the Start command, at the Port
          {floor.previewCommand.trim() === "" || floor.previewPort === null
            ? ": set both above to measure accessibility and page speed."
            : "."}
        </p>
      </div>
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <input
            id="floor-budget-speed-blocks"
            type="checkbox"
            className="size-4"
            aria-describedby="floor-budget-speed-blocks-hint"
            disabled={speedLater}
            {...register("speedBlocks")}
          />
          <Label htmlFor="floor-budget-speed-blocks">
            A slower page goes back to the coder too
          </Label>
        </div>
        <p
          id="floor-budget-speed-blocks-hint"
          className="text-xs text-muted-foreground"
        >
          {speedLater
            ? `Page speed only warns until ${String(speedBlocksAfter)} pull requests have been measured: ${String(speedMeasured)} so far.`
            : "Off, a page slower by more than 20% and 200 ms gets a warning."}
        </p>
      </div>
    </SettingsCard>
  );
}

export function ExploratoryQaCard({ floor }: { floor: Floor }) {
  const { ready, save } = useSaveFloor(floor);
  const qaAgent = useQaAgent(floor);
  const { register, getValues, reset, formState } = useForm({
    defaultValues: {
      on: floor.exploratoryQa,
      minutes: String(floor.exploratoryMinutes),
      tokens: String(floor.exploratoryTokens),
    },
  });
  const missing =
    qaAgent === undefined
      ? []
      : missingForQuality.exploratoryQa(floor, { qaAgent, speedMeasured: 0 });
  return (
    <SettingsCard
      anchor="floor-exploratory-qa"
      title="Exploratory QA"
      description="Once QA passes a pull request, the QA Agent uses its app as a careless or hostile person would. What breaks twice waits for you with screenshots of each step. It never holds a pull request up, and reaches nothing but that pull request's own app."
      dirty={formState.isDirty}
      ready={ready}
      onSave={async () => {
        const now = getValues();
        const why = await save({
          exploratoryQa: now.on,
          exploratoryMinutes: Number(now.minutes),
          exploratoryTokens: Number(now.tokens),
        });
        if (why === undefined) {
          reset(now);
        }
        return why;
      }}
    >
      <Missing id="floor-exploratory-qa-missing" items={missing} />
      <div className="flex items-center gap-2">
        <input
          id="floor-exploratory-qa-on"
          type="checkbox"
          className="size-4"
          {...register("on")}
        />
        <Label htmlFor="floor-exploratory-qa-on">
          Explore every pull request QA passes
        </Label>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <NumberField
          id="floor-exploratory-minutes"
          label="Time limit (minutes)"
          hint="From 5 to 60 for each pull request."
          min={5}
          max={60}
          {...register("minutes")}
        />
        <NumberField
          id="floor-exploratory-tokens"
          label="Token limit"
          hint="For each pull request. They count toward the Floor's Token Caps."
          min={10_000}
          step={10_000}
          {...register("tokens")}
        />
      </div>
    </SettingsCard>
  );
}

const briefOutputQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "brief-output"],
    queryFn: () =>
      getJson(
        `/api/floors/${encodeURIComponent(floorId)}/brief-output`,
        briefOutputTotalsSchema,
      ),
  });

const times = (count: number): string =>
  count === 1 ? "once" : `${count.toLocaleString("en-GB")} times`;

/** What Brief Output has saved the Floor, about (its PRD, FR-786). */
function BriefOutputSaved({ floor }: { floor: Floor }) {
  const { data, isError } = useQuery(briefOutputQuery(floor.id));
  if (isError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        What it saved could not be loaded.
      </p>
    );
  }
  if (data === undefined) {
    return null;
  }
  if (data.since === null) {
    return (
      <p className="text-sm text-muted-foreground">
        It has not shortened anything on this Floor yet.
      </p>
    );
  }
  const since = new Date(data.since).toLocaleDateString("en-GB", {
    dateStyle: "medium",
  });
  return (
    <div className="space-y-1 text-sm">
      <p>
        Since {since} it saved about {data.tokensSaved.toLocaleString("en-GB")}{" "}
        tokens, by shortening{" "}
        {data.shortened === 1
          ? "one output"
          : `${data.shortened.toLocaleString("en-GB")} outputs`}
        . Agents opened the whole output{" "}
        {data.opened === 0 ? "no times" : times(data.opened)}, and ran a command
        again without it{" "}
        {data.runAgain === 0 ? "no times" : times(data.runAgain)}.
      </p>
      <p className="text-xs text-muted-foreground">
        An estimate, at four characters a token. Each output is counted once,
        though an Agent is sent it again with every call that follows.
      </p>
    </div>
  );
}

export function BriefOutputCard({ floor }: { floor: Floor }) {
  const { ready, save } = useSaveFloor(floor);
  const { register, getValues, reset, formState } = useForm({
    // A Coder Trial's Set-up may change it from elsewhere on the page.
    values: { on: floor.briefOutput },
  });
  return (
    <SettingsCard
      anchor="floor-brief-output"
      title="Brief Output"
      description="Agents run this Floor's setup and test commands through brief, which shows the start and end of a long output and each error, failure and warning. The whole output stays in a file in the sandbox, which the Agent can search."
      dirty={formState.isDirty}
      ready={ready}
      onSave={async () => {
        const now = getValues();
        const why = await save({ briefOutput: now.on });
        if (why === undefined) {
          reset(now);
        }
        return why;
      }}
    >
      <div className="flex items-center gap-2">
        <input
          id="floor-brief-output-on"
          type="checkbox"
          className="size-4"
          {...register("on")}
        />
        <Label htmlFor="floor-brief-output-on">
          Shorten what long commands print
        </Label>
      </div>
      <BriefOutputSaved floor={floor} />
    </SettingsCard>
  );
}
