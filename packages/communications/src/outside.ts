import type { OutsideWay } from "@ai-office/shared";

// All that something said outside AI Office can reach (ADR 0042; Telegram
// PRD, FR-712, FR-714; Texts and calls PRD, FR-733, FR-734): the Office's
// Floors, a status report, a question to a Manager, and the answer to a
// question already waiting. What takes the Owner's Telegram messages and
// calls is given this and nothing else, and lives in a package that does
// not know the rest of the Office: it has no way to approve, merge, deploy,
// release, allow a tool call or change a setting.

export interface OutsideFloor {
  readonly id: string;
  readonly name: string;
}

/** A question waiting that only needs an answer. */
export interface OutsideQuestion {
  readonly floor: OutsideFloor;
  /** What it is about: `issue:41`, or `round:5:2` of a Grilling Session. */
  readonly subject: string;
  /** The same while it is the same question, and another once it is not. */
  readonly fingerprint: string;
  readonly kind: "issue" | "round";
  /** What asks it, in a few words, such as "#41: Which currency". */
  readonly title: string;
  /** Each question; a round's with its recommended answer. */
  readonly questions: readonly {
    readonly text: string;
    readonly recommended?: string;
    /** The number a round's question is answered by. */
    readonly number?: number;
  }[];
  /** The action Notice that asks it; none for a round. */
  readonly noticeId?: string;
  /** Its page in AI Office. */
  readonly path: string;
}

/** Which question an answer is to. */
export type OutsideQuestionKey = Pick<
  OutsideQuestion,
  "subject" | "fingerprint"
> & { readonly floorId: string };

/** What came of a question to a Manager, or of an answer to its round. */
export type OutsideAsked =
  /** The round it answered has moved on, or its session has ended. */
  | { readonly outcome: "gone" }
  /** It needs AI Office itself, such as ending a Grilling Session. */
  | { readonly outcome: "needs_office" }
  | {
      readonly outcome: "asked";
      /** The message it became in the Floor's Manager chat. */
      readonly messageId: number;
      /** What the Manager answers, once it has. */
      readonly done: Promise<
        readonly {
          readonly text: string;
          /** Whether it asks a round, which is sent as a question. */
          readonly round: boolean;
        }[]
      >;
    };

export interface OutsideOffice {
  floors(): Promise<readonly OutsideFloor[]>;
  /** The Manager's status report, written without a Model. */
  status(floorId: string): Promise<string>;
  /** Every Floor's questions that only need an answer, oldest first. */
  waiting(): Promise<readonly OutsideQuestion[]>;
  /**
   * What the Owner's words ask for, read without a Model: `status`; what
   * only AI Office itself does (an approval, a merge, a setting), with the
   * page to do it on; or anything else, which the Manager reads.
   */
  read(
    floorId: string,
    text: string,
  ): Promise<
    | { readonly kind: "status" }
    | { readonly kind: "needs_office"; readonly path: string }
    | { readonly kind: "request" }
  >;
  /** Asks a Floor's Manager. Its Plan always waits for the Owner. */
  ask(floorId: string, text: string, via: OutsideWay): Promise<OutsideAsked>;
  /**
   * Answers an issue's question as the same answer in AI Office would,
   * marked with where it came from. One already answered, or no longer
   * waiting, is not changed.
   */
  answerIssue(
    question: OutsideQuestionKey,
    text: string,
    via: OutsideWay,
  ): Promise<
    | { readonly outcome: "gone" }
    | { readonly outcome: "answered"; readonly said: string }
  >;
  /** Answers a Grilling round's questions. */
  answerRound(
    question: OutsideQuestionKey,
    text: string,
    via: OutsideWay,
  ): Promise<OutsideAsked>;
  /** The Floor's Manager chat in AI Office. */
  chatPath(floorId: string): string;
}
