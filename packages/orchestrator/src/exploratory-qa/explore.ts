import {
  explorerAnswerSchema,
  maxExploratoryFindings,
  maxExploratorySteps,
  type ExplorationOutcome,
  type ExplorerFault,
  type ExplorerPage,
} from "@ai-office/shared";

import { imageTypeOf } from "../images.ts";
import { parseAnswer } from "../review/verdict.ts";
import { explorerPrompt } from "./prompt.ts";
import {
  faultKey,
  faultText,
  stepOf,
  stepText,
  type ExplorerStep,
} from "./steps.ts";
import type { NewFinding, RecordedShot } from "./store.ts";

// Exploring an app (Exploratory QA PRD, FR-573 to FR-577; ADR 0038). The
// Model is shown the page as text and names its next step; this performs
// it, and plain code says whether something broke. What did is repeated
// twice from the start, each time in a new browser session, and only what
// broke both times is a finding. The Model never says what is a fault.

/** The app in a browser of its own. */
export interface ExplorerBrowser {
  /** A new session: nothing is left of the last one. */
  session(signal: AbortSignal): Promise<void>;
  /** Performs one step; the page after it. */
  act(
    step: ExplorerStep,
    options: { readonly shot: boolean; readonly signal: AbortSignal },
  ): Promise<ExplorerPage>;
}

export interface ExplorerReply {
  readonly text: string;
  readonly tokens: number;
}

export interface ExploreOptions {
  readonly browser: ExplorerBrowser;
  /** Asks the Agent's Model. */
  readonly ask: (prompt: string, signal: AbortSignal) => Promise<ExplorerReply>;
  /** Aborted at the time limit, or as AI Office stops. */
  readonly signal: AbortSignal;
  readonly tokenLimit: number;
  /** Why it may not ask again, such as its Agent being paused. */
  readonly halt: () => Promise<
    { readonly outcome: EndedOutcome; readonly reason: string } | undefined
  >;
  readonly onFinding: (finding: NewFinding) => Promise<void>;
}

export type EndedOutcome = Exclude<ExplorationOutcome, "running">;

export interface Explored {
  readonly outcome: EndedOutcome;
  readonly reason: string;
  readonly tokens: number;
}

/** Tokens kept back for an answer. */
export const maxAnswerTokens = 1024;

/** Answers in a row that name no step it can take, before it gives up. */
const maxUseless = 5;

/** Sessions in a row that cannot be used from the start. */
const maxSpent = 3;

/** About how many tokens a text is, for an AI Provider that does not say. */
export const roughTokens = (text: string): number => Math.ceil(text.length / 4);

const opening: ExplorerStep = { do: "open", path: "/" };

const shotOf = (page: ExplorerPage): RecordedShot | undefined => {
  if (page.shot === undefined) {
    return undefined;
  }
  const content = Buffer.from(page.shot, "base64");
  const mediaType = imageTypeOf(content, ["image/jpeg"]);
  return mediaType === undefined ? undefined : { mediaType, content };
};

