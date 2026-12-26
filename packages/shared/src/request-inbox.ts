import { z } from "zod";

// The Request Inbox (Request inbox PRD, FR-347 to FR-354; ADR 0029): issues
// other people opened on a Floor's repository, which the Owner adopts in
// their own words or dismisses. No Agent is given one.

/** The most requests dismissed at once (FR-353). */
export const maxDismissedRequests = 100;
export const maxAdoptedTitleLength = 200;
export const maxAdoptedBodyLength = 20_000;

/** An issue somebody else opened. Its text is untrusted: show it as text. */
export const inboxRequestSchema = z.object({
  issue: z.number().int().positive(),
  url: z.string(),
  title: z.string(),
  body: z.string(),
  /** Whether `body` was cut to length: the rest is on GitHub. */
  cut: z.boolean(),
  /** The login of whoever opened it. */
  author: z.string(),
  createdAt: z.string().nullable(),
});
export type InboxRequest = z.infer<typeof inboxRequestSchema>;

/** `GET /api/floors/:floorId/requests`, newest first. */
export const requestInboxSchema = z.object({
  requests: z.array(inboxRequestSchema),
});
export type RequestInbox = z.infer<typeof requestInboxSchema>;

/** `POST /api/floors/:floorId/requests/:issue/adopt`: the Owner's own words. */
export const adoptRequestSchema = z.strictObject({
  title: z
    .string()
    .trim()
    .min(1, { error: "Give the issue a title." })
    .max(maxAdoptedTitleLength, {
      error: `The title is at most ${String(maxAdoptedTitleLength)} characters.`,
    }),
  body: z
    .string()
    .trim()
    .min(1, { error: "Say what you want done." })
    .max(maxAdoptedBodyLength, {
      error: `The description is at most ${String(maxAdoptedBodyLength)} characters.`,
    }),
  /** Whether the reporter gets one comment saying it was taken up (FR-352). */
  tellReporter: z.boolean(),
});
export type AdoptRequest = z.infer<typeof adoptRequestSchema>;

export const adoptedRequestSchema = z.object({
  /** The new issue, in the Owner's words. */
  issue: z.number().int().positive(),
  url: z.string(),
  /** Whether the reporter was told; null when the Owner chose not to. */
  reporterTold: z.boolean().nullable(),
});
export type AdoptedRequest = z.infer<typeof adoptedRequestSchema>;

/** `POST /api/floors/:floorId/requests/dismiss`. */
export const dismissRequestsSchema = z.strictObject({
  issues: z
    .array(z.number().int().positive())
    .min(1, { error: "Choose at least one request." })
    .max(maxDismissedRequests, {
      error: `Dismiss at most ${String(maxDismissedRequests)} at once.`,
    }),
});
export type DismissRequests = z.infer<typeof dismissRequestsSchema>;

export const requestInboxErrorCodes = {
  /** It is not in the inbox, or not any more. */
  notFound: "request_not_found",
  /** The Owner's words hold something shaped like a credential. */
  credential: "request_holds_credential",
} as const;
export type RequestInboxErrorCode =
  (typeof requestInboxErrorCodes)[keyof typeof requestInboxErrorCodes];
