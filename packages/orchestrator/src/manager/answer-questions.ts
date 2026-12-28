import type { GitHubApp } from "@ai-office/github";
import {
  issuesInWords,
  outsideWayNames,
  ownerNoteHeading,
  type IntakeSettings,
  type OutsideWay,
} from "@ai-office/shared";

import type { FloorRecord } from "../floors/store.ts";
import { approvedIssue } from "../intake/approved.ts";
import type { Triage } from "./triage.ts";

// The Owner's answer to triage's questions about an issue (Steering work in
// progress PRD, FR-183), wherever they gave it: on the Manager Screen, from
// Telegram, or by phone. It is written once, so that an answer from outside
// AI Office is the same answer (Telegram PRD, FR-712), and no other: this
// can answer a question, and nothing more.

export interface AnswerQuestionsOptions {
  readonly github: Pick<GitHubApp, "repository">;
  readonly settings: () => Promise<Pick<IntakeSettings, "ownerLogin">>;
  readonly triage: Pick<Triage, "answer">;
}

/**
 * Answers the questions an issue waits on, and triages it again; resolves
 * with what came of it, in a sentence, or undefined when it no longer
 * waits.
 */
export async function answerQuestions(
  options: AnswerQuestionsOptions,
  floor: FloorRecord,
  number: number,
  text: string,
  via?: OutsideWay,
): Promise<string | undefined> {
  const client = options.github.repository(floor.repository);
  const { ownerLogin } = await options.settings();
  const issue = await approvedIssue(client, number, ownerLogin);
  // GitHub keeps the record, under the heading the Owner Comment reader
  // skips: it is read here, once.
  const comment = await client.createComment(
    number,
    [
      ownerNoteHeading,
      "",
      ...(via === undefined ? [] : [`Answered ${outsideWayNames[via]}.`, ""]),
      ...text.split("\n").map((line) => `> ${line}`),
    ].join("\n"),
  );
  const decision = await options.triage.answer(floor, issue, {
    commentId: comment.id,
    text,
    createdAt: comment.createdAt,
  });
  if (decision === undefined) {
    return undefined;
  }
  return decision.proceed
    ? `Thank you. ${issuesInWords([number])} is clear now, and is worked next.`
    : `Your answer is kept, but ${issuesInWords([number])} is still not clear. See what it asks now.`;
}
