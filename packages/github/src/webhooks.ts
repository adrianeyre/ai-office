import { createHmac, timingSafeEqual } from "node:crypto";

// GitHub App webhooks (PRD FR-8): GitHub POSTs each event to the App's
// webhook URL, signing the raw body with the App's webhook secret
// (HMAC-SHA256, hex, in `X-Hub-Signature-256` as `sha256=…`). A delivery is
// believed only when that signature matches; anything else is refused
// before its body is read as JSON.

/** The header GitHub signs each delivery's body in. */
export const webhookSignatureHeader = "x-hub-signature-256";
/** The header naming the delivery's event, such as `issues`. */
export const webhookEventHeader = "x-github-event";
/** The header carrying the delivery's own id, for the logs. */
export const webhookDeliveryHeader = "x-github-delivery";

/** The `X-Hub-Signature-256` value GitHub sends for `body`. */
export function signWebhook(secret: string, body: string | Uint8Array): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

/**
 * Whether `signature` is GitHub's signature of `body` with `secret`,
 * compared in constant time. A missing or malformed signature is not.
 */
export function verifyWebhookSignature(
  secret: string,
  body: string | Uint8Array,
  signature: string | undefined,
): boolean {
  if (secret === "" || signature === undefined) {
    return false;
  }
  const given = signature.trim().toLowerCase();
  if (!/^sha256=[0-9a-f]{64}$/.test(given)) {
    return false;
  }
  return timingSafeEqual(
    Buffer.from(signWebhook(secret, body)),
    Buffer.from(given),
  );
}

/** What AI Office reads of a delivery's payload. */
export interface WebhookPayload {
  /** What happened, such as `labeled`; absent for events without one. */
  readonly action?: string;
  /** `owner/name` of the repository it happened in, if any. */
  readonly repository?: string;
  /** The label a `labeled`, `unlabeled` or `label` event is about. */
  readonly label?: string;
  /** The number of the issue an `issues` event is about. */
  readonly issue?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const stringAt = (
  record: Record<string, unknown>,
  key: string,
  inner?: string,
): string | undefined => {
  const value = record[key];
  if (inner === undefined) {
    return typeof value === "string" ? value : undefined;
  }
  return isRecord(value) && typeof value[inner] === "string"
    ? value[inner]
    : undefined;
};

/**
 * Reads a delivery's JSON body (once its signature is verified). Undefined
 * when the body is not a JSON object.
 */
export function parseWebhookPayload(
  body: string | Uint8Array,
): WebhookPayload | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      typeof body === "string" ? body : Buffer.from(body).toString("utf8"),
    );
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) {
    return undefined;
  }
  const action = stringAt(parsed, "action");
  const repository = stringAt(parsed, "repository", "full_name");
  const label = stringAt(parsed, "label", "name");
  const about = parsed["issue"];
  const issue = isRecord(about) ? about["number"] : undefined;
  return {
    ...(action === undefined ? {} : { action }),
    ...(repository === undefined ? {} : { repository }),
    ...(label === undefined ? {} : { label }),
    ...(Number.isSafeInteger(issue) ? { issue: issue as number } : {}),
  };
}

/** The kinds of comment GitHub delivers, and AI Office reads (ADR 0022). */
export type CommentKind = "comment" | "review" | "review-comment";

/**
 * A comment a delivery says was written: on an issue or pull request
 * (`issue_comment`), a review's body (`pull_request_review`), or an inline
 * review comment (`pull_request_review_comment`). Its text is as it was
 * written, as GitHub signed it.
 */
export interface WebhookComment {
  readonly kind: CommentKind;
  readonly id: number;
  /** GitHub's global id, for its GraphQL API. */
  readonly nodeId: string;
  /** The issue or pull request it is on. */
  readonly issue: number;
  /** Whether that is a pull request. */
  readonly onPullRequest: boolean;
  /** The login of whoever wrote it, as GitHub reports it. */
  readonly author: string;
  readonly body: string;
  readonly createdAt: string;
  readonly htmlUrl: string;
  /** An inline review comment's file. */
  readonly path?: string;
  /** An inline review comment's line, in the new version of the file. */
  readonly line?: number;
}

/** The action that writes a comment, by event: an edit never does. */
const commentWritten: Readonly<Record<string, string>> = {
  issue_comment: "created",
  pull_request_review: "submitted",
  pull_request_review_comment: "created",
};

const numberAt = (
  record: Record<string, unknown>,
  key: string,
): number | undefined => {
  const value = record[key];
  return typeof value === "number" && Number.isInteger(value)
    ? value
    : undefined;
};

/**
 * The comment a delivery of `event` (once its signature is verified) says
 * was written: an `issue_comment` or `pull_request_review_comment` that
 * was `created`, or a `pull_request_review` that was `submitted`.
 * Undefined for anything else, an edit or a deletion included, and for a
 * payload without what a comment needs.
 */
export function parseWebhookComment(
  event: string | undefined,
  body: string | Uint8Array,
): WebhookComment | undefined {
  const written = event === undefined ? undefined : commentWritten[event];
  if (written === undefined) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      typeof body === "string" ? body : Buffer.from(body).toString("utf8"),
    );
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || parsed["action"] !== written) {
    return undefined;
  }
  const kind: CommentKind =
    event === "issue_comment"
      ? "comment"
      : event === "pull_request_review"
        ? "review"
        : "review-comment";
  const comment = parsed[kind === "review" ? "review" : "comment"];
  const on = parsed[kind === "comment" ? "issue" : "pull_request"];
  if (!isRecord(comment) || !isRecord(on)) {
    return undefined;
  }
  const id = numberAt(comment, "id");
  const nodeId = stringAt(comment, "node_id");
  const issue = numberAt(on, "number");
  const author = stringAt(comment, "user", "login");
  const createdAt = stringAt(
    comment,
    kind === "review" ? "submitted_at" : "created_at",
  );
  const htmlUrl = stringAt(comment, "html_url");
  // A review with no body has `null`: it is an empty one.
  const text = comment["body"] === null ? "" : stringAt(comment, "body");
  if (
    id === undefined ||
    nodeId === undefined ||
    issue === undefined ||
    author === undefined ||
    createdAt === undefined ||
    htmlUrl === undefined ||
    text === undefined
  ) {
    return undefined;
  }
  const path =
    kind === "review-comment" ? stringAt(comment, "path") : undefined;
  const line =
    kind === "review-comment"
      ? (numberAt(comment, "line") ?? numberAt(comment, "original_line"))
      : undefined;
  return {
    kind,
    id,
    nodeId,
    issue,
    onPullRequest: kind !== "comment" || isRecord(on["pull_request"]),
    author,
    body: text,
    createdAt,
    htmlUrl,
    ...(path === undefined ? {} : { path }),
    ...(line === undefined ? {} : { line }),
  };
}
