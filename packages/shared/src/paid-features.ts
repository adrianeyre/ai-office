import { z } from "zod";

import { currencyCodes } from "./currency.ts";

// Paid Features (their PRD, FR-696 to FR-704): the optional features that
// can cost money, each with a switch, off at first, and a monthly limit of
// its own. Texts and Calls share one limit, in money; the others are
// limited in tokens, or Dictation, whose Models may be billed by the
// minute, in either. What a Model uses counts towards every Token Cap and
// Spend Cap that applies too. Months are the Office's, in its time zone.
// The orchestrator, the AI Gateway, the server and the web app share these.

export const paidFeatures = [
  "telegram",
  "texts",
  "calls",
  "dictation",
  "webhook_hooks",
  "skill_proposals",
] as const;
export type PaidFeature = (typeof paidFeatures)[number];

export const paidFeatureNames: Record<PaidFeature, string> = {
  telegram: "Telegram",
  texts: "Texts",
  calls: "Calls",
  dictation: "Dictation",
  webhook_hooks: "Webhook Hooks",
  skill_proposals: "Skill Proposals",
};

/** What each costs money for (FR-703). */
export const paidFeatureCosts: Record<PaidFeature, string> = {
  telegram:
    "Tokens, for the Manager's answers to what you ask it from Telegram.",
  texts: "Each text, on your Twilio account.",
  calls: "Each minute of a call, on your Twilio account.",
  dictation: "The Model that turns your speech into text.",
  webhook_hooks: "Tokens, for one Model call each time a webhook runs a Hook.",
  skill_proposals:
    "Tokens, for the part of the weekly run that looks for steps to make a Skill of.",
};

/** Whose limits there are: Texts and Calls share one (FR-699). */
export const paidFeatureGroups = [
  "telegram",
  "texts_and_calls",
  "dictation",
  "webhook_hooks",
  "skill_proposals",
] as const;
export type PaidFeatureGroup = (typeof paidFeatureGroups)[number];

export const paidFeatureGroupOf = (feature: PaidFeature): PaidFeatureGroup =>
  feature === "texts" || feature === "calls" ? "texts_and_calls" : feature;

export const paidFeaturesIn = (
  group: PaidFeatureGroup,
): readonly PaidFeature[] =>
  paidFeatures.filter((feature) => paidFeatureGroupOf(feature) === group);

/** Whose limit it is, as the Owner is told: "Texts and Calls". */
export const paidFeatureGroupName = (group: PaidFeatureGroup): string =>
  paidFeaturesIn(group)
    .map((feature) => paidFeatureNames[feature])
    .join(" and ");

export const paidFeatureUnits = ["tokens", "money"] as const;
export type PaidFeatureUnit = (typeof paidFeatureUnits)[number];

/** What a limit may be given in, the first by default. */
export const paidFeatureUnitsOf = (
  group: PaidFeatureGroup,
): readonly PaidFeatureUnit[] =>
  group === "texts_and_calls"
    ? ["money"]
    : group === "dictation"
      ? ["money", "tokens"]
      : ["tokens"];

/** A monthly limit, as the Owner gives it. */
export const paidFeatureLimitSchema = z.discriminatedUnion(
  "unit",
  [
    z.strictObject({
      unit: z.literal("tokens"),
      tokens: z
        .number({ error: "Give the limit as a number of tokens." })
        .int({ error: "Give the limit as a whole number of tokens." })
        .positive({ error: "The limit must be more than 0." })
        .max(1_000_000_000_000, { error: "That limit is too high." }),
    }),
    z.strictObject({
      unit: z.literal("money"),
      amount: z
        .number({ error: "Give the limit as an amount of money." })
        .positive({ error: "The limit must be more than 0." })
        .max(1_000_000_000, { error: "That limit is too high." }),
      currency: z.enum(currencyCodes, {
        error: "Give the limit in a currency AI Office knows.",
      }),
    }),
  ],
  { error: "Give a limit first." },
);
export type PaidFeatureLimit = z.infer<typeof paidFeatureLimitSchema>;

/**
 * The body of `PUT /api/office/paid-features/:feature`. Turning one on
 * needs a limit: the one given, or the one it has (FR-699).
 */
export const paidFeatureRequestSchema = z.strictObject({
  enabled: z.boolean(),
  limit: paidFeatureLimitSchema.optional(),
});
export type PaidFeatureRequest = z.infer<typeof paidFeatureRequestSchema>;

const limitViewSchema = z.discriminatedUnion("unit", [
  z.object({ unit: z.literal("tokens"), tokens: z.number() }),
  z.object({
    unit: z.literal("money"),
    amount: z.number(),
    currency: z.string(),
    /** What it was worth in US dollars on the day it was set. */
    usd: z.number(),
  }),
]);
export type PaidFeatureLimitView = z.infer<typeof limitViewSchema>;

export const paidFeatureViewSchema = z.object({
  feature: z.enum(paidFeatures),
  enabled: z.boolean(),
  /** Whether the last configuration imported had it on (FR-697). */
  importedOn: z.boolean(),
  /** The limit it has, which Texts and Calls share; null for none yet. */
  limit: limitViewSchema.nullable(),
  /** What it used this month, on its own. */
  used: z.object({ tokens: z.number(), usd: z.number() }),
  /** What all that share its limit used this month. */
  usedOfLimit: z.object({ tokens: z.number(), usd: z.number() }),
  /** What it still needs before it can be turned on, a sentence each. */
  needs: z.array(z.string()),
});
export type PaidFeatureView = z.infer<typeof paidFeatureViewSchema>;

/** The body of `GET /api/office/paid-features`, and of each change's answer. */
export const paidFeaturesSchema = z.object({
  features: z.array(paidFeatureViewSchema),
  /** When this month ends, and use starts again from nothing. */
  resetsAt: z.iso.datetime({ offset: true }),
  timeZone: z.string(),
});
export type PaidFeatures = z.infer<typeof paidFeaturesSchema>;

/** Where the card is, for links. */
export const paidFeaturesPath = "/general-settings#paid-features";
