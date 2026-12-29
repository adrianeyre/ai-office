import type { EventType } from "@ai-office/events/schema";
import {
  connectionTestSchema,
  defaultRolloutSteps,
  newRolloutSchema,
  rolloutOverviewSchema,
  stagedRolloutSettingsSchema,
  type ConnectionTest,
  type Floor,
  type Rollout,
  type StagedRolloutSettings,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { Badge, type BadgeTone } from "@/components/ui/badge.tsx";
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

import { getJson } from "./api.ts";
import { useEventStream } from "./event-stream.ts";
import { useFloorAction, useOwnerAction } from "./owner-action.ts";
import { ServiceTokenForm } from "./service-token.tsx";

// A Floor's Staged Rollouts in its settings (their PRD, FR-506 to FR-516):
// the Owner's Unleash and its token, starting one, and each flag with its
// figures and the two things the Owner may choose.

const url = (floorId: string) =>
  `/api/floors/${encodeURIComponent(floorId)}/rollouts`;
const rolloutsQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "rollouts"],
    queryFn: () => getJson(url(floorId), rolloutOverviewSchema),
    // Figures that change nothing are in no event.
    refetchInterval: 60_000,
  });

const watchedEvents: readonly EventType[] = [
  "rollout.started",
  "rollout.suggested",
  "rollout.changed",
  "rollout.finished",
  "config.changed",
];

const stateNames: Readonly<Record<Rollout["state"], string>> = {
  off: "Off",
  rolling_out: "Rolling out",
  finished: "Finished",
  ended: "No longer followed",
};
const stateTones: Readonly<Record<Rollout["state"], BadgeTone>> = {
  off: "neutral",
  rolling_out: "info",
  finished: "success",
  ended: "neutral",
};
const advice = {
  widen: "Its time is up: it may be widened.",
  turn_off: "Errors rose: consider turning it off.",
  too_few: "",
  wait: "Its time is not up yet.",
} as const;

const when = (at: string) =>
  new Date(at).toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });

