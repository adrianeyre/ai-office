import { z } from "zod";

import { pipelineStages } from "./pipeline.ts";

// Owner Comments (Steering work in flight PRD, FR-181 to FR-187; ADR
// 0022): a comment on a Floor's issue or pull request steers its work when
// GitHub reports its author as the Owner login, it starts with
// `@ai-office`, and it was created after the issue entered the pipeline.
// Only its text as created counts. The server and the web app share these.

/** What an Owner Comment starts with: any case, after leading whitespace. */
export const ownerCommentPrefix = "@ai-office";

/**
 * `@ai-office` at the start, after any whitespace, in any case, and not as
 * the start of a longer name such as `@ai-office-bot`.
 */
const prefixPattern = /^\s*@ai-office(?![\w-])/i;

/**
 * What the Owner asked for, when `body` starts with `@ai-office`: the text
 * after the prefix, trimmed. Undefined when it does not.
 */
export function ownerCommentText(body: string): string | undefined {
  const match = prefixPattern.exec(body);
  return match === null ? undefined : body.slice(match[0].length).trim();
}

/**
 * Where a comment was written: on an issue or pull request, as a review's
 * body, or as an inline review comment on one line of a pull request.
 */
export const ownerCommentKinds = [
  "comment",
  "review",
  "review-comment",
] as const;
export type OwnerCommentKind = (typeof ownerCommentKinds)[number];

/**
 * What AI Office did with an Owner Comment, as its `owner.comment` event
 * says (FR-187): `recorded` and no more, until the issue's place decides
 * more; `answered_triage` when it was the Owner's answer to triage's
 * questions (FR-183); `sent_back` when it sent the work back to the coder
 * (FR-184); `nothing_to_send_back` when the issue was ready to merge,
 * merged or closed (FR-186); `failed` when acting on it went wrong.
 */
export const ownerCommentActions = [
  "recorded",
  "answered_triage",
  "sent_back",
  "nothing_to_send_back",
  "failed",
] as const;
export type OwnerCommentAction = (typeof ownerCommentActions)[number];

/** How much of an Owner Comment its event keeps, redacted (FR-187). */
export const maxOwnerCommentEventText = 500;

/**
 * What heads the note the App posts on the pull request when the Owner
 * sends a `needs-human` pull request back to the coder from AI Office
 * (FR-189). GitHub keeps the record; the comment is never read again as
 * an Owner Comment.
 */
export const ownerNoteHeading = "From the Owner, via AI Office:";

/** Whether a comment's text is the App's record of a note from AI Office. */
export const isOwnerNoteFromAiOffice = (body: string): boolean =>
  body.trimStart().startsWith(ownerNoteHeading);

/** The most a note sent back to the coder from AI Office may say (FR-189). */
export const maxOwnerNote = 2000;

/**
 * The body of `POST /api/floors/:floorId/issues/:issue/send-back`: "Send
 * back to the coder" (FR-189), with what the coder is to do.
 */
export const sendBackToCoderRequestSchema = z.object({
  note: z
    .string()
    .trim()
    .min(1, "Say what the coder is to do.")
    .max(maxOwnerNote, `A note is at most ${String(maxOwnerNote)} characters.`),
});
export type SendBackToCoderRequest = z.infer<
  typeof sendBackToCoderRequestSchema
>;

/** What `POST /api/floors/:floorId/issues/:issue/send-back` answers. */
export const sendBackToCoderResponseSchema = z.object({
  /** Where the issue was sent back from: `needs-human`. */
  from: z.enum(pipelineStages),
  /** Back at `needs-work` at once, or once the step running on it ends. */
  when: z.enum(["now", "after_step"]),
});
export type SendBackToCoderResponse = z.infer<
  typeof sendBackToCoderResponseSchema
>;

/** Why "Send back to the coder" was refused. */
export const sendBackErrorCodes = {
  /** The issue is not at `needs-human`: nothing was sent back. */
  notNeedsHuman: "not_needs_human",
} as const;
