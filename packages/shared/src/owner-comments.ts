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