function RolloutItem({
  floorId,
  rollout,
}: {
  floorId: string;
  rollout: Rollout;
}) {
  const queryClient = useQueryClient();
  const { busy, problem, ready, run, send } = useOwnerAction();
  const { id, flag, issue, state, percent, next, stepAt, suggestion } = rollout;
  const active = state === "off" || state === "rolling_out";
  const disabled = !ready || busy !== undefined;
  const act = (name: string, path: string, body: unknown) =>
    void run(name, async () => {
      try {
        await send(
          "POST",
          `${url(floorId)}/${encodeURIComponent(id)}/${path}`,
          body,
        );
      } finally {
        // Refused or not, it is shown as it is now.
        await queryClient.invalidateQueries(rolloutsQuery(floorId));
      }
    });
  return (
    <li className="item-row-flush space-y-2 py-3 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <code className="font-mono font-medium break-all">{flag}</code>
        <Badge tone={stateTones[state]}>{stateNames[state]}</Badge>
        {active && percent > 0 && <span>{percent}% of people</span>}
        {issue !== null && <span>for #{issue}</span>}
      </p>
      {active && stepAt !== null && (
        <p className="text-muted-foreground">Since {when(stepAt)}.</p>
      )}
      {active && suggestion !== null && (
        <p className={suggestion.verdict === "turn_off" ? "font-medium" : ""}>
          {advice[suggestion.verdict]} {suggestion.text}{" "}
          <span className="text-muted-foreground">
            These are all of the product&apos;s errors: they do not show that
            this flag caused them.
          </span>
        </p>
      )}
      {rollout.removalIssue !== null && (
        <p>
          <a
            href={rollout.removalIssue.url}
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            #{rollout.removalIssue.number}
          </a>{" "}
          takes the flag out of the code.
        </p>
      )}
      {active && (
        <div className="flex flex-wrap gap-2">
          {next !== null && (
            <Button
              size="sm"
              disabled={disabled}
              onClick={() => {
                act("widen", "change", { from: percent, to: next });
              }}
            >
              {busy === "widen"
                ? "Changing…"
                : `${percent === 0 ? "Turn on for" : "Widen to"} ${String(next)}%`}{" "}
              <span className="sr-only">of {flag}</span>
            </Button>
          )}
          {percent > 0 && (
            <Button
              size="sm"
              variant="destructive"
              disabled={disabled}
              onClick={() => {
                act("off", "change", { from: percent, to: 0 });
              }}
            >
              {busy === "off" ? "Turning off…" : "Turn off"}{" "}
              <span className="sr-only">{flag}</span>
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => {
              act("end", "end", {});
            }}
          >
            Stop following <span className="sr-only">{flag}</span>
          </Button>
        </div>
      )}
      {problem !== undefined && (
        <p role="alert" className="text-destructive">
          {problem}
        </p>
      )}
    </li>
  );
}

function NewRolloutForm({ floorId }: { floorId: string }) {
  const id = useId();
  const queryClient = useQueryClient();
  const { busy, problem, ready, run, send } = useOwnerAction();
  const empty = {
    flag: "",
    issue: "",
    steps: defaultRolloutSteps.join(", "),
    hours: "24",
  };
  const [values, setValues] = useState(empty);
  const [tried, setTried] = useState(false);
  const chosen = newRolloutSchema.safeParse({
    flag: values.flag,
    issue: values.issue === "" ? null : Number(values.issue),
    steps: values.steps
      .split(",")
      .map((step) => step.replace("%", "").trim())
      .filter((step) => step !== "")
      .map(Number),
    hours: Number(values.hours || Number.NaN),
  });
  const field = (
    name: keyof typeof values,
    label: string,
    hint?: string,
    more: React.ComponentProps<typeof Input> = {},
  ) => (
    <div className="space-y-1">
      <Label htmlFor={`${id}-${name}`}>{label}</Label>
      <Input
        id={`${id}-${name}`}
        value={values[name]}
        {...(hint === undefined
          ? {}
          : { "aria-describedby": `${id}-${name}-hint` })}
        onChange={(event) => {
          setValues({ ...values, [name]: event.target.value });
        }}
        {...more}
      />
      {hint !== undefined && (
        <p id={`${id}-${name}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
  return (
    <form
      className="space-y-3"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setTried(true);
        if (chosen.success) {
          void run("start", async () => {
            await send("POST", url(floorId), chosen.data);
            setValues(empty);
            setTried(false);
            await queryClient.invalidateQueries(rolloutsQuery(floorId));
          });
        }
      }}
    >
      <h3 className="text-sm font-medium">Start a Staged Rollout</h3>
      <div className="grid max-w-xl gap-4 sm:grid-cols-2">
        {field("flag", "Flag", "Made in Unleash, turned off, if it has none.")}
        {field(
          "issue",
          "Issue (optional)",
          "Its coder is told to put the change behind the flag.",
          { inputMode: "numeric" },
        )}
        {field("steps", "Steps, in %", "The last is 100.")}
        {field("hours", "Hours each step lasts", undefined, {
          type: "number",
          min: 1,
          max: 720,
        })}
      </div>
      {tried && !chosen.success && (
        <p role="alert" className="text-sm text-destructive">
          {[...new Set(chosen.error.issues.map(({ message }) => message))].join(
            " ",
          )}
        </p>
      )}
      <Button type="submit" disabled={!ready || busy !== undefined}>
        {busy === "start" ? "Starting…" : "Start"}
      </Button>
      {problem !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
    </form>
  );
}

export function StagedRolloutsCard({ floor }: { floor: Floor }) {
  const id = useId();
  const queryClient = useQueryClient();
  const kept = floor.stagedRollouts;
  const [values, setValues] = useState({
    address: kept?.address ?? "",
    project: kept?.project ?? "default",
    environment: kept?.environment ?? "production",
  });
  const [saved, setSaved] = useState(false);
  const [tried, setTried] = useState(false);
  const [test, setTest] = useState<ConnectionTest>();
  const { busy, problem, ready, run, save, send } = useFloorAction(floor.id);
  const { data, error } = useQuery(rolloutsQuery(floor.id));
  const archived = floor.archivedAt !== null;
  const refresh = () => queryClient.invalidateQueries(rolloutsQuery(floor.id));
  useEventStream(
    { floorId: floor.id, types: watchedEvents },
    {
      onEvent: () => {
        void refresh();
      },
    },
  );
  const chosen = stagedRolloutSettingsSchema.safeParse(values);
  const change = async (stagedRollouts: StagedRolloutSettings | null) => {
    setSaved(false);
    setTest(undefined);
    setSaved(
      await run(stagedRollouts === null ? "off" : "save", async () => {
        await save({ stagedRollouts });
        await refresh();
      }),
    );
  };
  const field = (
    name: keyof typeof values,
    label: string,
    more: React.ComponentProps<typeof Input> = {},
  ) => (
    <div className="space-y-1">
      <Label htmlFor={`${id}-${name}`}>{label}</Label>
      <Input
        id={`${id}-${name}`}
        value={values[name]}
        onChange={(event) => {
          setValues({ ...values, [name]: event.target.value });
          setSaved(false);
        }}
        {...more}
      />
    </div>
  );

  return (
    <Card id="staged-rollouts">
      <CardHeader>
        <CardTitle>
          <h2>Staged Rollouts</h2>
        </CardTitle>
        <CardDescription>
          A change goes out behind a flag in your Unleash, to a few people
          first. AI Office suggests when to widen it or turn it off, by the
          errors Production Watch reads. The flag changes only when you choose
          it.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <form
          className="space-y-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            setTried(true);
            if (chosen.success) {
              void change(chosen.data);
            }
          }}
        >
          <fieldset
            disabled={archived || busy !== undefined || !ready}
            className="space-y-4"
          >
            <legend className="sr-only">Your Unleash</legend>
            <div className="max-w-xl">
              {field("address", "Unleash's address", {
                inputMode: "url",
                placeholder: "https://unleash.example.com",
              })}
            </div>
            <div className="grid max-w-xl gap-4 sm:grid-cols-2">
              {field("project", "Project")}
              {field("environment", "Production environment")}
            </div>
            {tried && !chosen.success && (
              <p role="alert" className="text-sm text-destructive">
                {chosen.error.issues.map(({ message }) => message).join(" ")}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="submit">
                {busy === "save" ? "Saving…" : "Save"}
              </Button>
              {kept !== null && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void change(null)}
                >
                  Disconnect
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
          {test !== undefined
            ? test.message
            : saved
              ? kept === null
                ? "Saved. No flag is followed."
                : "Saved."
              : ""}
        </p>
        {error !== null && (
          <p role="alert" className="text-sm text-destructive">
            The Floor&apos;s Staged Rollouts could not be loaded.
          </p>
        )}
        {kept !== null && !archived && data !== undefined && (
          <>
            <ServiceTokenForm
              floorId={floor.id}
              service="unleash"
              hasToken={data.hasToken}
              hint="An Unleash Admin API token that may create and update flags in this project. It is kept for this address alone: with another address, give it again."
              onChanged={async () => {
                setTest(undefined);
                await refresh();
              }}
            />
            {data.hasToken && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy !== undefined || !ready}
                  onClick={() => {
                    setTest(undefined);
                    void run("test", async () => {
                      setTest(
                        connectionTestSchema.parse(
                          await send("POST", `${url(floor.id)}/test`, {}),
                        ),
                      );
                    });
                  }}
                >
                  {busy === "test" ? "Testing…" : "Test"}
                </Button>
                {floor.productionWatch === null && (
                  <p className="text-sm">
                    Production Watch is off on this Floor, so AI Office has no
                    figures and will say that it cannot tell.
                  </p>
                )}
                <NewRolloutForm floorId={floor.id} />
              </>
            )}
          </>
        )}
        {data !== undefined && data.rollouts.length > 0 && (
          <div>
            <h3 className="text-sm font-medium">Flags</h3>
            <ul aria-label="Staged Rollouts" className="divide-y">
              {data.rollouts.map((rollout) => (
                <RolloutItem
                  key={rollout.id}
                  floorId={floor.id}
                  rollout={rollout}
                />
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
