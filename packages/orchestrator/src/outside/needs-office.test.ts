import { describe, expect, it } from "vitest";

import { readOutside } from "./needs-office.ts";

// What is asked for outside AI Office that only AI Office does (Telegram
// PRD, FR-714): read in plain code, and answered with a link.

const floor = { name: "web-shop", repository: "adrianeyre/web-shop" };

describe("what the Owner asks for outside AI Office", () => {
  it.each([
    "Approve it",
    "approve",
    "Yes, approve the plan",
    "ok please approve the waiting plan now",
    "Go ahead and merge it",
    "merge #12",
    "Merge the pull request",
    "Deploy to production",
    "deploy it to production please",
    "release",
    "Release web-shop",
    "can you release the new version?",
    "roll back the deployment",
    "Allow the tool call",
    "always allow bash",
    "I approve this",
    "LGTM",
    "Start the batch",
    "Raise the token cap to 5 million",
    "Turn plan approval off",
    "set the merge policy to merge automatically",
    "stop",
    "skip 4",
    "move 5 up",
    "pause",
    "resume",
    "end the grilling session",
    "dismiss the agent",
  ])("needs AI Office for %j", (text) => {
    expect(readOutside(text, floor)).toBe("needs_office");
  });

  it.each(["status", "Status?", "/status".slice(1)])(
    "gives a status report for %j",
    (text) => {
      expect(readOutside(text, floor)).toBe("status");
    },
  );

  it.each([
    "Add a sale banner",
    "Add a release notes page",
    "release notes should show the date",
    "Merge the two baskets into one when a customer signs in",
    "Accept card payments at the checkout",
    "Allow customers to pay by bank transfer",
    "Deploy docs to the website as well",
    "Change the password reset page",
    "What is the Manager waiting for?",
    "GBP throughout",
    "complete issues 4 and 5",
    "Stop the banner from flickering",
  ])("is a request for the Manager: %j", (text) => {
    expect(readOutside(text, floor)).toBe("request");
  });
});