export async function explore(options: ExploreOptions): Promise<Explored> {
  const { browser, signal, tokenLimit } = options;
  let tokens = 0;
  let findings = 0;
  let spent = 0;
  let useless = 0;
  /** Faults reported, or not seen again when repeated. */
  const known = new Set<string>();
  /** Every step taken, so a later session tries something else. */
  const tried: string[] = [];
  let steps: ExplorerStep[] = [];
  let note = "";

  const ended = (outcome: EndedOutcome, reason = ""): Explored => ({
    outcome,
    reason,
    tokens,
  });

  const act = async (step: ExplorerStep, shot = false) => {
    const page = await browser.act(step, { shot, signal });
    signal.throwIfAborted();
    return page;
  };

  /** Starts again from the app's first page. */
  const begin = async (): Promise<ExplorerPage> => {
    await browser.session(signal);
    signal.throwIfAborted();
    steps = [opening];
    return act(opening);
  };

  /** Repeats the steps twice; keeps what broke both times (FR-576). */
  const reproduce = async (faults: readonly ExplorerFault[]): Promise<void> => {
    const taken = [...steps];
    let left = [...faults];
    let recording: RecordedShot[] = [];
    let last = 0;
    for (const recorded of [false, true]) {
      await browser.session(signal);
      signal.throwIfAborted();
      const seen = new Set<string>();
      recording = [];
      let whole = recorded;
      last = 0;
      for (const step of taken) {
        const page = await act(step, recorded);
        if (page.missed) {
          break;
        }
        last += 1;
        page.faults.forEach((fault) => seen.add(faultKey(fault)));
        const shot = shotOf(page);
        // Each screenshot is of the step at its place: none after a gap.
        whole &&= shot !== undefined;
        if (whole && shot !== undefined) {
          recording.push(shot);
        }
        if (page.spent) {
          break;
        }
      }
      left = left.filter((fault) => seen.has(faultKey(fault)));
      if (left.length === 0) {
        return;
      }
    }
    for (const fault of left.slice(0, maxExploratoryFindings - findings)) {
      findings += 1;
      await options.onFinding({
        ...faultText(fault),
        steps: taken.slice(0, last).map(stepText),
        recording,
      });
    }
  };

  try {
    let page = await begin();
    for (;;) {
      const fresh = page.faults.filter(
        (fault, at) =>
          !known.has(faultKey(fault)) &&
          page.faults.findIndex(
            (other) => faultKey(other) === faultKey(fault),
          ) === at,
      );
      if (fresh.length > 0) {
        fresh.forEach((fault) => known.add(faultKey(fault)));
        await reproduce(fresh);
        if (findings >= maxExploratoryFindings) {
          return ended("finished", "It found as much as it reports at once.");
        }
        page = await begin();
        continue;
      }
      if (page.spent) {
        spent += 1;
        if (spent === maxSpent) {
          return ended("finished", "The app could not be used any further.");
        }
        page = await begin();
        continue;
      }
      if (steps.length >= maxExploratorySteps) {
        page = await begin();
        continue;
      }

      const halted = await options.halt();
      if (halted !== undefined) {
        return ended(halted.outcome, halted.reason);
      }
      const prompt = explorerPrompt({
        page,
        steps: steps.map(stepText),
        tried,
        note,
      });
      if (tokens + roughTokens(prompt) + maxAnswerTokens > tokenLimit) {
        return ended("token_limit");
      }
      let reply: ExplorerReply;
      try {
        reply = await options.ask(prompt, signal);
      } catch (error) {
        // Refused, perhaps, as its Agent reached a Token Cap (FR-574).
        const why = signal.aborted ? undefined : await options.halt();
        if (why === undefined) {
          throw error;
        }
        return ended(why.outcome, why.reason);
      }
      tokens += reply.tokens;
      signal.throwIfAborted();
      const answer = parseAnswer(reply.text, explorerAnswerSchema);
      if (answer.ok && answer.value.action === "finish") {
        return ended("finished");
      }
      const step =
        answer.ok && answer.value.action !== "finish"
          ? stepOf(answer.value, page)
          : undefined;
      if (step === undefined) {
        // Nothing outside the list is performed (FR-573).
        useless += 1;
        note = answer.ok
          ? "Your last answer named an element that is not on the page."
          : `Your last answer was not one of the steps: ${answer.problem.slice(0, 300)}`;
        if (useless === maxUseless) {
          return ended(
            "failed",
            "Its Model kept answering with no step it can take.",
          );
        }
        continue;
      }
      const after = await act(step);
      if (after.missed) {
        useless += 1;
        note = `${stepText(step)}: that could not be done. Choose something else.`;
        if (useless === maxUseless) {
          page = await begin();
          useless = 0;
        } else {
          page = after;
        }
        continue;
      }
      page = after;
      useless = 0;
      if (!page.spent) {
        spent = 0;
      }
      steps.push(step);
      tried.push(stepText(step));
      note =
        page.refused.length === 0
          ? ""
          : `The page asked for another address (${page.refused.slice(0, 3).join(", ")}). The browser opens only the app.`;
    }
  } catch (error) {
    if (signal.aborted) {
      return ended("time_limit");
    }
    throw Object.assign(new ExploreError(error), { tokens });
  }
}

/** It could not go on; what it used until then is kept. */
export class ExploreError extends Error {
  tokens = 0;

  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "ExploreError";
  }
}
