import { createHash } from "node:crypto";

import type {
  OutsideAsked,
  OutsideOffice,
  OutsideQuestion,
  OutsideQuestionKey,
} from "@ai-office/communications";
import {
  createRedactor,
  issuesInWords,
  managerScreenPath,
  noticePath,
  whiteboardPath,
  type OutsideWay,
  type Redactor,
} from "@ai-office/shared";

import type { BatchStore } from "../batches/store.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { openInRound } from "../grilling/session.ts";
import type { GrillingStore } from "../grilling/store.ts";
import {
  answerQuestions,
  type AnswerQuestionsOptions,
} from "../manager/answer-questions.ts";
import type { ManagerChat } from "../manager/chat.ts";
import { statusReportText, type StatusReports } from "../manager/report.ts";
import type { TriageStore } from "../manager/triage-store.ts";
import type { Notices } from "../notices/notices.ts";
import { readOutside } from "./needs-office.ts";

// The Office as it is seen from outside AI Office (ADR 0042; Telegram PRD,
// FR-710 to FR-714; Texts and calls PRD, FR-731 to FR-734): what the Linked
// Chat and a call may reach, and all they may. It is given only what these
// need. In particular it is handed no way to act on a Notice, approve a
// Plan, merge, deploy, release, allow a tool call or change a setting, so
// no message can talk it into one.

export interface OutsideOfficeOptions extends AnswerQuestionsOptions {
  readonly floors: Pick<FloorStore, "list" | "get">;
  readonly chat: Pick<ManagerChat, "ask">;
  readonly reports: Pick<StatusReports, "compose">;
  readonly notices: Pick<Notices, "open">;
  readonly triageStore: Pick<TriageStore, "get">;
  readonly grilling: Pick<GrillingStore, "active">;
  /** Read for the Plan a link opens, and never changed. */
  readonly batches: Pick<BatchStore, "open">;
  readonly redactor?: Redactor;
}

const fingerprintOf = (parts: readonly unknown[]): string =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export function createOutsideOffice(
  options: OutsideOfficeOptions,
): OutsideOffice {
  const { floors, grilling, triageStore } = options;
  const redactor = options.redactor ?? createRedactor();

  const floorOf = async (floorId: string): Promise<FloorRecord> => {
    const floor = await floors.get(floorId);
    if (floor === undefined) {
      throw new Error(`There is no Floor "${floorId}".`);
    }
    return floor;
  };

  /** A Floor's round, while any of its questions waits. */
  const roundOf = async (
    floor: FloorRecord,
  ): Promise<OutsideQuestion | undefined> => {
    const session = await grilling.active(floor.id);
    const open = session === undefined ? [] : openInRound(session);
    if (session === undefined || open.length === 0) {
      return undefined;
    }
    return {
      floor: { id: floor.id, name: floor.name },
      subject: `round:${String(session.id)}:${String(session.round)}`,
      // The round, not which of it is still open: part of it may be
      // answered, and the rest is answered by a reply to the same message.
      fingerprint: fingerprintOf([session.id, session.round]),
      kind: "round",
      title: `Grilling Session, round ${String(session.round)}: ${String(open.length)} ${open.length === 1 ? "question" : "questions"}`,
      questions: open.map(({ number, text, recommended }) => ({
        number,
        text,
        recommended,
      })),
      path: managerScreenPath(floor.id),
    };
  };

  /** The questions a Floor's issues wait on, by their action Notices. */
  const issuesOf = async (floor: FloorRecord): Promise<OutsideQuestion[]> => {
    const found: OutsideQuestion[] = [];
    for (const notice of await options.notices.open({ floorId: floor.id })) {
      const number = notice.issue?.number;
      if (notice.kind !== "action" || number === undefined) {
        continue;
      }
      const triage = await triageStore.get(floor.id, number);
      const questions = triage?.questions ?? [];
      if (
        triage?.status !== "waiting" ||
        triage.noticeId !== notice.id ||
        questions.length === 0
      ) {
        continue;
      }
      found.push({
        floor: { id: floor.id, name: floor.name },
        subject: `issue:${String(number)}`,
        fingerprint: fingerprintOf([notice.id, questions]),
        kind: "issue",
        title: `${issuesInWords([number])} waits for your answer`,
        questions: questions.map((text) => ({ text })),
        noticeId: notice.id,
        path: noticePath("action", floor.id, notice.id),
      });
    }
    return found.reverse();
  };

  /** The question `key` names, if it is still the same and still waits. */
  const still = async (
    floor: FloorRecord,
    key: OutsideQuestionKey,
  ): Promise<OutsideQuestion | undefined> => {
    const candidates = key.subject.startsWith("round:")
      ? [await roundOf(floor)]
      : await issuesOf(floor);
    return candidates.find(
      (question) =>
        question?.subject === key.subject &&
        question.fingerprint === key.fingerprint,
    );
  };

  const asked = async (
    floorId: string,
    text: string,
    how: Parameters<ManagerChat["ask"]>[2],
  ): Promise<OutsideAsked> => {
    const outcome = await options.chat.ask(
      floorId,
      redactor.redactText(text),
      how,
    );
    return outcome.outcome === "asked"
      ? {
          outcome: "asked",
          messageId: outcome.message.id,
          done: outcome.done.then((replies) =>
            replies.map((reply) => ({
              text: reply.text,
              round: reply.grilling?.round != null,
            })),
          ),
        }
      : outcome;
  };

  return {
    async floors() {
      return (await floors.list()).map(({ id, name }) => ({ id, name }));
    },

    async status(floorId) {
      return statusReportText(await options.reports.compose(floorId));
    },

    async waiting() {
      const found: OutsideQuestion[] = [];
      for (const floor of await floors.list()) {
        const round = await roundOf(floor);
        found.push(
          ...(await issuesOf(floor)),
          ...(round === undefined ? [] : [round]),
        );
      }
      return found;
    },

    async read(floorId, text) {
      const floor = await floorOf(floorId);
      const kind = readOutside(text, floor);
      if (kind !== "needs_office") {
        return { kind };
      }
      // Where a Plan waits, that is most likely what they mean.
      const waiting = (await options.batches.open(floorId)).find(
        ({ status }) => status === "awaiting_approval",
      );
      return {
        kind,
        path:
          waiting === undefined
            ? managerScreenPath(floorId)
            : whiteboardPath(floorId, waiting.id),
      };
    },

    ask: (floorId, text, via) => asked(floorId, text, { via }),

    async answerIssue(key, text, via: OutsideWay) {
      const floor = await floorOf(key.floorId);
      const question = await still(floor, key);
      const number = Number(key.subject.replace(/^issue:/, ""));
      const said =
        question?.kind !== "issue"
          ? undefined
          : await answerQuestions(
              options,
              floor,
              number,
              redactor.redactText(text),
              via,
            );
      return said === undefined
        ? { outcome: "gone" }
        : { outcome: "answered", said };
    },

    async answerRound(key, text, via) {
      const [, sessionId, round] = key.subject.split(":").map(Number);
      const question = await still(await floorOf(key.floorId), key);
      if (
        question?.kind !== "round" ||
        sessionId === undefined ||
        round === undefined
      ) {
        return { outcome: "gone" };
      }
      return asked(key.floorId, text, { via, round: { sessionId, round } });
    },

    chatPath: (floorId) => managerScreenPath(floorId),
  };
}
