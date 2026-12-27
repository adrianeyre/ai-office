import {
  capPeriods,
  capWarningShare,
  moneyInBoth,
  moneyText,
  spendAmountSchema,
  spendCapsSchema,
  type CapPeriod,
  type Floor,
  type SpendAmount,
  type SpendCapUse,
  type SpendCaps,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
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

import { Meter } from "./analytics-charts.tsx";
import { getJson, readApiError, sendJson } from "./api.ts";
import { useFloorNames } from "./floors.ts";
import {
  currencyQuery,
  formatMoney,
  moneyOf,
  toOfficeAmount,
  type Money,
} from "./money.ts";
import { sessionQuery } from "./session.ts";

// Spend Caps (Capacity and forecasts PRD, FR-244 to FR-249): the Office's
// in AI Settings, each Floor's own in its settings, and what was spent
// against each there and in Analytics. A cap is given in the Office's
// currency and kept in US dollars at that day's rate, so both are shown.
// Costs are estimates, and every place that shows them says so.

/** Every cap and its spending (`GET /api/office/spend-caps`). */
export const spendCapsQuery = queryOptions({
  queryKey: ["office", "spend-caps"],
  queryFn: () => getJson("/api/office/spend-caps", spendCapsSchema),
});

const periodNames: Record<CapPeriod, string> = {
  daily: "Daily",
  monthly: "Monthly",
};
const periodNow: Record<CapPeriod, string> = {
  daily: "today",
  monthly: "this month",
};

/** Spending in its cap's currency, at the rate of the day it was set. */
const spentText = (cap: SpendCapUse): string =>
  moneyInBoth(
    (cap.spent.usd * cap.amount) / cap.limitUsd,
    cap.currency,
    cap.spent.usd,
  );
const limitText = (cap: SpendCapUse): string =>
  moneyInBoth(cap.amount, cap.currency, cap.limitUsd);

const requestsText = (count: number): string =>
  `${count.toLocaleString("en-GB")} ${count === 1 ? "request" : "requests"}`;

/** Use whose cost is not known, which no cap counts (FR-247). */
function Uncounted({ count }: { count: number }) {
  return count === 0 ? null : (
    <p className="text-xs text-muted-foreground">
      Uncounted: {requestsText(count)} whose cost is not known, as the Model has
      no price or the answer did not say what it used.
    </p>
  );
}

/** What was spent against one cap so far. */
function CapUse({
  cap,
  name,
  timeZone,
}: {
  cap: SpendCapUse;
  name: string;
  timeZone: string;
}) {
  const share = cap.spent.usd / cap.limitUsd;
  const resets = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(cap.resetsAt));
  return (
    <li className="space-y-1 text-sm">
      <p className="flex flex-wrap justify-between gap-x-4">
        <span className="font-medium">{name}</span>
        <span className="tabular-nums">{Math.floor(share * 100 + 1e-6)}%</span>
      </p>
      <Meter
        value={share}
        max={1}
        label={`${name} Spend Cap, spent`}
        {...(share >= 1
          ? { color: "var(--viz-status-critical)" }
          : share >= capWarningShare
            ? { color: "var(--viz-status-warning)" }
            : {})}
      />
      <p className="text-muted-foreground">
        About {spentText(cap)} of {limitText(cap)} spent {periodNow[cap.period]}
        . Resets {resets}.
      </p>
      {share >= 1 && (
        <p>
          Reached: only subscriptions serve now.
          {cap.pausedAgents > 0 &&
            ` ${String(cap.pausedAgents)} ${cap.pausedAgents === 1 ? "Agent is" : "Agents are"} paused at it.`}
        </p>
      )}
      <Uncounted count={cap.spent.uncounted} />
    </li>
  );
}

/** Spending against caps, one after another; nothing without any. */
function CapUses({
  label,
  caps,
  nameOf,
  timeZone,
}: {
  label: string;
  caps: readonly SpendCapUse[];
  nameOf: (cap: SpendCapUse) => string;
  timeZone: string;
}) {
  return caps.length === 0 ? null : (
    <ul aria-label={label} className="space-y-4">
      {caps.map((cap) => (
        <CapUse
          key={`${cap.floorId ?? ""}:${cap.period}`}
          cap={cap}
          name={nameOf(cap)}
          timeZone={timeZone}
        />
      ))}
    </ul>
  );
}

interface FormValues extends Record<CapPeriod, string> {
  unpricedModels: boolean;
}

