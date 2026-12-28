import { z } from "zod";

import { phoneNumberSchema } from "./connections.ts";

// Texts and calls (their PRD, FR-720 to FR-738): what the server and the web
// app share of the Owner's number, the Phone PIN and when AI Office may ring.
// The Twilio account itself is a Connection (`connections.ts`).

/** The kinds of Notice that may ring (FR-724). None is ticked at first. */
export const callKinds = [
  "failed_deployments",
  "production_errors",
  "questions",
  "other_actions",
] as const;
export type CallKind = (typeof callKinds)[number];

export const callKindNames: Record<CallKind, string> = {
  failed_deployments: "Failed production Deployments",
  production_errors: "New Production Errors",
  questions: "Questions that hold work up",
  other_actions: "Every other action Notice",
};

/** Those the settings suggest. */
export const suggestedCallKinds: readonly CallKind[] = [
  "failed_deployments",
  "production_errors",
  "questions",
];

/** What a call came to (FR-738): never what was said on it. */
export const callResults = [
  "told",
  "nothing_waiting",
  "answered",
  "left_waiting",
  "not_answered",
  "ended_before_pin",
  "wrong_pin",
  "not_placed",
  "tested",
] as const;
export type CallResult = (typeof callResults)[number];

export const callResultText: Record<CallResult, string> = {
  told: "the Owner was told what waits",
  nothing_waiting: "nothing was waiting any more",
  answered: "the Owner answered by phone",
  left_waiting: "the question was left waiting",
  not_answered: "it was not answered",
  ended_before_pin: "it ended before the PIN was entered",
  wrong_pin: "it was ended after three wrong PINs",
  not_placed: "it could not be placed",
  tested: "the test call was answered",
};

/** How many digits the Phone PIN has (FR-722). */
export const phonePinLength = 6;

/** Whether every digit is the one before it plus `by`: 111111, 123456. */
const isRun = (digits: string, by: number): boolean =>
  Array.from(digits)
    .slice(1)
    .every(
      (digit, index) =>
        Number(digit) === (Number(digits[index]) + by + 10) % 10,
    );

/** A PIN anybody would try first: a repeat, a run or a repeated pair. */
export const isObviousPin = (pin: string): boolean =>
  isRun(pin, 0) ||
  isRun(pin, 1) ||
  isRun(pin, -1) ||
  pin === pin.slice(0, 2).repeat(3) ||
  pin === pin.slice(0, 3).repeat(2);

/** The body of `PUT …/phone/pin`. */
export const phonePinRequestSchema = z.strictObject({
  pin: z
    .string({ error: "Give a PIN of 6 digits." })
    .regex(/^\d{6}$/, { error: "Give a PIN of 6 digits." })
    .refine((pin) => !isObviousPin(pin), {
      error:
        "That PIN is too easy to guess. Avoid repeats and runs, such as 111111 and 123456.",
    }),
});

/** The body of `PUT …/phone/number`: a code is sent to it. */
export const phoneNumberRequestSchema = z.strictObject({
  number: phoneNumberSchema,
});

/** The body of `POST …/phone/confirm`. */
export const phoneCodeRequestSchema = z.strictObject({
  code: z
    .string({ error: "Give the code from the text." })
    .trim()
    .regex(/^\d{6}$/, { error: "The code has 6 digits." }),
});

const price = (what: string) =>
  z
    .number({ error: `Give the price of ${what} in US dollars.` })
    .positive({ error: "The price must be more than 0." })
    .max(10, { error: "That price is too high." })
    .nullable();
const wholeNumber = (most: number, error: string) =>
  z.number({ error }).int({ error }).min(0, { error }).max(most, { error });

/** The body of `PATCH …/phone`: any of the settings. */
export const phoneSettingsRequestSchema = z
  .strictObject({
    callKinds: z
      .array(z.enum(callKinds))
      .transform((kinds) => callKinds.filter((kind) => kinds.includes(kind))),
    /** How long a Notice waits before it rings, in minutes (FR-725). */
    waitMinutes: wholeNumber(240, "Wait from 0 to 240 minutes."),
    callsPerDay: wholeNumber(50, "Allow from 0 to 50 calls a day."),
    textsPerDay: wholeNumber(200, "Allow from 0 to 200 texts a day."),
    textPriceUsd: price("a text"),
    callMinutePriceUsd: price("a minute's call"),
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, {
    error: "Change at least one setting.",
  });
export type PhoneSettingsRequest = z.infer<typeof phoneSettingsRequestSchema>;

/** The body of `GET /api/connections/:connectionId/phone`. */
export const phoneInfoSchema = z.object({
  /** The Owner's number: its last three digits, and never more (FR-721). */
  number: z.object({ hint: z.string(), confirmed: z.boolean() }).nullable(),
  /** When the code sent to it stops working; null for none. */
  codeExpiresAt: z.iso.datetime({ offset: true }).nullable(),
  pinSet: z.boolean(),
  callKinds: z.array(z.enum(callKinds)),
  waitMinutes: z.number(),
  callsPerDay: z.number(),
  textsPerDay: z.number(),
  textPriceUsd: z.number().nullable(),
  callMinutePriceUsd: z.number().nullable(),
  /** Why calls only tell, and cannot ask; null when they can (FR-736). */
  onlyTells: z.string().nullable(),
});
export type PhoneInfo = z.infer<typeof phoneInfoSchema>;

/** Where Twilio fetches each step of a call, under PUBLIC_URL (FR-735). */
export const phoneCallPath = "/api/phone/calls";
