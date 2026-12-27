import type { StagedRolloutSettings } from "@ai-office/shared";
import { z } from "zod";

// One flag in the Owner's Unleash, through its Admin API (Staged Rollouts
// PRD, FR-506, FR-513, FR-514; ADR 0035). The token may change every flag
// of its project, so the calls here are the few a Staged Rollout needs:
// read a flag, make one that is off, and set the percentage of its one
// gradual rollout in one environment. Its constraints, segments and
// variants go back as they came.

/** Unleash could not be asked, or would not; in words the Owner may see. */
export class UnleashError extends Error {
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "UnleashError";
    this.status = status;
  }
}

/** How a flag stands in the production environment. */
export type FlagState =
  | { readonly percent: number }
  /** It has rules that one percentage does not describe. */
  | { readonly unclear: string };

export interface UnleashClient {
  /** Reads what a Staged Rollout needs: what **Test** does. */
  test(): Promise<void>;
  /** The flag as it is now; undefined when there is none. */
  flag(name: string): Promise<FlagState | undefined>;
  /** Makes a flag, off in every environment. */
  create(name: string, description: string): Promise<void>;
  /** Sets its percentage in the environment; 0 turns it off there. */
  set(name: string, percent: number): Promise<void>;
}

const strategySchema = z.looseObject({
  id: z.string().optional(),
  name: z.string(),
  disabled: z.boolean().nullish(),
  parameters: z.record(z.string(), z.unknown()).nullish(),
});
type Strategy = z.infer<typeof strategySchema>;

const environmentSchema = z.object({
  enabled: z.boolean(),
  strategies: z.array(strategySchema).nullish(),
});
const featureSchema = z.object({ archived: z.boolean().nullish() });
const environmentsSchema = z.object({
  environments: z.array(z.object({ name: z.string() })),
});

const gradual = "flexibleRollout";
const maxBytes = 5_000_000;

export interface UnleashOptions {
  readonly settings: StagedRolloutSettings;
  readonly token: string;
  /** Follows ADR 0007: `ownerFetch`, but for tests. */
  readonly fetch: typeof fetch;
  readonly timeoutMs?: number;
}

const refusal = (status: number): string =>
  status === 401
    ? "Unleash refused the token: it may have been revoked."
    : status === 403
      ? "Unleash says that the token may not do that, or that the environment needs a change request."
      : status === 404
        ? "Unleash cannot find that."
        : status === 429
          ? "Unleash's rate limit was reached. Try again later."
          : status >= 300 && status < 400
            ? "Unleash's address sends its callers to another: give that one."
            : `Unleash answered with status ${String(status)}.`;

export function createUnleash(options: UnleashOptions): UnleashClient {
  const { settings, token } = options;
  const { address, project, environment } = settings;
  const api = `${address}/api/admin`;
  const features = `/projects/${encodeURIComponent(project)}/features`;
  const flagPath = (name: string) => `${features}/${encodeURIComponent(name)}`;
  const placePath = (name: string) =>
    `${flagPath(name)}/environments/${encodeURIComponent(environment)}`;

  const call = async (
    method: "GET" | "POST" | "PUT",
    path: string,
    body?: unknown,
  ): Promise<unknown> => {
    let response: Response;
    let text: string;
    try {
      response = await options.fetch(`${api}${path}`, {
        method,
        headers: {
          authorization: token,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        // The token goes to the address the Owner gave, and nowhere else.
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
      });
      text = await response.text();
    } catch (error) {
      const why =
        error instanceof Error && error.name === "InternalHostError"
          ? error.message
          : error instanceof Error && error.name === "TimeoutError"
            ? "it did not answer in time"
            : "the connection failed";
      throw new UnleashError(`Unleash could not be reached: ${why}.`);
    }
    if (!response.ok) {
      // Its own words are not repeated: they may hold anything.
      throw new UnleashError(refusal(response.status), response.status);
    }
    if (method !== "GET") {
      return undefined;
    }
    try {
      if (text.length > maxBytes) {
        throw new Error("too long");
      }
      return JSON.parse(text) as unknown;
    } catch {
      throw new UnleashError(
        "Unleash's answer was not one AI Office can read: is the address right?",
      );
    }
  };
  const read = <Value>(schema: z.ZodType<Value>, value: unknown): Value => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw new UnleashError(
        "Unleash's answer was not one AI Office can read: is the address right?",
      );
    }
    return parsed.data;
  };

  const place = async (name: string) => {
    const { enabled, strategies } = read(
      environmentSchema,
      await call("GET", placePath(name)),
    );
    return {
      enabled,
      // A disabled strategy is not used.
      used: (strategies ?? []).filter(({ disabled }) => disabled !== true),
    };
  };

  const percentOf = ({ parameters }: Strategy): number | undefined => {
    const rollout = Number(parameters?.["rollout"]);
    return Number.isInteger(rollout) && rollout >= 0 && rollout <= 100
      ? rollout
      : undefined;
  };
  const severalRules =
    "it has rules in Unleash that are not one gradual rollout, and AI Office changes only that";

  return {
    async test() {
      const { environments } = read(
        environmentsSchema,
        await call(
          "GET",
          `/environments/project/${encodeURIComponent(project)}`,
        ),
      );
      if (!environments.some(({ name }) => name === environment)) {
        throw new UnleashError(
          `Unleash's project “${project}” has no environment “${environment}”.`,
        );
      }
      await call("GET", features);
    },

    async flag(name) {
      let feature: { archived?: boolean | null | undefined };
      try {
        feature = read(featureSchema, await call("GET", flagPath(name)));
      } catch (error) {
        if (error instanceof UnleashError && error.status === 404) {
          return undefined;
        }
        throw error;
      }
      if (feature.archived === true) {
        return { unclear: "it is archived in Unleash" };
      }
      const { enabled, used } = await place(name);
      if (!enabled) {
        return { percent: 0 };
      }
      const [only] = used;
      if (only === undefined || used.length > 1) {
        return { unclear: severalRules };
      }
      const percent =
        only.name === gradual
          ? percentOf(only)
          : only.name === "default"
            ? 100
            : undefined;
      return percent === undefined ? { unclear: severalRules } : { percent };
    },

    async create(name, description) {
      await call("POST", features, { name, type: "release", description });
    },

    async set(name, percent) {
      if (percent === 0) {
        await call("POST", `${placePath(name)}/off`);
        return;
      }
      const { enabled, used } = await place(name);
      const [only] = used;
      if (used.length > 1 || (only !== undefined && only.name !== gradual)) {
        throw new UnleashError(`The flag was not changed: ${severalRules}.`);
      }
      if (only?.id === undefined) {
        await call("POST", `${placePath(name)}/strategies`, {
          name: gradual,
          disabled: false,
          constraints: [],
          segments: [],
          parameters: {
            rollout: String(percent),
            stickiness: "default",
            groupId: name,
          },
        });
      } else {
        // It replaces the whole of it: all that was there goes back.
        const { id } = only;
        const kept = Object.fromEntries(
          Object.entries(only).filter(
            ([key]) => !["id", "name", "featureName"].includes(key),
          ),
        );
        await call(
          "PUT",
          `${placePath(name)}/strategies/${encodeURIComponent(id)}`,
          {
            ...kept,
            disabled: false,
            parameters: { ...only.parameters, rollout: String(percent) },
          },
        );
      }
      // Last, so that nobody meets another percentage in between.
      if (!enabled) {
        await call("POST", `${placePath(name)}/on`);
      }
    },
  };
}