function SpendCapsForm({
  spending,
  floor,
  money,
}: {
  spending: SpendCaps;
  /** The Floor whose caps they are; the Office's without one. */
  floor?: Floor;
  money: Money;
}) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const [problems, setProblems] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const id = floor === undefined ? "office" : "floor";
  const capIn = (from: SpendCaps, period: CapPeriod) =>
    from.caps.find(
      (cap) => cap.floorId === (floor?.id ?? null) && cap.period === period,
    );
  // In the Office's currency now, which may not be the one a cap was set in.
  const fieldOf = (cap: SpendCapUse | undefined): string =>
    cap === undefined
      ? ""
      : String(
          cap.currency === money.currency
            ? cap.amount
            : toOfficeAmount(cap.limitUsd, money),
        );
  const valuesOf = (from: SpendCaps): FormValues => ({
    daily: fieldOf(capIn(from, "daily")),
    monthly: fieldOf(capIn(from, "monthly")),
    unpricedModels: from.unpricedModels,
  });
  const {
    register,
    handleSubmit,
    reset,
    control,
    formState: { isDirty, isSubmitting },
  } = useForm<FormValues>({ defaultValues: valuesOf(spending) });
  const typed = useWatch({ control });

  const onSubmit = async (values: FormValues) => {
    setSaved(false);
    const before = valuesOf(spending);
    const found: string[] = [];
    const wanted = (period: CapPeriod): SpendAmount | null => {
      const cap = capIn(spending, period);
      const text = values[period].trim();
      if (text === "") {
        return null;
      }
      const parsed = spendAmountSchema.safeParse(
        // Left alone, it is sent as it was set, so its limit stays.
        cap !== undefined && text === before[period]
          ? { amount: cap.amount, currency: cap.currency }
          : { amount: Number(text), currency: money.currency },
      );
      if (!parsed.success) {
        found.push(...parsed.error.issues.map(({ message }) => message));
        return null;
      }
      return parsed.data;
    };
    const caps = { daily: wanted("daily"), monthly: wanted("monthly") };
    if (found.length > 0) {
      setProblems([...new Set(found)]);
      return;
    }
    const response = await sendJson(
      "PUT",
      floor === undefined
        ? "/api/office/spend-caps"
        : `/api/floors/${encodeURIComponent(floor.id)}/spend-caps`,
      floor === undefined
        ? { ...caps, unpricedModels: values.unpricedModels }
        : caps,
      session?.csrfToken,
    );
    if (!response.ok) {
      const error = await readApiError(response);
      setProblems(
        error.problems ?? [error.message ?? "The Spend Caps were not saved."],
      );
      return;
    }
    const updated = spendCapsSchema.parse(await response.json());
    setProblems([]);
    setSaved(true);
    reset(valuesOf(updated));
    queryClient.setQueryData(spendCapsQuery.queryKey, updated);
  };

  /** What the field is worth in US dollars: as it was set, or today. */
  const worth = (period: CapPeriod): string => {
    const cap = capIn(spending, period);
    const text = (typed[period] ?? "").trim();
    if (cap !== undefined && text === fieldOf(cap)) {
      return `Set as ${limitText(cap)}, at the rate on ${new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: spending.timeZone }).format(new Date(cap.setAt))}.`;
    }
    const amount = Number(text);
    if (text === "" || !(amount > 0)) {
      return "Empty for no cap.";
    }
    return money.currency === "USD"
      ? "Kept in US dollars."
      : `About ${moneyText(amount / money.rate, "USD")} at today's rate, which it is kept at.`;
  };

  return (
    <form
      noValidate
      aria-label={
        floor === undefined ? "Office Spend Caps" : `${floor.name} Spend Caps`
      }
      className="space-y-4"
      onSubmit={(event) => void handleSubmit(onSubmit)(event)}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {capPeriods.map((period) => (
          <div key={period} className="space-y-2">
            <Label htmlFor={`${id}-${period}-spend-cap`}>
              {periodNames[period]} Spend Cap ({money.currency})
            </Label>
            <Input
              id={`${id}-${period}-spend-cap`}
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              placeholder="No cap"
              aria-describedby={`${id}-${period}-spend-cap-hint`}
              {...register(period)}
            />
            <p
              id={`${id}-${period}-spend-cap-hint`}
              className="text-xs text-muted-foreground"
            >
              {worth(period)}
            </p>
          </div>
        ))}
      </div>
      {floor === undefined && (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            aria-describedby="unpriced-models-hint"
            {...register("unpricedModels")}
          />
          <span>
            <span className="font-medium">
              Allow Models with no known price
            </span>
            <span
              id="unpriced-models-hint"
              className="block text-muted-foreground"
            >
              While a Spend Cap applies, a request billed by use for a Model
              with no price is refused, as its cost cannot be counted. Allowed,
              its use is shown as uncounted. Or give the Model a price under
              Model prices.
            </span>
          </span>
        </label>
      )}
      {problems.length > 0 && (
        <div role="alert">
          <ul className="space-y-1 text-sm text-destructive">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}
      {saved && !isDirty && (
        <p role="status" className="text-sm">
          Saved. Agents paused at a cap that is no longer reached carry on.
        </p>
      )}
      <Button
        pending={isSubmitting}
        type="submit"
        disabled={!isDirty || isSubmitting || session === undefined}
      >
        {isSubmitting ? "Saving…" : "Save Spend Caps"}
      </Button>
    </form>
  );
}

