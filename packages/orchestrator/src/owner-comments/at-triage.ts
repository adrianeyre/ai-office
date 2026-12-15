import type { GitHubApp } from "@ai-office/github";
import type { IntakeSettings } from "@ai-office/shared";

import { approvedIssue, UnapprovedIssueError } from "../intake/approved.ts";
import type { Triage } from "../manager/triage.ts";
import type { OwnerCommentHandler } from "./handler.ts";

// An Owner Comment on an issue waiting on triage's questions is the
// Owner's answer (Steering work in flight PRD, FR-183): triage keeps it
// with the issue and runs again at once, reading it after the issue's text
// as the Owner's own, as an edit to the issue would be. Triage reads the
// issue as the Owner approved it (pen-test finding P1-5), never as it
// stands: the answer is the Owner's, but the issue's text may not be. An
// issue edited by someone else since is not triaged again; the App says
// why in a reply. A clear issue is picked up at intake's next check.

export interface AnswerTriageOptions {
  readonly github: GitHubApp;
  readonly triage: Pick<Triage, "answer">;
  /** The Owner's login, which approves an issue's text. */
  readonly settings: () => Promise<Pick<IntakeSettings, "ownerLogin">>;
}

/** The handler for an Owner Comment on an issue waiting on triage. */
export function answerTriage(
  options: AnswerTriageOptions,
): OwnerCommentHandler {
  return async ({ floor, issue, comment }) => {
    const { ownerLogin } = await options.settings();
    let approved;
    try {
      approved = await approvedIssue(
        options.github.repository(floor.repository),
        issue.number,
        ownerLogin,
      );
    } catch (error) {
      if (error instanceof UnapprovedIssueError) {
        return { action: "recorded", reply: error.message };
      }
      throw error;
    }
    const decision = await options.triage.answer(floor, approved, {
      commentId: comment.id,
      text: comment.text,
      createdAt: comment.createdAt,
    });
    // No longer waiting: the Owner had it worked as it is meanwhile.
    return decision === undefined
      ? { action: "recorded" }
      : { action: "answered_triage" };
  };
}
