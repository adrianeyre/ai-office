import type { EventType } from "@ai-office/events/schema";
import {
  connectionTestSchema,
  defaultDailyErrorLimit,
  defaultSentryAddress,
  maxDailyErrorLimit,
  productionWatchCardId,
  productionWatchOverviewSchema,
  productionWatchSettingsSchema,
  type ConnectionTest,
  type Floor,
  type ProductionWatchOverview,
  type ProductionWatchSettings,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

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
import { selectClass } from "@/lib/utils.ts";

import { getJson } from "./api.ts";
import { useEventStream } from "./event-stream.ts";
import { useFloorAction, useOwnerAction } from "./owner-action.ts";
import { ServiceTokenForm } from "./service-token.tsx";

// A Floor's Production Watch in its settings (its PRD, FR-449, FR-451,
// FR-454, FR-459): the Sentry project and its token, **Test**, how reading
// goes, and the errors filed, on each of which the Owner may say which pull
// request caused it.

const url = (floorId: string) =>
  `/api/floors/${encodeURIComponent(floorId)}/production-watch`;
const productionWatchQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "production-watch"],
    queryFn: () => getJson(url(floorId), productionWatchOverviewSchema),
    // A reading that finds nothing new is in no event.
    refetchInterval: 60_000,
  });

const watchedEvents: readonly EventType[] = [
  "production_error.filed",
  "production_error.settled",
  "production_error.cause_confirmed",
  "production_watch.limit_reached",
  "production_watch.read_failed",
  "config.changed",
];

const when = (at: string) =>
  new Date(at).toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-GB")} ${count === 1 ? one : many}`;

/** How reading goes, in a sentence. */
const stateText = ({ state, reason, readAt }: ProductionWatchOverview) => {
  switch (state) {
    case "off":
      return "Off.";
    case "no_token":
      return "Not read yet: give the read-only token.";
    case "starting":
      return "The first reading is under way. What is there already is not filed.";
    case "reading":
      return `Read every five minutes${readAt === null ? "" : `, last at ${when(readAt)}`}.`;
    case "failing":
      return `Cannot be read now: ${reason} That does not mean that there are no errors.`;
  }
};

type FiledError = ProductionWatchOverview["errors"][number];

function Cause({ floorId, error }: { floorId: string; error: FiledError }) {
  const id = useId();
  const queryClient = useQueryClient();
  const { busy, problem, ready, run, send } = useOwnerAction();
  const [other, setOther] = useState("");
  const [asking, setAsking] = useState(false);
  const known = error.suspects.some(({ number }) => number === error.confirmed);
  const confirm = async (pullRequest: number | null) => {
    if (
      await run("cause", async () => {
        await send(
          "PUT",
          `${url(floorId)}/errors/${encodeURIComponent(error.id)}/cause`,
          { pullRequest },
        );
        await queryClient.invalidateQueries(productionWatchQuery(floorId));
      })
    ) {
      setAsking(false);
      setOther("");
    }
  };
  const disabled = !ready || busy !== undefined;
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs font-normal">
        What caused it
      </Label>
      <select
        id={id}
        className={selectClass}
        disabled={disabled}
        value={asking ? "other" : String(error.confirmed ?? "")}
        onChange={({ target: { value } }) => {
          if (value === "other") {
            setAsking(true);
          } else {
            void confirm(value === "" ? null : Number(value));
          }
        }}
      >
        <option value="">Not known</option>
        {error.confirmed !== null && !known && (
          <option value={error.confirmed}>#{error.confirmed}</option>
        )}
        {error.suspects.map(({ number, title }) => (
          <option key={number} value={number}>
            #{number} {title}
          </option>
        ))}
        <option value="other">Another pull request…</option>
      </select>
      {asking && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void confirm(Number(other));
          }}
        >
          <div>
            <Label htmlFor={`${id}-other`} className="text-xs font-normal">
              Its number
            </Label>
            <Input
              id={`${id}-other`}
              inputMode="numeric"
              className="w-28"
              value={other}
              onChange={(event) => {
                setOther(event.target.value.replace(/\D/g, "").slice(0, 9));
              }}
            />
          </div>
          <Button
            type="submit"
            size="sm"
            disabled={disabled || Number(other) < 1}
          >
            Confirm
          </Button>
        </form>
      )}
      {problem !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}