/** The form and the spending, once both they and the currency are known. */
function SpendCapsContent({ floor }: { floor?: Floor }) {
  const { data: spending, isError } = useQuery(spendCapsQuery);
  const currency = useQuery(currencyQuery);
  const money = moneyOf(currency.data);
  if (isError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        The Spend Caps could not be loaded.
      </p>
    );
  }
  if (spending === undefined || currency.isPending) {
    return null;
  }
  const own = spending.caps.filter(
    ({ floorId }) => floorId === (floor?.id ?? null),
  );
  const { daily, monthly } = spending.spent;
  return (
    <>
      <SpendCapsForm
        // The fields are in the Office's currency.
        key={money.currency}
        spending={spending}
        money={money}
        {...(floor === undefined ? {} : { floor })}
      />
      <CapUses
        label="Spent so far"
        caps={own}
        nameOf={({ period }) => periodNames[period]}
        timeZone={spending.timeZone}
      />
      {floor === undefined && (
        <div className="space-y-1">
          <p className="text-sm text-muted-foreground">
            The whole Office&apos;s requests billed by use: about{" "}
            {formatMoney(daily.usd, money)} today and{" "}
            {formatMoney(monthly.usd, money)} this month.
          </p>
          {own.length === 0 && <Uncounted count={monthly.uncounted} />}
        </div>
      )}
    </>
  );
}

/** The Office's Spend Caps, in AI Settings. */
export function SpendCapsCard() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Spend Caps</h2>
        </CardTitle>
        <CardDescription>
          The most the whole Office, your own tools included, may spend a day
          and a month on AI Accounts billed by use: API keys, cloud platforms
          and compatible endpoints. At a cap, subscriptions carry on, and other
          requests are refused. Costs are estimates from known prices, not your
          bill, and requests already running finish, so spending may end
          slightly over. Days and months are the Office&apos;s, in its time
          zone. A Floor can have caps of its own as well, in its settings.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <SpendCapsContent />
      </CardContent>
    </Card>
  );
}

/** A Floor's own Spend Caps, in its settings. */
export function FloorSpendCapsCard({ floor }: { floor: Floor }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Spend Caps</h2>
        </CardTitle>
        <CardDescription>
          The most this Floor&apos;s own work may spend a day and a month on AI
          Accounts billed by use. The Office&apos;s Spend Caps, in AI Settings,
          apply to it too. Subscriptions never count. Costs are estimates from
          known prices, not your bill.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <SpendCapsContent key={floor.id} floor={floor} />
      </CardContent>
    </Card>
  );
}

/** Spending against every Spend Cap, for Analytics (FR-249). */
export function SpendAgainstCaps() {
  const { data: spending, isError } = useQuery(spendCapsQuery);
  const floorName = useFloorNames();
  if (isError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        The Spend Caps could not be loaded.
      </p>
    );
  }
  if (spending === undefined) {
    return null;
  }
  return spending.caps.length === 0 ? (
    <p className="text-sm text-muted-foreground">
      No Spend Cap is set. Set the Office&apos;s in AI Settings, or a
      Floor&apos;s in its settings.
    </p>
  ) : (
    <CapUses
      label="Spending against each Spend Cap"
      caps={spending.caps}
      nameOf={({ floorId, period }) =>
        `${floorId === null ? "The Office" : floorName(floorId)}, ${periodNames[period].toLowerCase()}`
      }
      timeZone={spending.timeZone}
    />
  );
}
