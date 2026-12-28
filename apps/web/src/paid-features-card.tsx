import {
  capWarningShare,
  moneyInBoth,
  moneyText,
  paidFeatureCosts,
  paidFeatureGroupOf,
  paidFeatureLimitSchema,
  paidFeatureNames,
  paidFeaturesIn,
  paidFeaturesSchema,
  paidFeatureUnitsOf,
  type PaidFeature,
  type PaidFeatures,
  type PaidFeatureUnit,
  type PaidFeatureView,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";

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

import { Meter } from "./analytics-charts.tsx";
import { getJson, readApiError, sendJson } from "./api.ts";
import { dictationQuery } from "./dictation/dictation.tsx";
import {
  currencyQuery,
  formatMoney,
  moneyOf,
  toOfficeAmount,
  type Money,
} from "./money.ts";
import { sessionQuery } from "./session.ts";

// Paid Features (their PRD, FR-703): every optional feature that can cost
// money, on one card. Each has its switch, what it costs money for, its
// monthly limit, this month's use and what it still needs before it can be
// turned on, and **Turn all off** stops them all. Turning one on asks for
// its limit first. The server checks both again where the money is spent.

/** Every Paid Feature there is (`GET /api/office/paid-features`). */
export const paidFeaturesQuery = queryOptions({
  queryKey: ["office", "paid-features"],
  queryFn: () => getJson("/api/office/paid-features", paidFeaturesSchema),
});

const unitNames: Record<PaidFeatureUnit, string> = {
  tokens: "Tokens",
  money: "Money",
};

const tokensText = (tokens: number): string =>
  `${tokens.toLocaleString("en-GB")} ${tokens === 1 ? "token" : "tokens"}`;

interface FormValues {
  unit: PaidFeatureUnit;
  limit: string;
}

/** Its limit as the form has it, money in the Office's currency now. */
function formValues(view: PaidFeatureView, money: Money): FormValues {
  const { limit } = view;
  const [first = "tokens"] = paidFeatureUnitsOf(
    paidFeatureGroupOf(view.feature),
  );
  if (limit === null) {
    return { unit: first, limit: "" };
  }
  return limit.unit === "tokens"
    ? { unit: "tokens", limit: String(limit.tokens) }
    : {
        unit: "money",
        limit: String(
          limit.currency === money.currency
            ? limit.amount
            : toOfficeAmount(limit.usd, money),
        ),
      };
}

/** This month's use, against the limit when there is one. */
function Use({ view, money }: { view: PaidFeatureView; money: Money }) {
  const { limit, used, usedOfLimit, feature } = view;
  const shared = paidFeaturesIn(paidFeatureGroupOf(feature)).filter(
    (other) => other !== feature,
  );
  const own =
    used.tokens > 0
      ? `${tokensText(used.tokens)}, about ${formatMoney(used.usd, money)}`
      : `About ${formatMoney(used.usd, money)}`;
  if (limit === null) {
    return <p className="text-sm">Used this month: {own}.</p>;
  }
  const share =
    limit.unit === "tokens"
      ? usedOfLimit.tokens / limit.tokens
      : usedOfLimit.usd / limit.usd;
  return (
    <div className="space-y-1 text-sm">
      <p className="flex flex-wrap justify-between gap-x-4">
        <span>
          Used this month: {own}
          {shared.length > 0 &&
            `, and ${formatMoney(usedOfLimit.usd - used.usd, money)} by ${shared.map((other) => paidFeatureNames[other]).join(" and ")}`}
          .
        </span>
        <span className="tabular-nums">{Math.floor(share * 100 + 1e-6)}%</span>
      </p>
      <Meter
        value={share}
        max={1}
        label={`${paidFeatureNames[feature]}, used of its monthly limit`}
        {...(share >= 1
          ? { color: "var(--viz-status-critical)" }
          : share >= capWarningShare
            ? { color: "var(--viz-status-warning)" }
            : {})}
      />
      <p className="text-muted-foreground">
        Limit:{" "}
        {limit.unit === "tokens"
          ? tokensText(limit.tokens)
          : moneyInBoth(limit.amount, limit.currency, limit.usd)}{" "}
        a month.
        {share >= 1 &&
          " Reached: it does nothing more until next month, or until you raise it."}
      </p>
    </div>
  );
}

function FeatureForm({ view, money }: { view: PaidFeatureView; money: Money }) {
  const { feature, enabled, needs, importedOn } = view;
  const name = paidFeatureNames[feature];
  const id = `paid-${feature}`;
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const [problems, setProblems] = useState<string[]>([]);
  const [said, setSaid] = useState("");
  const [sending, setSending] = useState(false);
  const before = formValues(view, money);
  const { register, control, reset, getValues, formState } =
    useForm<FormValues>({
      // Texts and Calls share a limit: one's save shows in the other too.
      values: before,
      resetOptions: { keepDirtyValues: true },
    });
  const unit = useWatch({ control, name: "unit" });
  const units = paidFeatureUnitsOf(paidFeatureGroupOf(feature));
  const shared = paidFeaturesIn(paidFeatureGroupOf(feature)).filter(
    (other) => other !== feature,
  );
  const typed = useWatch({ control, name: "limit" });

  const send = async (next: boolean) => {
    setSaid("");
    const values = getValues();
    // Left alone, the limit stays as it was set, at that day's rate.
    const same =
      view.limit !== null &&
      values.limit.trim() === before.limit &&
      values.unit === before.unit;
    let limit: unknown;
    if (!same && (next || values.limit.trim() !== "")) {
      const amount =
        values.limit.trim() === "" ? undefined : Number(values.limit);
      const parsed = paidFeatureLimitSchema.safeParse(
        values.unit === "tokens"
          ? { unit: "tokens", tokens: amount }
          : { unit: "money", amount, currency: money.currency },
      );
      if (!parsed.success) {
        setProblems([
          ...new Set(
            amount === undefined
              ? ["Give a monthly limit first."]
              : parsed.error.issues.map(({ message }) => message),
          ),
        ]);
        document.getElementById(`${id}-limit`)?.focus();
        return;
      }
      limit = parsed.data;
    }
    setSending(true);
    try {
      const response = await sendJson(
        "PUT",
        `/api/office/paid-features/${feature}`,
        { enabled: next, ...(limit === undefined ? {} : { limit }) },
        session?.csrfToken,
      );
      if (!response.ok) {
        const error = await readApiError(response);
        setProblems(
          error.problems ?? [error.message ?? `${name} was not changed.`],
        );
        return;
      }
      const updated = paidFeaturesSchema.parse(await response.json());
      setProblems([]);
      setSaid(
        next === enabled
          ? "Limit saved."
          : next
            ? `${name} is on.`
            : `${name} is off. Its settings are kept.`,
      );
      const now = updated.features.find((each) => each.feature === feature);
      if (now !== undefined) {
        reset(formValues(now, money));
      }
      queryClient.setQueryData(paidFeaturesQuery.queryKey, updated);
      // Whether its microphone shows hangs on its switch and limit.
      void queryClient.invalidateQueries(dictationQuery);
    } finally {
      setSending(false);
    }
  };

  const amount = Number(typed);
  const hint = [
    shared.length > 0
      ? `Shared with ${shared.map((other) => paidFeatureNames[other]).join(" and ")}.`
      : "",
    unit === "money" && money.currency !== "USD" && amount > 0
      ? `About ${moneyText(amount / money.rate, "USD")} at today's rate, which it is kept at.`
      : "",
    unit === "tokens" ? "Input and output tokens together." : "",
  ]
    .filter((sentence) => sentence !== "")
    .join(" ");

  return (
    <li className="space-y-3 border-t pt-4 first:border-t-0 first:pt-0">
      <form
        noValidate
        aria-labelledby={`${id}-name`}
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void send(enabled);
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <h3 id={`${id}-name`} className="font-medium">
            {name}
          </h3>
          <Badge tone={enabled ? "success" : "outline"}>
            {enabled ? "On" : "Off"}
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          {paidFeatureCosts[feature]}
        </p>
        {importedOn && !enabled && (
          <p className="text-sm">
            The configuration you imported had it on. An import never turns one
            on: turn it on here if you want it.
          </p>
        )}
        {!enabled && needs.length > 0 && (
          <div className="text-sm">
            <p>Before you can turn it on:</p>
            <ul className="list-disc pl-5">
              {needs.map((need) => (
                <li key={need}>{need}</li>
              ))}
            </ul>
          </div>
        )}
        <Use view={view} money={money} />
        <div className="flex flex-wrap items-end gap-3">
          {units.length > 1 && (
            <div className="space-y-2">
              <Label htmlFor={`${id}-unit`}>{name} limit in</Label>
              <select
                id={`${id}-unit`}
                className={selectClass}
                {...register("unit")}
              >
                {units.map((each) => (
                  <option key={each} value={each}>
                    {unitNames[each]}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="min-w-0 flex-1 basis-48 space-y-2">
            <Label htmlFor={`${id}-limit`}>
              {name} monthly limit (
              {unit === "tokens" ? "tokens" : money.currency})
            </Label>
            <Input
              id={`${id}-limit`}
              type="number"
              inputMode={unit === "tokens" ? "numeric" : "decimal"}
              min={0}
              step={unit === "tokens" ? 1 : "any"}
              {...(hint === "" ? {} : { "aria-describedby": `${id}-hint` })}
              {...register("limit")}
            />
          </div>
        </div>
        {hint !== "" && (
          <p id={`${id}-hint`} className="text-xs text-muted-foreground">
            {hint}
          </p>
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
        <p role="status" className="text-sm empty:hidden">
          {said}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant={enabled ? "outline" : "default"}
            disabled={
              sending || session === undefined || (!enabled && needs.length > 0)
            }
            onClick={() => void send(!enabled)}
          >
            {enabled ? `Turn ${name} off` : `Turn ${name} on`}
          </Button>
          <Button
            type="submit"
            variant="outline"
            disabled={!formState.isDirty || sending || session === undefined}
          >
            Save {name} limit
          </Button>
        </div>
      </form>
    </li>
  );
}

function Features({ all, money }: { all: PaidFeatures; money: Money }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const [problem, setProblem] = useState("");
  const [said, setSaid] = useState("");
  const anyOn = all.features.some(({ enabled }) => enabled);
  const resets = new Intl.DateTimeFormat("en-GB", {
    timeZone: all.timeZone,
    day: "numeric",
    month: "long",
  }).format(new Date(all.resetsAt));

  const turnAllOff = async () => {
    setSaid("");
    const response = await sendJson(
      "POST",
      "/api/office/paid-features/turn-all-off",
      {},
      session?.csrfToken,
    );
    if (!response.ok) {
      const error = await readApiError(response);
      setProblem(error.message ?? "The Paid Features were not turned off.");
      return;
    }
    queryClient.setQueryData(
      paidFeaturesQuery.queryKey,
      paidFeaturesSchema.parse(await response.json()),
    );
    void queryClient.invalidateQueries(dictationQuery);
    setProblem("");
    setSaid("Every Paid Feature is off. Their settings are kept.");
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          This month&apos;s use starts again on {resets}.
        </p>
        <Button
          type="button"
          variant="destructive"
          disabled={!anyOn || session === undefined}
          onClick={() => void turnAllOff()}
        >
          Turn all off
        </Button>
      </div>
      {problem !== "" && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      <p role="status" className="text-sm empty:hidden">
        {said}
      </p>
      <ul aria-label="Paid Features" className="space-y-4">
        {all.features.map((view) => (
          <FeatureForm
            // The limit's field is in the Office's currency.
            key={`${view.feature}:${money.currency}`}
            view={view}
            money={money}
          />
        ))}
      </ul>
    </>
  );
}

/** Every Paid Feature, in General Settings. */
export function PaidFeaturesCard() {
  const { data: all, isError } = useQuery(paidFeaturesQuery);
  const currency = useQuery(currencyQuery);
  const money = moneyOf(currency.data);
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Paid Features</h2>
        </CardTitle>
        <CardDescription>
          The optional features that can cost money. Each is off until you turn
          it on, and stops at a monthly limit of its own. What a Model uses also
          counts towards your Token Caps and Spend Caps: the lowest one reached
          stops it. Costs are estimates, not your bill.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {isError && (
          <p role="alert" className="text-sm text-destructive">
            The Paid Features could not be loaded.
          </p>
        )}
        {all !== undefined && !currency.isPending && (
          <Features all={all} money={money} />
        )}
      </CardContent>
    </Card>
  );
}

/** Whether a Paid Feature is on, for the pages that offer it. */
export function usePaidFeatureOn(feature: PaidFeature): boolean {
  const { data } = useQuery(paidFeaturesQuery);
  return (
    data?.features.some((each) => each.feature === feature && each.enabled) ??
    false
  );
}
