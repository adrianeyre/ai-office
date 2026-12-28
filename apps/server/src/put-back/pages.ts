import {
  sameValue,
  valueAt,
  type ConfigChange,
  type EventOfType,
  type PutBackPage,
  type PutBackPlace,
} from "@ai-office/events";
import { defaultGitIdentity } from "@ai-office/shared";

// The settings pages a setting is put back through (Undo a settings change
// PRD, FR-216): for each, the route its page reads it from, and the route
// and body its page saves it with. Putting back sends that very request,
// so it is checked, refused and carried out as an edit there is.

export interface PageRequest {
  readonly method: "PUT" | "PATCH" | "DELETE";
  readonly url: string;
  readonly body?: unknown;
}

/** An event's setting whose earlier value was recorded in full. */
export type RecordedChange = Extract<ConfigChange, { before: unknown }>;

/** What a page is about: the event, and the groups of the setting's key. */
export interface PageSubject {
  readonly event: EventOfType<"config.changed">;
  readonly of: readonly string[];
}

/** One setting to return: its path in the page's body, and its value. */
export interface PutBackValue {
  readonly field: string;
  readonly value: unknown;
}

interface Page {
  /** The route the page reads its settings from. */
  readonly read: (subject: PageSubject) => string;
  /**
   * The settings in that route's answer, as the page's body has them;
   * undefined when what they are about is not there any more.
   */
  readonly settings: (body: unknown, subject: PageSubject) => unknown;
  /** A setting's value now, as events record it; by its path by default. */
  readonly value?: (settings: unknown, field: string) => unknown;
  /** The request that returns `values`, with the page's others kept. */
  readonly save: (
    settings: unknown,
    values: readonly PutBackValue[],
    subject: PageSubject,
  ) => PageRequest;
}

type JsonObject = Record<string, unknown>;

const objectOf = (value: unknown): JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : {};

/** `value` with `next` at `path`. */
function withValue(value: unknown, path: string, next: unknown): unknown {
  if (path === "") {
    return next;
  }
  const [first = "", ...rest] = path.split(".");
  const object = objectOf(value);
  return {
    ...object,
    [first]: withValue(object[first], rest.join("."), next),
  };
}

const withValues = (settings: unknown, values: readonly PutBackValue[]) =>
  values.reduce(
    (body, { field, value }) => withValue(body, field, value),
    settings,
  );

const pick = (body: unknown, keys: readonly string[]): JsonObject =>
  Object.fromEntries(
    Object.entries(objectOf(body)).filter(([key]) => keys.includes(key)),
  );

const path = (part: string | undefined) => encodeURIComponent(part ?? "");

/** An entry of the list `key` holds in `body`, found by `matches`. */
const entryOf = (
  body: unknown,
  key: string,
  matches: (entry: JsonObject) => boolean,
): JsonObject | undefined => {
  const list = objectOf(body)[key];
  return Array.isArray(list)
    ? (list as JsonObject[]).find((entry) => matches(entry))
    : undefined;
};

/** A page whose whole body is saved at once: read, changed and PUT. */
const whole = (url: string, keys?: readonly string[]): Page => ({
  read: () => url,
  settings: (body) => (keys === undefined ? body : pick(body, keys)),
  save: (settings, values) => ({
    method: "PUT",
    url,
    body: withValues(settings, values),
  }),
});

/**
 * A page that saves only what changed: a PATCH of the settings put back,
 * each whole (both Token Caps, say, when one is).
 */
const partial = (
  read: (subject: PageSubject) => string,
  save: (subject: PageSubject) => string,
  settings: Page["settings"],
): Page => ({
  read,
  settings,
  save: (current, values, subject) => ({
    method: "PATCH",
    url: save(subject),
    body: pick(
      withValues(current, values),
      values.map(({ field }) => field.split(".")[0] ?? ""),
    ),
  }),
});

const floorPath = ({ event }: PageSubject) =>
  `/api/floors/${path(event.floorId)}`;

const shownIdentity = (identity: unknown): string => {
  const { name, email } = objectOf(identity);
  return `${String(name)} <${String(email)}>`;
};

/**
 * The Office's Spend Caps, or a Floor's. A cap is recorded with what it was
 * worth in US dollars, which is worked out again as it is saved.
 */
