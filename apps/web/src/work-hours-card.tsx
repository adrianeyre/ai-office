import {
  floorSchema,
  weekdayNames,
  workHoursSchema,
  workHoursText,
  type Floor,
  type WorkHours,
} from "@ai-office/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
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

import { readApiError, sendJson } from "./api.ts";
import { floorQuery, floorsQuery } from "./floors.ts";
import { recurringGoalsQuery } from "./recurring-goals-card.tsx";
import { sessionQuery } from "./session.ts";
import { wallBoardQuery } from "./wall-board.ts";

// A Floor's Work Hours in its admin (Capacity and forecasts PRD, FR-236 to
// FR-239): off by default, so its Agents work at any time; on, the hours
// they may start work in, by day of the week, in the Office's time zone.
// Hours that end at or before their start run past midnight.

/** One day's row, as typed. */
interface Row {
  readonly on: boolean;
  readonly from: string;
  readonly to: string;
}

/** Monday first, as the Owner's week goes. */
const week = [1, 2, 3, 4, 5, 6, 0] as const;

/** Offered when Work Hours are first turned on: overnight, every day. */
const offered: Row = { on: true, from: "19:00", to: "07:00" };

const rowsOf = (hours: WorkHours): Row[] =>
  weekdayNames.map((_name, day) => {
    const own = hours?.find((each) => each.day === day);
    return hours === null
      ? offered
      : own === undefined
        ? { ...offered, on: false }
        : { on: true, from: own.from, to: own.to };
  });

function WorkHoursForm({ floor }: { floor: Floor }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  // It says the Office's time zone too, and is on this page already.
  const { data: goals } = useQuery(recurringGoalsQuery(floor.id));
  const id = useId();
  const [on, setOn] = useState(floor.workHours !== null);
  const [rows, setRows] = useState(() => rowsOf(floor.workHours));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const archived = floor.archivedAt !== null;

  const typed = on
    ? rows.flatMap(({ on: has, from, to }, day) =>
        has ? [{ day, from, to }] : [],
      )
    : null;
  const parsed = workHoursSchema.safeParse(typed);
  const changed =
    JSON.stringify(typed) !== JSON.stringify(floor.workHours ?? null);

  const change = (day: number, next: Partial<Row>) => {
    setSaved(false);
    setRows(
      rows.map((row, index) => (index === day ? { ...row, ...next } : row)),
    );
  };

  const save = async () => {
    setSaved(false);
    if (!parsed.success) {
      setProblems([
        ...new Set(
          parsed.error.issues.map(({ message, path }) =>
            path.length === 0
              ? message
              : "Give each chosen day a start and an end time.",
          ),
        ),
      ]);
      return;
    }
    setProblems([]);
    setSaving(true);
    const response = await sendJson(
      "PATCH",
      `/api/floors/${encodeURIComponent(floor.id)}`,
      { workHours: parsed.data },
      session?.csrfToken,
    );
    setSaving(false);
    if (!response.ok) {
      const error = await readApiError(response);
      setProblems(
        error.problems ?? [error.message ?? "The Work Hours were not saved."],
      );
      return;
    }
    const updated = floorSchema.parse(await response.json());
    queryClient.setQueryData(floorQuery(floor.id).queryKey, updated);
    setSaved(true);
    await Promise.all([
      queryClient.invalidateQueries(floorsQuery),
      queryClient.invalidateQueries(wallBoardQuery(floor.id)),
    ]);
  };

  return (
    <form
      noValidate
      aria-label="Work Hours"
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset disabled={archived || saving} className="space-y-4">
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={on}
            aria-describedby={`${id}-hint`}
            onChange={(event) => {
              setSaved(false);
              setProblems([]);
              setOn(event.target.checked);
            }}
          />
          <span>
            <span className="font-medium">
              Start work only at certain times
            </span>
            <span id={`${id}-hint`} className="block text-muted-foreground">
              Off, Agents start work at any time.
            </span>
          </span>
        </label>
        {on && (
          <>
            <p className="text-sm text-muted-foreground">
              Times are in the Office&apos;s time zone
              {goals === undefined ? "" : ` (${goals.timeZone})`}. Hours that
              end at or before their start run past midnight, into the next day.
            </p>
            <ul aria-label="Each day's hours" className="space-y-2">
              {week.map((day) => {
                const row = rows[day] ?? offered;
                const name = weekdayNames[day];
                return (
                  <li
                    key={day}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"
                  >
                    <label className="flex w-32 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={row.on}
                        onChange={(event) => {
                          change(day, { on: event.target.checked });
                        }}
                      />
                      {name}
                    </label>
                    {row.on ? (
                      <span className="flex flex-wrap items-center gap-2">
                        <Label
                          htmlFor={`${id}-${String(day)}-from`}
                          className="sr-only"
                        >
                          {name} from
                        </Label>
                        <Input
                          id={`${id}-${String(day)}-from`}
                          type="time"
                          className="w-28"
                          value={row.from}
                          onChange={(event) => {
                            change(day, { from: event.target.value });
                          }}
                        />
                        to
                        <Label
                          htmlFor={`${id}-${String(day)}-to`}
                          className="sr-only"
                        >
                          {name} to
                        </Label>
                        <Input
                          id={`${id}-${String(day)}-to`}
                          type="time"
                          className="w-28"
                          value={row.to}
                          onChange={(event) => {
                            change(day, { to: event.target.value });
                          }}
                        />
                        {row.from !== "" &&
                          row.to !== "" &&
                          row.to <= row.from && (
                            <span className="text-xs text-muted-foreground">
                              the next day
                            </span>
                          )}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">
                        No work starts
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </fieldset>
      {problems.length > 0 && (
        <ul role="alert" className="space-y-1 text-sm text-destructive">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      {saved && !changed && (
        <p role="status" className="text-sm">
          Saved: {workHoursText(floor.workHours)}.
        </p>
      )}
      {!archived && (
        <Button
          type="submit"
          pending={saving}
          disabled={!changed || saving || session === undefined}
        >
          {saving ? "Saving…" : "Save Work Hours"}
        </Button>
      )}
    </form>
  );
}

/** A Floor's Work Hours, in its admin. */
export function WorkHoursCard({ floor }: { floor: Floor }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Work Hours</h2>
        </CardTitle>
        <CardDescription>
          When this Floor&apos;s Agents may start work, reviews and fixes
          included. Outside them, what is running finishes, and scheduled Goals
          and Hooks wait. Chats, triage and Merge Watch carry on at any time.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <WorkHoursForm floor={floor} />
      </CardContent>
    </Card>
  );
}
