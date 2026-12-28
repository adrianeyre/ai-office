import {
  capPeriods,
  defaultTimeZone,
  gatewayKeyAccessLevels,
  gatewayKeyAccessNames,
  gatewayKeySchema,
  gatewayKeyUpdateRequestSchema,
  gatewayKeyUsageListSchema,
  keyProfileSchema,
  maxBrowserOrigins,
  toolSearchLabel,
  unlimitedTokenCap,
  type CapPeriod,
  type GatewayKey,
  type GatewayKeyAccess,
  type GatewayKeyUsage,
  type KeyAiProviders,
  type KeyBrowserAccess,
  type KeyTokenCap,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { Power, PowerOff, Trash2 } from "lucide-react";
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
import { PageHeader } from "@/components/ui/page-header.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { selectClass } from "@/lib/utils.ts";

import { getJson, readApiError, sendDelete, sendJson } from "./api.ts";
import { formatMoney, useMoney } from "./money.ts";
import {
  CreateForm,
  gatewayKeysQuery,
  lastUsed,
  Problems,
  problemsIn,
  problemsOf,
} from "./gateway-keys-card.tsx";
import { aiProvidersQuery } from "./ai-providers-card.tsx";
import { CallerMcpServers } from "./mcp-servers/caller-panel.tsx";
import { OwnerPasswords } from "./owner-passwords.tsx";
import { Passkeys } from "./passkeys.tsx";
import { OwnerProofFields, useOwnerProof } from "./owner-proof.tsx";
import { timeZoneLabel, timeZones } from "./time-zones.ts";
import { formatTokens, officeTokenUsageQuery } from "./token-caps.tsx";
import { sessionQuery } from "./session.ts";

// API Key Management: the keys that reach AI Office's AI Gateway (Gateway
// Keys, PRD FR-46), with how many there are and are used, a form to make
// one for a tool, and each key's card: what it is, what its requests have
// used, its name, who uses it (nickname and time zone, British time until
// set) and its access: the AI proxy only, or the AI proxy and the web app
// (UI). One of the Owner's tools' keys can be renamed, disabled, enabled
// again and revoked here; an Agent's goes with its Agent. A change after
// which a key signs in where it did not (UI access given to an enabled
// key, or a key with UI access enabled again) asks for a fresh proof of
// the Owner first (A1-3).

/** What each key's requests added up to (`GET /api/gateway-keys/usage`). */
export const gatewayKeyUsageQuery = queryOptions({
  queryKey: ["gateway-keys", "usage"],
  queryFn: async () =>
    (await getJson("/api/gateway-keys/usage", gatewayKeyUsageListSchema)).usage,
});

const kindNames: Record<GatewayKey["kind"], string> = {
  agent: "Agent",
  communications: "Communications Agent",
  owner_tool: "Your tool",
  terminal: "Terminal",
};

const dayMs = 24 * 60 * 60 * 1000;

/** The keys' counts at a glance. */
function KeyStats({ keys }: { keys: readonly GatewayKey[] }) {
  const [now] = useState(() => Date.now());
  const stats = [
    ["Total keys", keys.length],
    ["Enabled keys", keys.filter(({ enabled }) => enabled).length],
    [
      "Used in the last day",
      keys.filter(
        ({ lastUsedAt }) =>
          lastUsedAt !== null && now - new Date(lastUsedAt).getTime() < dayMs,
      ).length,
    ],
  ] as const;
  return (
    <dl className="grid gap-4 sm:grid-cols-3" aria-label="API keys at a glance">
      {stats.map(([term, value]) => (
        // As compact as the analytics' stat tiles.
        <div key={term} className="rounded-xl border bg-card p-4 shadow-sm">
          <dt className="text-sm text-muted-foreground">{term}</dt>
          <dd className="mt-1 text-2xl font-semibold tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** How a key's Token Cap is set in a period: the office's, its own, none. */
const capModeOrder = ["office", "own", "unlimited"] as const;
type CapMode = (typeof capModeOrder)[number];

const capModeNames: Record<CapMode, string> = {
  office: "Office default",
  own: "Own limit",
  unlimited: "Unlimited",
};

const periodNames: Record<CapPeriod, string> = {
  daily: "Daily",
  monthly: "Monthly",
};

interface KeyFormValues {
  name: string;
  nickname: string;
  timeZone: string;
  access: GatewayKeyAccess;
  dailyMode: CapMode;
  dailyCap: string;
  monthlyMode: CapMode;
  monthlyCap: string;
  /** Every AI Provider, or only those ticked. */
  providersMode: "all" | "only";
  providers: string[];
  /** Whether web pages may use the key in a browser (ADR 0013). */
  browserMode: KeyBrowserAccess["mode"];
  /** The origins they may be on, one per line. */
  browserOrigins: string;
  /** Whether it looks MCP tools up when there are many (FR-774). */
  lookUpTools: boolean;
  /** Whether it may turn speech into text (Dictation PRD, FR-742). */
  transcription: boolean;
}

/** The key's Browser access, from the form. */
const browserAccessFrom = (values: KeyFormValues): unknown =>
  values.browserMode === "origins"
    ? {
        mode: "origins",
        origins: values.browserOrigins
          .split(/[\s,]+/)
          .filter((origin) => origin !== ""),
      }
    : { mode: values.browserMode };

/** Each Browser access, for people. */
const browserModeNames: Record<KeyBrowserAccess["mode"], string> = {
  off: "Off",
  origins: "Only these origins",
  any: "Any origin",
};

/** The AI Providers a key may use, from the form; null for all. */
const aiProvidersFrom = (values: KeyFormValues): string[] | null =>
  values.providersMode === "all" ? null : values.providers;

const sameAiProviders = (
  a: readonly string[] | null,
  b: KeyAiProviders,
): boolean =>
  a === null || b === null
    ? a === b
    : a.length === b.length && a.every((each) => b.includes(each as never));

const capModeOf = (cap: KeyTokenCap): CapMode =>
  cap === null ? "office" : cap === unlimitedTokenCap ? "unlimited" : "own";

/** A period's cap as the form shows it: the tokens of its own limit. */
const capFieldOf = (cap: KeyTokenCap): string =>
  typeof cap === "number" ? String(cap) : "";

/** A period's cap from the form; a number of tokens unless it is not one. */
const capFrom = (mode: CapMode, tokens: string): KeyTokenCap => {
  if (mode === "office") {
    return null;
  }
  if (mode === "unlimited") {
    return unlimitedTokenCap;
  }
  const trimmed = tokens.trim().replaceAll(",", "");
  return trimmed === "" ? Number.NaN : Number(trimmed);
};

/**
 * One key's name, who uses it (nickname and time zone) and, for one of the
 * Owner's tools, its access and its daily and monthly Token Caps: the
 * office's, its own, or unlimited. An Agent's key keeps its Agent's name,
 * only calls models, and is held to its Agent's caps. Giving an enabled
 * key UI access asks for a proof.
 */
function KeyForm({ gatewayKey }: { gatewayKey: GatewayKey }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const proof = useOwnerProof();
  const [problems, setProblems] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const ownerTool = gatewayKey.kind === "owner_tool";
  const valuesOf = (key: GatewayKey): KeyFormValues => ({
    name: key.name,
    nickname: key.profile.nickname,
    timeZone: key.profile.timeZone,
    access: key.access,
    dailyMode: capModeOf(key.tokenCaps.daily),
    dailyCap: capFieldOf(key.tokenCaps.daily),
    monthlyMode: capModeOf(key.tokenCaps.monthly),
    monthlyCap: capFieldOf(key.tokenCaps.monthly),
    providersMode: key.aiProviders === null ? "all" : "only",
    providers: [...(key.aiProviders ?? [])],
    browserMode: key.browserAccess.mode,
    browserOrigins:
      key.browserAccess.mode === "origins"
        ? key.browserAccess.origins.join("\n")
        : "",
    lookUpTools: key.lookUpTools,
    transcription: key.transcription,
  });
  const {
    register,
    handleSubmit,
    reset,
    control,
    formState: { isDirty, isSubmitting, dirtyFields },
  } = useForm<KeyFormValues>({ defaultValues: valuesOf(gatewayKey) });
  const id = (field: string) => `api-key-${gatewayKey.id}-${field}`;
  const access = useWatch({ control, name: "access" });
  const capModes: Record<CapPeriod, CapMode> = {
    daily: useWatch({ control, name: "dailyMode" }),
    monthly: useWatch({ control, name: "monthlyMode" }),
  };
  // The office's caps and what this tool used, to set its own against.
  const { data: officeUsage } = useQuery({
    ...officeTokenUsageQuery,
    enabled: ownerTool,
  });
  const providersMode = useWatch({ control, name: "providersMode" });
  const browserMode = useWatch({ control, name: "browserMode" });
  // The AI Providers set up (with an AI Account), and any the key names.
  const { data: aiProviderList } = useQuery({
    ...aiProvidersQuery,
    enabled: ownerTool,
  });
  const providerChoices = (aiProviderList ?? [])
    .filter(
      ({ aiProvider, hasAccount }) =>
        hasAccount === true ||
        (gatewayKey.aiProviders ?? []).includes(aiProvider),
    )
    .map(({ aiProvider }) => aiProvider);
  const toolUsage = officeUsage?.ownerTools.find(
    ({ ownerTool: name }) => name === gatewayKey.name,
  )?.usage;
  // After the change the key signs in, where before it did not.
  const givesUi =
    ownerTool &&
    gatewayKey.enabled &&
    gatewayKey.access !== "proxy_and_ui" &&
    access === "proxy_and_ui";
  // After it the key turns speech into text, where before it did not.
  const transcription = useWatch({ control, name: "transcription" });
  const givesTranscription =
    ownerTool &&
    gatewayKey.enabled &&
    !gatewayKey.transcription &&
    transcription;
  const needsProof = givesUi || givesTranscription;
  const zones = timeZones();
  if (!zones.includes(gatewayKey.profile.timeZone)) {
    zones.push(gatewayKey.profile.timeZone);
  }

  const onSubmit = async (values: KeyFormValues) => {
    setSaved(false);
    const profile = keyProfileSchema.safeParse({
      nickname: values.nickname,
      timeZone: values.timeZone,
    });
    const capsChanged =
      dirtyFields.dailyMode === true ||
      dirtyFields.dailyCap === true ||
      dirtyFields.monthlyMode === true ||
      dirtyFields.monthlyCap === true;
    const browserChanged =
      dirtyFields.browserMode === true ||
      (values.browserMode === "origins" && dirtyFields.browserOrigins === true);
    const chosenProviders = aiProvidersFrom(values);
    const providersChanged = !sameAiProviders(
      chosenProviders,
      gatewayKey.aiProviders,
    );
    const changes = gatewayKeyUpdateRequestSchema.safeParse({
      ...(dirtyFields.name === true ? { name: values.name } : {}),
      ...(dirtyFields.access === true ? { access: values.access } : {}),
      ...(capsChanged
        ? {
            tokenCaps: {
              daily: capFrom(values.dailyMode, values.dailyCap),
              monthly: capFrom(values.monthlyMode, values.monthlyCap),
            },
          }
        : {}),
      ...(providersChanged ? { aiProviders: chosenProviders } : {}),
      ...(browserChanged ? { browserAccess: browserAccessFrom(values) } : {}),
      ...(dirtyFields.lookUpTools === true
        ? { lookUpTools: values.lookUpTools }
        : {}),
      ...(dirtyFields.transcription === true
        ? { transcription: values.transcription }
        : {}),
    });
    const keyChanged =
      dirtyFields.name === true ||
      dirtyFields.access === true ||
      capsChanged ||
      providersChanged ||
      browserChanged ||
      dirtyFields.lookUpTools === true ||
      dirtyFields.transcription === true;
    const issues = [
      ...(profile.error?.issues ?? []),
      ...(ownerTool && keyChanged ? (changes.error?.issues ?? []) : []),
    ];
    if (!profile.success || issues.length > 0) {
      setProblems(issues.map(({ message }) => message));
      return;
    }
    setProblems([]);
    if (needsProof && !proof.ready()) {
      return;
    }
    const keyUrl = `/api/gateway-keys/${encodeURIComponent(gatewayKey.id)}`;
    let updated = gatewayKey;
    if (ownerTool && changes.success && keyChanged) {
      const response = await sendJson(
        "PATCH",
        keyUrl,
        needsProof ? { ...changes.data, ...proof.proof } : changes.data,
        session?.csrfToken,
      );
      if (!response.ok) {
        const error = await readApiError(response);
        if (!proof.refused(error)) {
          setProblems(problemsIn(error, "The key was not saved."));
        }
        return;
      }
      updated = gatewayKeySchema.parse(await response.json());
      proof.reset();
    }
    if (dirtyFields.nickname === true || dirtyFields.timeZone === true) {
      const response = await sendJson(
        "PUT",
        `${keyUrl}/profile`,
        profile.data,
        session?.csrfToken,
      );
      if (!response.ok) {
        setProblems(await problemsOf(response, "The key was not saved."));
        return;
      }
      updated = gatewayKeySchema.parse(await response.json());
    }
    setProblems([]);
    setSaved(true);
    reset(valuesOf(updated));
    queryClient.setQueryData(gatewayKeysQuery.queryKey, (keys) =>
      keys?.map((each) => (each.id === updated.id ? updated : each)),
    );
  };

  return (
    <form
      noValidate
      aria-label={`${gatewayKey.name}'s settings`}
      className="space-y-3"
      onSubmit={(event) => void handleSubmit(onSubmit)(event)}
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-2">
          <Label htmlFor={id("name")}>Name</Label>
          <Input
            id={id("name")}
            autoComplete="off"
            readOnly={!ownerTool}
            aria-describedby={ownerTool ? undefined : id("name-hint")}
            {...register("name")}
          />
          {!ownerTool && (
            <p id={id("name-hint")} className="text-xs text-muted-foreground">
              An Agent&apos;s key keeps its Agent&apos;s name.
            </p>
          )}
        </div>
        <div className="space-y-2">
          <Label htmlFor={id("nickname")}>Nickname</Label>
          <Input
            id={id("nickname")}
            autoComplete="off"
            {...register("nickname")}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor={id("time-zone")}>Time zone</Label>
          <select
            id={id("time-zone")}
            className={selectClass}
            {...register("timeZone")}
          >
            {zones.map((zone) => (
              <option key={zone} value={zone}>
                {timeZoneLabel(zone)}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-2">
          <Label htmlFor={id("access")}>Access</Label>
          <select
            id={id("access")}
            className={selectClass}
            disabled={!ownerTool}
            aria-describedby={id("access-hint")}
            {...register("access")}
          >
            {gatewayKeyAccessLevels.map((level) => (
              <option key={level} value={level}>
                {gatewayKeyAccessNames[level]}
              </option>
            ))}
          </select>
          <p id={id("access-hint")} className="text-xs text-muted-foreground">
            {ownerTool
              ? "With UI, the key also signs in to AI Office."
              : "An Agent's key only calls models."}
          </p>
        </div>
      </div>
      {ownerTool && (
        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-medium">Token limits</legend>
          {capPeriods.map((period) => (
            <div key={period} className="space-y-2">
              <Label htmlFor={id(`${period}-mode`)}>
                {periodNames[period]} limit
              </Label>
              <div className="flex gap-2">
                <select
                  id={id(`${period}-mode`)}
                  className={selectClass}
                  aria-describedby={id(`${period}-hint`)}
                  {...register(`${period}Mode`)}
                >
                  {capModeOrder.map((mode) => (
                    <option key={mode} value={mode}>
                      {capModeNames[mode]}
                    </option>
                  ))}
                </select>
                {capModes[period] === "own" && (
                  <Input
                    id={id(`${period}-cap`)}
                    aria-label={`${periodNames[period]} limit in tokens`}
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="Tokens"
                    {...register(`${period}Cap`)}
                  />
                )}
              </div>
              <p
                id={id(`${period}-hint`)}
                className="text-xs text-muted-foreground"
              >
                {capHint(capModes[period], period, officeUsage?.caps[period])}
                {toolUsage === undefined
                  ? ""
                  : ` Used ${period === "daily" ? "today" : "this month"}: ${formatTokens(toolUsage[period].tokens)} tokens.`}
              </p>
            </div>
          ))}
        </fieldset>
      )}
      {ownerTool && (
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">AI Providers</legend>
          <div className="flex flex-wrap gap-4">
            {(["all", "only"] as const).map((mode) => (
              <div key={mode} className="flex items-center gap-2">
                <input
                  id={id(`providers-${mode}`)}
                  type="radio"
                  value={mode}
                  className="size-4"
                  aria-describedby={id("providers-hint")}
                  {...register("providersMode")}
                />
                <Label htmlFor={id(`providers-${mode}`)}>
                  {mode === "all" ? "All AI Providers" : "Only these"}
                </Label>
              </div>
            ))}
          </div>
          {providersMode === "only" && (
            <div
              role="group"
              aria-label="AI Providers this key may use"
              className="flex flex-wrap gap-4"
            >
              {providerChoices.map((aiProvider) => (
                <div key={aiProvider} className="flex items-center gap-2">
                  <input
                    id={id(`provider-${aiProvider}`)}
                    type="checkbox"
                    value={aiProvider}
                    className="size-4"
                    {...register("providers")}
                  />
                  <Label htmlFor={id(`provider-${aiProvider}`)}>
                    {aiProvider}
                  </Label>
                </div>
              ))}
            </div>
          )}
          <p
            id={id("providers-hint")}
            className="text-xs text-muted-foreground"
          >
            {providersMode === "all"
              ? "Served by any AI Provider you have an AI Account for, now or later."
              : providerChoices.length === 0
                ? "Add an AI Account in AI Settings to choose its AI Provider."
                : "Served only by these AI Providers' AI Accounts; a Model of another's is refused."}
          </p>
        </fieldset>
      )}
      {ownerTool && (
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">Browser access</legend>
          <div className="flex flex-wrap gap-4">
            {(["off", "origins", "any"] as const).map((mode) => (
              <div key={mode} className="flex items-center gap-2">
                <input
                  id={id(`browser-${mode}`)}
                  type="radio"
                  value={mode}
                  className="size-4"
                  aria-describedby={id("browser-hint")}
                  {...register("browserMode")}
                />
                <Label htmlFor={id(`browser-${mode}`)}>
                  {browserModeNames[mode]}
                </Label>
              </div>
            ))}
          </div>
          {browserMode === "origins" && (
            <div className="space-y-1">
              <Label htmlFor={id("browser-origin-list")}>Origins</Label>
              <textarea
                id={id("browser-origin-list")}
                rows={3}
                autoComplete="off"
                spellCheck={false}
                placeholder={"http://localhost:4870\nhttps://you.github.io"}
                className="w-full rounded-md border bg-transparent p-2 font-mono text-xs"
                {...register("browserOrigins")}
              />
            </div>
          )}
          <p id={id("browser-hint")} className="text-xs text-muted-foreground">
            {browserMode === "off"
              ? "Web pages in a browser cannot use this key; tools, scripts and servers can."
              : browserMode === "origins"
                ? `Web pages on these origins may use this key from a browser: one per line, at most ${String(maxBrowserOrigins)}, such as https://you.github.io; http:// only for localhost.`
                : "Web pages on any origin may use this key from a browser."}{" "}
            {browserMode !== "off" &&
              "The page's scripts can read the key, so keep it for browser apps, with its own limits and AI Providers. Cookies are never accepted in its place."}
          </p>
        </fieldset>
      )}
      {ownerTool && (
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">MCP tools</legend>
          <div className="flex items-center gap-2">
            <input
              id={id("look-up-tools")}
              type="checkbox"
              className="size-4"
              aria-describedby={id("look-up-tools-hint")}
              {...register("lookUpTools")}
            />
            <Label htmlFor={id("look-up-tools")}>{toolSearchLabel}</Label>
          </div>
          <p
            id={id("look-up-tools-hint")}
            className="text-xs text-muted-foreground"
          >
            On, a tool allowed many MCP tools is given two in their place: one
            finds the tools it needs, the other uses them. Leave it off for a
            tool that searches for itself, as Claude Code does.
          </p>
        </fieldset>
      )}
      {ownerTool && (
        <div className="flex items-start gap-2">
          <input
            id={id("transcription")}
            type="checkbox"
            className="mt-0.5 size-4"
            aria-describedby={id("transcription-hint")}
            {...register("transcription")}
          />
          <div className="space-y-1">
            <Label htmlFor={id("transcription")}>
              May turn speech into text
            </Label>
            <p
              id={id("transcription-hint")}
              className="text-xs text-muted-foreground"
            >
              Lets it send sound files to /v1/audio/transcriptions, for any
              Model of yours that turns speech into text. It counts towards its
              Token Caps and your Spend Caps.
            </p>
          </div>
        </div>
      )}
      {needsProof && (
        <OwnerProofFields
          id={id("proof")}
          reason={
            givesUi
              ? "With UI access, the key signs in, so confirm it with the password you sign in with."
              : "Turning speech into text costs money, so confirm it with the password you sign in with."
          }
          state={proof}
        />
      )}
      <Problems problems={problems} />
      {saved && !isDirty && (
        <p role="status" className="text-sm">
          Saved.
        </p>
      )}
      <Button
        pending={isSubmitting}
        type="submit"
        size="sm"
        disabled={
          !isDirty ||
          isSubmitting ||
          session === undefined ||
          (needsProof && !proof.canProve)
        }
      >
        {isSubmitting ? "Saving…" : `Save ${gatewayKey.name}`}
      </Button>
    </form>
  );
}

/** What a period's cap setting means, for the hint under it. */
function capHint(
  mode: CapMode,
  period: CapPeriod,
  officeCap: number | undefined,
): string {
  const per = period === "daily" ? "a day" : "a month";
  switch (mode) {
    case "office":
      return officeCap === undefined
        ? "Held to the office's Token Cap."
        : `Held to the office's Token Cap: ${formatTokens(officeCap)} tokens ${per}.`;
    case "own":
      return `Its calls are refused once it has used this many tokens ${per}.`;
    case "unlimited":
      return "Never refused at a Token Cap.";
  }
}

/**
 * Enables or disables one of the Owner's tools' keys. Enabled again, a key
 * with UI access signs in, and one that may turn speech into text can spend
 * again, so either asks for a proof first.
 */
function EnableKey({ gatewayKey }: { gatewayKey: GatewayKey }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const proof = useOwnerProof();
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const signsIn = !gatewayKey.enabled && gatewayKey.access === "proxy_and_ui";
  const needsProof =
    signsIn || (!gatewayKey.enabled && gatewayKey.transcription);
  const toggle = async () => {
    setProblems([]);
    if (needsProof && !proof.ready()) {
      return;
    }
    setBusy(true);
    const response = await sendJson(
      "PATCH",
      `/api/gateway-keys/${encodeURIComponent(gatewayKey.id)}`,
      {
        enabled: !gatewayKey.enabled,
        ...(needsProof ? proof.proof : {}),
      },
      session?.csrfToken,
    );
    setBusy(false);
    if (!response.ok) {
      const error = await readApiError(response);
      if (!proof.refused(error)) {
        setProblems(problemsIn(error, "The key was not changed."));
      }
      return;
    }
    const updated = gatewayKeySchema.parse(await response.json());
    setProblems([]);
    setConfirming(false);
    proof.reset();
    queryClient.setQueryData(gatewayKeysQuery.queryKey, (keys) =>
      keys?.map((each) => (each.id === updated.id ? updated : each)),
    );
    // Disabling the key this session signed in with ends the session.
    await queryClient.invalidateQueries(sessionQuery);
  };
  if (confirming && needsProof) {
    return (
      <form
        noValidate
        aria-label={`Enable ${gatewayKey.name}`}
        className="w-full space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void toggle();
        }}
      >
        <p className="text-sm font-medium">
          Enabled, {gatewayKey.name}{" "}
          {signsIn
            ? "signs in to AI Office again."
            : "may turn speech into text again."}
        </p>
        <OwnerProofFields
          id={`api-key-${gatewayKey.id}-enable-proof`}
          reason={
            signsIn
              ? "The key signs in again, so confirm it with the password you sign in with."
              : "Turning speech into text costs money, so confirm it with the password you sign in with."
          }
          state={proof}
        />
        <Problems problems={problems} />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            size="sm"
            disabled={busy || session === undefined || !proof.canProve}
          >
            <Power aria-hidden />
            Yes, enable {gatewayKey.name}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setConfirming(false);
              setProblems([]);
              proof.reset();
            }}
          >
            Cancel
          </Button>
        </div>
      </form>
    );
  }
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={busy || session === undefined}
        onClick={() => {
          if (needsProof) {
            setConfirming(true);
          } else {
            void toggle();
          }
        }}
      >
        {gatewayKey.enabled ? <PowerOff aria-hidden /> : <Power aria-hidden />}
        {gatewayKey.enabled
          ? `Disable ${gatewayKey.name}`
          : `Enable ${gatewayKey.name}`}
      </Button>
      <Problems problems={problems} />
    </>
  );
}

/** Revokes an Owner tool's key, once the Owner confirms. */
function RevokeKey({ gatewayKey }: { gatewayKey: GatewayKey }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const [confirming, setConfirming] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const revoke = async () => {
    const response = await sendDelete(
      `/api/gateway-keys/${encodeURIComponent(gatewayKey.id)}`,
      session?.csrfToken,
    );
    if (!response.ok) {
      setProblems(await problemsOf(response, "The key was not revoked."));
      return;
    }
    await queryClient.invalidateQueries(gatewayKeysQuery);
  };
  return confirming ? (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="destructive"
        disabled={session === undefined}
        onClick={() => void revoke()}
      >
        Revoke {gatewayKey.name}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          setConfirming(false);
        }}
      >
        Cancel
      </Button>
      <Problems problems={problems} />
    </div>
  ) : (
    <Button
      size="sm"
      variant="outline"
      aria-label={`Revoke ${gatewayKey.name}`}
      onClick={() => {
        setConfirming(true);
      }}
    >
      <Trash2 aria-hidden />
      Revoke
    </Button>
  );
}

const integer = new Intl.NumberFormat("en-GB");
/** What a key's requests added up to. */
function KeyUsageFacts({ usage }: { usage: GatewayKeyUsage | undefined }) {
  const money = useMoney();
  const facts = [
    ["Requests", integer.format(usage?.requests ?? 0)],
    ["Input tokens", integer.format(usage?.inputTokens ?? 0)],
    ["Output tokens", integer.format(usage?.outputTokens ?? 0)],
    ["Estimated cost", formatMoney(usage?.estimatedCostUsd ?? 0, money)],
  ] as const;
  return (
    <dl
      aria-label="Usage"
      className="grid grid-cols-2 gap-3 rounded-md border p-3 text-sm sm:grid-cols-4"
    >
      {facts.map(([term, value]) => (
        <div key={term}>
          <dt className="text-muted-foreground">{term}</dt>
          <dd className="font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function KeyCard({
  gatewayKey,
  usage,
}: {
  gatewayKey: GatewayKey;
  usage: GatewayKeyUsage | undefined;
}) {
  const { timeZone } = gatewayKey.profile;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <h3>{gatewayKey.name}</h3>
          <Badge>{kindNames[gatewayKey.kind]}</Badge>
          <Badge tone="primary">
            {gatewayKeyAccessNames[gatewayKey.access]}
          </Badge>
          {!gatewayKey.enabled && <Badge tone="destructive">Disabled</Badge>}
        </CardTitle>
        <CardDescription>
          <span className="font-mono">{gatewayKey.hint}…</span> · Made{" "}
          {new Date(gatewayKey.createdAt).toLocaleDateString()} ·{" "}
          {lastUsed(gatewayKey)} ·{" "}
          {timeZone === defaultTimeZone ? "British time" : timeZone}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <KeyUsageFacts usage={usage} />
        <KeyForm gatewayKey={gatewayKey} />
        {gatewayKey.kind === "owner_tool" && (
          <CallerMcpServers kind="key" id={gatewayKey.id} />
        )}
        {gatewayKey.kind === "owner_tool" && (
          <div className="flex flex-wrap items-start gap-2">
            <EnableKey gatewayKey={gatewayKey} />
            <RevokeKey gatewayKey={gatewayKey} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** API Key Management (`/api-keys`). */
export function ApiKeysPage() {
  const queryClient = useQueryClient();
  const keys = useQuery(gatewayKeysQuery);
  const usage = useQuery(gatewayKeyUsageQuery);
  const { data: session } = useQuery(sessionQuery);
  return (
    <section className="space-y-6">
      <PageHeader
        title="API Key Management"
        description={
          <>
            The keys that reach the AI Gateway: what each may do, what it has
            used, and who uses it, by nickname and time zone.
          </>
        }
      />
      {keys.isError && (
        <p role="alert" className="text-sm text-destructive">
          The API keys could not be loaded.
        </p>
      )}
      {keys.data !== undefined && <KeyStats keys={keys.data} />}
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Make an API key</h2>
          </CardTitle>
          <CardDescription>
            For one of your own tools. It is shown once, when it is made.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <CreateForm
            csrfToken={session?.csrfToken}
            onCreated={() => queryClient.invalidateQueries(gatewayKeysQuery)}
          />
        </CardContent>
      </Card>
      <OwnerPasswords />
      <Passkeys />
      <section aria-labelledby="your-api-keys" className="space-y-4">
        <h2 id="your-api-keys" className="text-lg font-semibold">
          Your API keys
        </h2>
        {keys.data?.map((key) => (
          <KeyCard
            key={key.id}
            gatewayKey={key}
            usage={usage.data?.find(
              ({ gatewayKeyId }) => gatewayKeyId === key.id,
            )}
          />
        ))}
      </section>
    </section>
  );
}