function FiledErrors({
  floorId,
  errors,
}: {
  floorId: string;
  errors: readonly FiledError[];
}) {
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium">Errors filed</h3>
      <p className="text-sm text-muted-foreground">
        The pull requests offered are suspicions. The Scorecard counts one only
        when you choose it here, or on the issue.
      </p>
      <ol aria-label="Errors filed" className="divide-y">
        {errors.map((error) => (
          <li key={error.id} className="space-y-1 py-2 text-sm">
            <p className="flex flex-wrap items-center gap-2">
              <a
                href={error.url}
                target="_blank"
                rel="noreferrer"
                className="font-medium underline"
              >
                #{error.issue}
              </a>
              <Badge tone={error.closed ? "success" : "warning"}>
                {error.closed ? "Closed" : "Open"}
              </Badge>
              <span>
                {plural(error.occurrences, "occurrence")},{" "}
                {plural(error.people, "person", "people")}, last seen{" "}
                {when(error.lastSeen)}
              </span>
              <a
                href={error.sentryUrl}
                target="_blank"
                rel="noreferrer"
                className="underline"
                aria-label={`#${String(error.issue)} in Sentry`}
              >
                In Sentry
              </a>
            </p>
            <Cause floorId={floorId} error={error} />
          </li>
        ))}
      </ol>
    </div>
  );
}

export function ProductionWatchCard({ floor }: { floor: Floor }) {
  const id = useId();
  const queryClient = useQueryClient();
  const kept = floor.productionWatch;
  const [values, setValues] = useState({
    address: kept?.address ?? defaultSentryAddress,
    organization: kept?.organization ?? "",
    project: kept?.project ?? "",
    environment: kept?.environment ?? "production",
    dailyLimit: String(kept?.dailyLimit ?? defaultDailyErrorLimit),
  });
  const [saved, setSaved] = useState(false);
  const [tried, setTried] = useState(false);
  const [test, setTest] = useState<ConnectionTest>();
  const { busy, problem, ready, run, save, send } = useFloorAction(floor.id);
  const { data, error } = useQuery(productionWatchQuery(floor.id));
  const archived = floor.archivedAt !== null;
  const refresh = () =>
    queryClient.invalidateQueries(productionWatchQuery(floor.id));
  useEventStream(
    { floorId: floor.id, types: watchedEvents },
    {
      onEvent: () => {
        void refresh();
      },
    },
  );
  const chosen = productionWatchSettingsSchema.safeParse({
    ...values,
    dailyLimit: Number(values.dailyLimit || Number.NaN),
  });

  const change = async (productionWatch: ProductionWatchSettings | null) => {
    setSaved(false);
    setTest(undefined);
    setSaved(
      await run(productionWatch === null ? "off" : "save", async () => {
        await save({ productionWatch });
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
    <Card id={productionWatchCardId}>
      <CardHeader>
        <CardTitle>
          <h2>Production Watch</h2>
        </CardTitle>
        <CardDescription>
          AI Office reads new errors from this Floor&apos;s Sentry project and
          files an issue for each. Personal data is removed first. Each issue
          waits until you label it ai-office.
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
            <legend className="sr-only">The Sentry project</legend>
            <div className="grid max-w-xl gap-4 sm:grid-cols-2">
              {field("organization", "Organisation")}
              {field("project", "Project")}
              {field("environment", "Environment")}
              {field("dailyLimit", "Issues a day, at most", {
                type: "number",
                min: 1,
                max: maxDailyErrorLimit,
              })}
            </div>
            <div className="max-w-xl">
              {field("address", "Sentry's address", { inputMode: "url" })}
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
                  Stop watching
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
                ? "Saved. Nothing is watched."
                : "Saved."
              : ""}
        </p>
        {error !== null && (
          <p role="alert" className="text-sm text-destructive">
            The Floor&apos;s production errors could not be loaded.
          </p>
        )}
        {kept !== null && !archived && data !== undefined && (
          <>
            <ServiceTokenForm
              floorId={floor.id}
              service="sentry"
              hasToken={data.hasToken}
              hint="A Sentry token with event:read and nothing more. It is kept for this address alone: with another address, give it again."
              onChanged={async () => {
                setTest(undefined);
                await refresh();
              }}
            />
            {data.hasToken && (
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
            )}
            <p
              className={
                data.state === "failing"
                  ? "text-sm text-destructive"
                  : "text-sm text-muted-foreground"
              }
            >
              {stateText(data)}
            </p>
            {data.waiting > 0 && (
              <p className="text-sm">
                {plural(data.waiting, "error")}{" "}
                {data.waiting === 1 ? "waits" : "wait"} for another day&apos;s
                limit.
              </p>
            )}
          </>
        )}
        {data !== undefined && data.errors.length > 0 && (
          <FiledErrors floorId={floor.id} errors={data.errors} />
        )}
      </CardContent>
    </Card>
  );
}
