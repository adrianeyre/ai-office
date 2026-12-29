import type { EventType } from "@ai-office/events/schema";
import {
  outcomeChecksCardId,
  outcomeFigure,
  outcomeFiguresSchema,
  outcomeListSchema,
  outcomeNoCause,
  outcomeResultNames,
  outcomeText,
  type Floor,
  type OutcomeCheck,
  type OutcomeResult,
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
import { useOwnerAction } from "./owner-action.ts";

// A Floor's Outcome Checks in its settings (their PRD, FR-519 to FR-522):
// what each Spec was to change, how far it has got, the figures the Owner
// enters and the result, which never says what caused it.

const url = (floorId: string) =>
  `/api/floors/${encodeURIComponent(floorId)}/outcomes`;
const outcomesQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "outcomes"],
    queryFn: () => getJson(url(floorId), outcomeListSchema),
  });

const watchedEvents: readonly EventType[] = [
  "outcome.counting",
  "outcome.asked",
  "outcome.result",
  "deployment.ended",
  "pull_request.merged",
];

const resultTones: Readonly<Record<OutcomeResult, BadgeTone>> = {
  met: "success",
  missed: "warning",
  cant_tell: "neutral",
};

const day = (at: string) =>
  new Date(at).toLocaleDateString("en-GB", { dateStyle: "medium" });

/** Where it has got to, in a sentence. */
const standing = ({ state, ownerSays, dueAt }: OutcomeCheck): string => {
  switch (state) {
    case "being_built":
      return "Its issues are not all merged yet.";
    case "not_live":
      return ownerSays
        ? "Merged. AI Office cannot see when it is live: say when it is."
        : "Merged, and not live in production yet.";
    case "counting":
      return `Live. The figure is asked for on ${dueAt === null ? "its date" : day(dueAt)}.`;
    case "asked":
      return "The day has come: what is the figure now?";
    case "done":
      return "";
    case "dropped":
      return "No longer followed: its work was amended or closed without a merge.";
  }
};

function Figures({ floorId, check }: { floorId: string; check: OutcomeCheck }) {
  const id = useId();
  const queryClient = useQueryClient();
  const { busy, problem, ready, run, send } = useOwnerAction();
  const [values, setValues] = useState({ before: "", after: "" });
  const disabled = !ready || busy !== undefined;
  const number = (text: string) =>
    text.trim() === "" ? null : Number(text.trim().replace(",", "."));
  const figures = outcomeFiguresSchema.safeParse({
    before: number(values.before),
    after: number(values.after),
  });
  const answer = (name: string, body: unknown) =>
    void run(name, async () => {
      await send(
        "POST",
        `${url(floorId)}/${encodeURIComponent(check.id)}/figures`,
        body,
      );
      await queryClient.invalidateQueries(outcomesQuery(floorId));
    });
  const field = (name: "before" | "after", label: string) => (
    <div className="space-y-1">
      <Label htmlFor={`${id}-${name}`}>
        {label}
        {check.outcome.unit !== "" && ` (${check.outcome.unit})`}
      </Label>
      <Input
        id={`${id}-${name}`}
        inputMode="decimal"
        className="w-36"
        value={values[name]}
        onChange={(event) => {
          setValues({ ...values, [name]: event.target.value });
        }}
      />
    </div>
  );
  return (
    <form
      className="space-y-2"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (figures.success && figures.data.after !== null) {
          answer("save", figures.data);
        }
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        {field("before", "Before, if you know it")}
        {field("after", "Now")}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={disabled || !figures.success || figures.data.after === null}
        >
          {busy === "save" ? "Saving…" : "Save the figures"}{" "}
          <span className="sr-only">for {check.title}</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => {
            answer("none", { before: null, after: null });
          }}
        >
          I can&apos;t tell <span className="sr-only">for {check.title}</span>
        </Button>
      </div>
      {!figures.success && (
        <p role="alert" className="text-destructive">
          Give the figures as numbers.
        </p>
      )}
      {problem !== undefined && (
        <p role="alert" className="text-destructive">
          {problem}
        </p>
      )}
    </form>
  );
}

function LiveButton({
  floorId,
  check,
}: {
  floorId: string;
  check: OutcomeCheck;
}) {
  const queryClient = useQueryClient();
  const { busy, problem, ready, run, send } = useOwnerAction();
  return (
    <>
      <Button
        size="sm"
        disabled={!ready || busy !== undefined}
        onClick={() =>
          void run("live", async () => {
            await send(
              "POST",
              `${url(floorId)}/${encodeURIComponent(check.id)}/live`,
              {},
            );
            await queryClient.invalidateQueries(outcomesQuery(floorId));
          })
        }
      >
        It is live now
        <span className="sr-only">: {check.title}</span>
      </Button>
      {problem !== undefined && (
        <p role="alert" className="text-destructive">
          {problem}
        </p>
      )}
    </>
  );
}

function OutcomeItem({
  floorId,
  check,
}: {
  floorId: string;
  check: OutcomeCheck;
}) {
  const { outcome, state, ownerSays, result, before, after } = check;
  return (
    <li className="item-row-flush space-y-2 py-3 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <span className="font-medium break-words">{check.title}</span>
        {result !== null && (
          <Badge tone={resultTones[result]}>{outcomeResultNames[result]}</Badge>
        )}
      </p>
      <p>{outcomeText(outcome)}.</p>
      {result === null ? (
        <p className="text-muted-foreground">{standing(check)}</p>
      ) : (
        <p>
          {before !== null && `${outcomeFigure(before, outcome.unit)} before. `}
          {after === null
            ? "No figure was given."
            : `${outcomeFigure(after, outcome.unit)} now. `}
          <span className="text-muted-foreground">{outcomeNoCause}</span>
        </p>
      )}
      {state === "not_live" && ownerSays && (
        <LiveButton floorId={floorId} check={check} />
      )}
      {state === "asked" && <Figures floorId={floorId} check={check} />}
    </li>
  );
}

export function OutcomeChecksCard({ floor }: { floor: Floor }) {
  const queryClient = useQueryClient();
  const { data, error } = useQuery(outcomesQuery(floor.id));
  useEventStream(
    { floorId: floor.id, types: watchedEvents },
    {
      onEvent: () => {
        void queryClient.invalidateQueries(outcomesQuery(floor.id));
      },
    },
  );
  return (
    <Card id={outcomeChecksCardId}>
      <CardHeader>
        <CardTitle>
          <h2>Outcome Checks</h2>
        </CardTitle>
        <CardDescription>
          A Spec may say what it should change for people: one measure, a target
          and a number of days. Once it has been live for that long, you are
          asked for the figure. A result starts no work.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {error !== null && (
          <p role="alert" className="text-sm text-destructive">
            The Floor&apos;s Outcome Checks could not be loaded.
          </p>
        )}
        {data !== undefined &&
          (data.outcomes.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No Spec on this Floor names an outcome yet. The Manager may ask
              for one as you agree a Spec&apos;s requirements with /spec.
            </p>
          ) : (
            <ul aria-label="Outcome Checks" className="divide-y">
              {data.outcomes.map((check) => (
                <OutcomeItem key={check.id} floorId={floor.id} check={check} />
              ))}
            </ul>
          ))}
      </CardContent>
    </Card>
  );
}
