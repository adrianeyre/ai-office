import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  parseWebhookComment,
  parseWebhookPayload,
  signWebhook,
  verifyWebhookSignature,
} from "./webhooks.ts";

// Webhook signatures (PRD FR-8): GitHub's HMAC-SHA256 of the raw body.

const secret = "a-webhook-secret-of-some-length";
const body = JSON.stringify({
  action: "labeled",
  zen: "Keep it logically awesome.",
});

describe("webhook signatures", () => {
  it("signs as GitHub does: sha256= and the hex HMAC of the raw body", () => {
    expect(signWebhook(secret, body)).toBe(
      `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
    );
    expect(signWebhook(secret, Buffer.from(body))).toBe(
      signWebhook(secret, body),
    );
  });

  it("accepts the right signature, in either case", () => {
    const signature = signWebhook(secret, body);
    expect(verifyWebhookSignature(secret, body, signature)).toBe(true);
    const upper = `sha256=${signature.slice("sha256=".length).toUpperCase()}`;
    expect(verifyWebhookSignature(secret, Buffer.from(body), upper)).toBe(true);
  });

  it("refuses a missing, malformed or wrong signature", () => {
    const right = signWebhook(secret, body);
    for (const signature of [
      undefined,
      "",
      "sha256=",
      "sha1=0123",
      right.slice(0, -1),
      `${right}0`,
      signWebhook("another-secret-entirely", body),
      // GitHub's older SHA-1 header's format is not accepted.
      `sha1=${createHmac("sha1", secret).update(body).digest("hex")}`,
    ]) {
      expect(verifyWebhookSignature(secret, body, signature)).toBe(false);
    }
  });

  it("refuses a body changed after signing", () => {
    const signature = signWebhook(secret, body);
    expect(verifyWebhookSignature(secret, `${body} `, signature)).toBe(false);
  });

  it("refuses everything without a secret", () => {
    expect(verifyWebhookSignature("", body, signWebhook("", body))).toBe(false);
  });
});

describe("webhook payloads", () => {
  it("reads the action, the repository and the label", () => {
    expect(
      parseWebhookPayload(
        JSON.stringify({
          action: "labeled",
          issue: { number: 7 },
          label: { name: "ai-office" },
          repository: { full_name: "adrianeyre/web-shop" },
        }),
      ),
    ).toEqual({
      action: "labeled",
      label: "ai-office",
      repository: "adrianeyre/web-shop",
    });
    expect(parseWebhookPayload(Buffer.from("{}"))).toEqual({});
  });

  it("is undefined for a body that is not a JSON object", () => {
    for (const text of ["", "not json", "[]", "null", "42"]) {
      expect(parseWebhookPayload(text)).toBeUndefined();
    }
  });
});

describe("comments in deliveries (ADR 0022)", () => {
  const owner = { login: "adrianeyre" };
  const repository = { full_name: "adrianeyre/web-shop" };

  it("reads an issue comment as created, on an issue or a pull request", () => {
    const payload = {
      action: "created",
      repository,
      issue: { number: 50 },
      comment: {
        id: 7,
        node_id: "IC_7",
        user: owner,
        body: "@ai-office GBP throughout",
        created_at: "2026-12-15T09:00:00Z",
        html_url:
          "https://github.com/adrianeyre/web-shop/issues/50#issuecomment-7",
      },
    };
    expect(
      parseWebhookComment("issue_comment", JSON.stringify(payload)),
    ).toEqual({
      kind: "comment",
      id: 7,
      nodeId: "IC_7",
      issue: 50,
      onPullRequest: false,
      author: "adrianeyre",
      body: "@ai-office GBP throughout",
      createdAt: "2026-12-15T09:00:00Z",
      htmlUrl:
        "https://github.com/adrianeyre/web-shop/issues/50#issuecomment-7",
    });
    expect(
      parseWebhookComment(
        "issue_comment",
        JSON.stringify({ ...payload, issue: { number: 14, pull_request: {} } }),
      ),
    ).toMatchObject({ issue: 14, onPullRequest: true });
  });

  it("reads a review's body when submitted, and an inline comment with its file and line", () => {
    expect(
      parseWebhookComment(
        "pull_request_review",
        JSON.stringify({
          action: "submitted",
          repository,
          pull_request: { number: 14 },
          review: {
            id: 8,
            node_id: "PRR_8",
            user: owner,
            body: null,
            submitted_at: "2026-12-15T09:01:00Z",
            html_url:
              "https://github.com/adrianeyre/web-shop/pull/14#pullrequestreview-8",
          },
        }),
      ),
    ).toMatchObject({
      kind: "review",
      id: 8,
      issue: 14,
      onPullRequest: true,
      body: "",
      createdAt: "2026-12-15T09:01:00Z",
    });
    expect(
      parseWebhookComment(
        "pull_request_review_comment",
        JSON.stringify({
          action: "created",
          repository,
          pull_request: { number: 14 },
          comment: {
            id: 9,
            node_id: "PRRC_9",
            user: owner,
            body: "@ai-office use formatPrice",
            path: "src/price.ts",
            line: null,
            original_line: 12,
            created_at: "2026-12-15T09:01:00Z",
            html_url:
              "https://github.com/adrianeyre/web-shop/pull/14#discussion_r9",
          },
        }),
      ),
    ).toMatchObject({
      kind: "review-comment",
      id: 9,
      path: "src/price.ts",
      line: 12,
      body: "@ai-office use formatPrice",
    });
  });

  it("reads nothing from an edit, a deletion, another event or a payload without a comment", () => {
    const edited = {
      action: "edited",
      repository,
      issue: { number: 50 },
      comment: {
        id: 7,
        node_id: "IC_7",
        user: owner,
        body: "@ai-office EUR",
        created_at: "2026-12-15T09:00:00Z",
        html_url:
          "https://github.com/adrianeyre/web-shop/issues/50#issuecomment-7",
      },
      changes: { body: { from: "@ai-office GBP" } },
    };
    expect(
      parseWebhookComment("issue_comment", JSON.stringify(edited)),
    ).toBeUndefined();
    expect(
      parseWebhookComment(
        "issue_comment",
        JSON.stringify({ ...edited, action: "deleted" }),
      ),
    ).toBeUndefined();
    expect(
      parseWebhookComment(
        "issues",
        JSON.stringify({ ...edited, action: "created" }),
      ),
    ).toBeUndefined();
    expect(
      parseWebhookComment(
        "issue_comment",
        JSON.stringify({
          action: "created",
          repository,
          issue: { number: 50 },
        }),
      ),
    ).toBeUndefined();
    expect(parseWebhookComment("issue_comment", "not json")).toBeUndefined();
    expect(
      parseWebhookComment(undefined, JSON.stringify(edited)),
    ).toBeUndefined();
  });
});