const spendCaps = (
  url: (subject: PageSubject) => string,
  floorOf: (subject: PageSubject) => string | null,
): Page => ({
  read: () => "/api/office/spend-caps",
  settings: (body, subject) => {
    const floorId = floorOf(subject);
    const capOf = (period: string) => {
      const cap = entryOf(
        body,
        "caps",
        (each) => each["floorId"] === floorId && each["period"] === period,
      );
      return cap === undefined
        ? null
        : pick(cap, ["amount", "currency", "limitUsd"]);
    };
    return {
      daily: capOf("daily"),
      monthly: capOf("monthly"),
      ...(floorId === null ? pick(body, ["unpricedModels"]) : {}),
    };
  },
  save: (settings, values, subject) => {
    const body = objectOf(withValues(settings, values));
    const given = (cap: unknown) =>
      cap === null ? null : pick(cap, ["amount", "currency"]);
    return {
      method: "PUT",
      url: url(subject),
      body: {
        ...body,
        daily: given(body["daily"]),
        monthly: given(body["monthly"]),
      },
    };
  },
});

export const putBackPages: Readonly<Record<PutBackPage, Page>> = {
  gitIdentity: {
    read: () => "/api/office/git-identity",
    settings: (body) => body,
    // Recorded as Git writes it; null while it is the default.
    value: (settings) =>
      objectOf(settings)["isDefault"] === true ? null : shownIdentity(settings),
    save: (_settings, values) => {
      const shown = /^(.*) <(.*)>$/.exec(String(values[0]?.value));
      return {
        method: "PUT",
        url: "/api/office/git-identity",
        body:
          values[0]?.value === null
            ? defaultGitIdentity
            : { name: shown?.[1], email: shown?.[2] },
      };
    },
  },
  intake: whole("/api/office/intake"),
  sandboxes: whole("/api/office/sandboxes"),
  previews: whole("/api/office/previews", ["domain", "limit"]),
  officeTokenCaps: {
    ...whole("/api/office/token-caps"),
    settings: (body) => objectOf(body)["caps"],
  },
  headroomCheck: whole("/api/office/headroom-check"),
  toolSearch: whole("/api/office/tool-search"),
  officeSpendCaps: spendCaps(
    () => "/api/office/spend-caps",
    () => null,
  ),
  floorSpendCaps: spendCaps(
    (subject) => `${floorPath(subject)}/spend-caps`,
    ({ event }) => event.floorId ?? "",
  ),
  retention: whole("/api/office/retention"),
  promptBudget: whole("/api/office/prompt-budget"),
  decisionModel: whole("/api/office/decision-model"),
  dictation: whole("/api/office/dictation", ["model"]),
  ownerProfile: whole("/api/office/profile"),
  seasonalEvents: whole("/api/office/seasonal-events"),
  watchdog: {
    ...whole("/api/office/watchdog"),
    // An AI Provider without limits of its own has no entry.
    save: (settings, values) => {
      const body = objectOf(withValues(settings, values));
      return {
        method: "PUT",
        url: "/api/office/watchdog",
        body: {
          ...body,
          providers: Object.fromEntries(
            Object.entries(objectOf(body["providers"])).filter(
              ([, limits]) => limits !== null,
            ),
          ),
        },
      };
    },
  },
  currency: whole("/api/office/currency", ["currency", "manualRate"]),
  lobbyCast: {
    read: () => "/api/office/lobby-cast",
    settings: (body, { of }) => objectOf(body)[of[0] ?? ""],
    save: (_settings, values, { of }) => ({
      method: "PUT",
      url: `/api/office/lobby-cast/${path(of[0])}`,
      body: values[0]?.value,
    }),
  },
  aiProvider: {
    read: () => "/api/ai-providers",
    settings: (body, { of }) =>
      entryOf(body, "aiProviders", ({ aiProvider }) => aiProvider === of[0]),
    save: (_settings, values, { of }) => ({
      method: "PUT",
      url: `/api/ai-providers/${path(of[0])}`,
      body: { defaultModel: values[0]?.value },
    }),
  },
  webhooks: whole("/api/office/webhooks", ["enabled"]),
  requestBodies: whole("/api/office/request-bodies"),
  loadBalancing: whole("/api/office/load-balancing"),
  retries: whole("/api/office/retries"),
  usageThrottling: whole("/api/office/usage-throttling"),
  promptCache: whole("/api/office/prompt-cache"),
  autoRefresh: whole("/api/office/auto-refresh"),
  comboSettings: whole("/api/office/combos"),
  keepAlive: whole("/api/office/prompt-cache-keep-alive"),
  // Without its password, which stays while its username does.
  outboundProxy: {
    ...whole("/api/office/outbound-proxy", ["url", "username", "noProxy"]),
    save: (settings, values) => {
      const body = objectOf(withValues(settings, values));
      return {
        method: "PUT",
        url: "/api/office/outbound-proxy",
        // Turned off, it forgets its username, as on its page.
        body:
          body["url"] === null ? { url: null, noProxy: body["noProxy"] } : body,
      };
    },
  },
  modelPrice: {
    read: () => "/api/gateway/prices",
    // A Model with no price known is not listed, and has none.
    settings: (body, { of }) =>
      entryOf(body, "prices", ({ model }) => model === of[0]) ?? {
        price: null,
      },
    value: (settings) => objectOf(settings)["price"],
    save: (settings, values, { of }) => {
      const url = `/api/gateway/prices/${path(of[0])}`;
      const price = values[0]?.value ?? null;
      // The price it has without the Owner's own: that one goes.
      return price === null ||
        sameSetting(price, objectOf(settings)["standard"] ?? null)
        ? { method: "DELETE", url }
        : { method: "PUT", url, body: price };
    },
  },
  combo: partial(
    () => "/api/gateway/combos",
    ({ of }) => `/api/gateway/combos/${path(of[0])}`,
    (body, { of }) => entryOf(body, "combos", ({ id }) => id === of[0]),
  ),
  modelMapping: {
    read: () => "/api/gateway/model-mappings",
    settings: (body, { of }) => {
      const found = entryOf(body, "mappings", ({ id }) => id === of[0]);
      return found === undefined
        ? undefined
        : pick(found, ["from", "to", "aiProvider", "accountType"]);
    },
    save: (_settings, values, { of }) => ({
      method: "PUT",
      url: `/api/gateway/model-mappings/${path(of[0])}`,
      body: values[0]?.value,
    }),
  },
  aiAccount: partial(
    () => "/api/ai-accounts",
    ({ of }) => `/api/ai-accounts/${path(of[0])}`,
    (body, { of }) => entryOf(body, "accounts", ({ id }) => id === of[0]),
  ),
  floor: partial(floorPath, floorPath, (body) => body),
  dependencyUpkeep: {
    read: (subject) => `${floorPath(subject)}/dependency-upkeep`,
    settings: (body) => objectOf(body)["settings"],
    save: (settings, values, subject) => ({
      method: "PUT",
      url: `${floorPath(subject)}/dependency-upkeep/settings`,
      body: withValues(settings, values),
    }),
  },
  activities: {
    read: () => "/api/office/activities",
    settings: (body, { event }) =>
      objectOf(objectOf(body)["disabled"])[event.floorId ?? ""] ?? [],
    save: (_settings, values, subject) => ({
      method: "PUT",
      url: `${floorPath(subject)}/activities`,
      body: { disabled: values[0]?.value },
    }),
  },
  issueTokenCaps: {
    read: (subject) => `${floorPath(subject)}/token-usage`,
    // An issue with neither caps nor use is not listed.
    settings: (body, { of }) =>
      entryOf(body, "issues", ({ issue }) => String(issue) === of[0])?.[
        "caps"
      ] ?? {
        daily: null,
        monthly: null,
      },
    save: (settings, values, subject) => ({
      method: "PUT",
      url: `${floorPath(subject)}/issues/${path(subject.of[0])}/token-caps`,
      body: withValues(settings, values),
    }),
  },
  floorSkill: {
    read: (subject) => `${floorPath(subject)}/skills`,
    settings: (body, { of }) => {
      const roles = entryOf(body, "skills", ({ name }) => name === of[0])?.[
        "roles"
      ] as JsonObject | undefined;
      return roles?.[of[1] ?? ""];
    },
    save: (_settings, values, subject) => ({
      method: "PUT",
      url: `${floorPath(subject)}/skills/${path(subject.of[0])}/roles/${path(subject.of[1])}`,
      body: { enabled: values[0]?.value },
    }),
  },
  floorSecret: partial(
    (subject) => `${floorPath(subject)}/secrets`,
    (subject) => `${floorPath(subject)}/secrets/${path(subject.of[0])}`,
    (body, { of }) => entryOf(body, "secrets", ({ name }) => name === of[0]),
  ),
  agent: partial(
    (subject) => `${floorPath(subject)}/agents`,
    (subject) => `${floorPath(subject)}/agents/${path(subject.event.agentId)}`,
    (body, { event }) =>
      entryOf(body, "agents", ({ id }) => id === event.agentId),
  ),
  communicationsAgent: partial(
    () => "/api/communications-agent",
    () => "/api/communications-agent",
    (body) => body,
  ),
};

/** `value` with every object's keys in order, so two compare as equal. */
const ordered = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(ordered)
    : typeof value === "object" && value !== null
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, each]) => [key, ordered(each)]),
        )
      : value;

/** Whether two values of a setting are the same, whatever their keys' order. */
export const sameSetting = (a: unknown, b: unknown): boolean =>
  sameValue(ordered(a), ordered(b));

/** A setting's value now, as its events record it; null for none. */
export const currentValue = (
  { page, field }: PutBackPlace,
  settings: unknown,
): unknown => {
  const { value } = putBackPages[page];
  const found =
    value !== undefined
      ? value(settings, field)
      : field === ""
        ? settings
        : valueAt(settings, field);
  return found ?? null;
};
