import { z } from "zod";

import { ownerUrl } from "./internal-hosts.ts";

// Production Watch (its PRD, FR-449 to FR-462; ADR 0032): the errors AI
// Office reads from the Floor's Sentry project, and the issues it files for
// them. The server, the orchestrator and the web app share these.

/** The label of an issue filed for a Production Error (FR-455). */
export const productionErrorLabel = {
  name: "production-error",
  color: "b60205",
  description: "An error seen in production, filed by AI Office",
} as const;

export const defaultSentryAddress = "https://sentry.io";
export const defaultDailyErrorLimit = 5;
export const maxDailyErrorLimit = 20;

const slug = (what: string) =>
  z
    .string({ error: `Give the ${what}.` })
    .trim()
    .min(1, { error: `Give the ${what}.` })
    .max(100, { error: `Use at most 100 characters for the ${what}.` })
    .regex(/^[A-Za-z0-9][\w.-]*$/, {
      error: `The ${what} is as Sentry's own addresses have it, without spaces.`,
    });

/**
 * The address of a service's own server, without a path's final slash. Its
 * form only: one kept is shown whatever hosts are allowed by now, and one
 * the Owner gives is checked with `ownerUrl` too (ADR 0007).
 */
export const serviceAddressSchema = (what: string) =>
  z
    .url({ protocol: /^https?$/, error: `${what} is an https address.` })
    .max(300, { error: `Use at most 300 characters for ${what}.` })
    .refine(
      (value) => {
        // One that is no address is refused above.
        if (!URL.canParse(value)) {
          return true;
        }
        const { username, password, search, hash } = new URL(value);
        return `${username}${password}${search}${hash}` === "";
      },
      {
        error: `${what} is a plain address: no user name, query or fragment.`,
      },
    )
    .transform((value) => value.replace(/\/+$/, ""));

/** What the Owner chose to watch. */
const watchSettings = z.strictObject({
  address: serviceAddressSchema("Sentry's address"),
  organization: slug("organisation"),
  project: slug("project"),
  environment: z
    .string({ error: "Give the environment." })
    .trim()
    .min(1, { error: "Give the environment." })
    .max(64, { error: "Use at most 64 characters for the environment." })
    .regex(/^[^\n\r/]+$/, { error: "An environment is one line, with no /." }),
  /** The most issues filed in a day (FR-454). */
  dailyLimit: z
    .number({ error: "The limit is a whole number from 1 to 20." })
    .int({ error: "The limit is a whole number from 1 to 20." })
    .min(1, { error: "The limit is at least 1." })
    .max(maxDailyErrorLimit, { error: "The limit is at most 20." }),
});
/** As kept; null watches nothing. */
export const productionWatchSettingsSchema = watchSettings.nullable();
/** As the Owner gives it: the address follows ADR 0007. */
export const productionWatchChoiceSchema = watchSettings
  .extend({
    address: watchSettings.shape.address.superRefine(
      ownerUrl("Sentry's address"),
    ),
  })
  .nullable();
export type ProductionWatchSettings = NonNullable<
  z.infer<typeof productionWatchSettingsSchema>
>;

/** A service's token, as the Owner gives it: never sent back. */
export const serviceTokenSchema = z
  .string({ error: "Give the token." })
  .trim()
  .min(8, { error: "That is too short for a token." })
  .max(4096, { error: "Use at most 4096 characters for the token." })
  .regex(/^[\x21-\x7e]+$/, { error: "A token has no spaces." });

/** The services a Floor may have a token for. */
export const floorServices = ["sentry", "unleash"] as const;
export type FloorService = (typeof floorServices)[number];

/** `PUT /api/floors/:floorId/service-tokens/:service`. */
export const serviceTokenRequestSchema = z.strictObject({
  token: serviceTokenSchema,
});

export const serviceTokenErrorCodes = {
  /** The service is not set up on the Floor, so there is no address. */
  notConfigured: "service_not_configured",
  notFound: "service_not_found",
} as const;
export type ServiceTokenErrorCode =
  (typeof serviceTokenErrorCodes)[keyof typeof serviceTokenErrorCodes];

/** The answer of a **Test**. */
export const connectionTestSchema = z.object({
  works: z.boolean(),
  message: z.string(),
});
export type ConnectionTest = z.infer<typeof connectionTestSchema>;

const time = z.iso.datetime({ offset: true });

/** A pull request that may have caused an error: a guess (FR-458). */
export const errorSuspectSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  /** The file it changed that the error's frames name; null for none. */
  file: z.string().nullable(),
});
export type ErrorSuspect = z.infer<typeof errorSuspectSchema>;

/** `GET /api/floors/:floorId/production-watch`. */
export const productionWatchOverviewSchema = z.object({
  hasToken: z.boolean(),
  state: z.enum(["off", "no_token", "starting", "reading", "failing"]),
  /** Why the last reading failed; empty otherwise. */
  reason: z.string(),
  readAt: time.nullable(),
  /** New errors waiting for another day's limit. */
  waiting: z.number().int().nonnegative(),
  errors: z.array(
    z.object({
      id: z.string(),
      issue: z.number().int().positive(),
      url: z.string(),
      sentryUrl: z.string(),
      occurrences: z.number().int().nonnegative(),
      people: z.number().int().nonnegative(),
      lastSeen: time,
      suspects: z.array(errorSuspectSchema),
      /** Whether the suspects are of a Deployment, not only of a day. */
      certain: z.boolean(),
      /** The pull request the Owner says caused it; null until they do. */
      confirmed: z.number().int().positive().nullable(),
      closed: z.boolean(),
    }),
  ),
});
export type ProductionWatchOverview = z.infer<
  typeof productionWatchOverviewSchema
>;

/** The Owner's word on which pull request caused an error (FR-459). */
export const confirmCauseSchema = z.strictObject({
  pullRequest: z.number().int().positive().nullable(),
});

/**
 * What an Owner Comment on a Production Error's issue says of its cause
 * (FR-459): `@ai-office caused by #31`, or `@ai-office cause unknown`,
 * which is null. Undefined when it says something else.
 */
export function causeIn(text: string): number | null | undefined {
  const said = /^caused by #(\d{1,9})[.!]?$/i.exec(text.trim());
  if (said !== null) {
    const pullRequest = Number(said[1]);
    return pullRequest > 0 ? pullRequest : undefined;
  }
  return /^cause unknown[.!]?$/i.test(text.trim()) ? null : undefined;
}

/** The id of a Floor's Production Watch in its settings. */
export const productionWatchCardId = "production-watch";
export const floorProductionWatchPath = (floorId: string): string =>
  `/floor-settings/${encodeURIComponent(floorId)}#${productionWatchCardId}`;

/** The Notice that errors cannot be read: opens the settings. */
export const openProductionWatchAction = "production_watch_open";

export const productionWatchErrorCodes = {
  notConfigured: "production_watch_not_configured",
  notFound: "production_error_not_found",
  noToken: "production_watch_no_token",
  /** The pull request named is not one that merged. */
  notMerged: "production_watch_not_merged",
} as const;
export type ProductionWatchErrorCode =
  (typeof productionWatchErrorCodes)[keyof typeof productionWatchErrorCodes];
