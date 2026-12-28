import { audioOf, transcriptionsPath } from "@ai-office/gateway";
import {
  type AgentStore,
  type FloorStore,
  type OfficeSettings,
  type PaidFeatures,
} from "@ai-office/orchestrator";
import {
  aiOfficeHeaders,
  managerRole,
  maxDictationSeconds,
  type Dictation as DictationView,
  type DictationSettings,
  type ModelPrice,
  type PaidFeature,
} from "@ai-office/shared";
import { z } from "zod";

// Dictation (its PRD, FR-739 to FR-746): what the Owner says into the
// microphone, turned into text by the Model they chose, through the AI
// Gateway, as a call of the Floor's Manager. So the Floor's and the
// Office's caps apply to it, and Dictation's own switch and limit, which
// the AI Gateway asks because AI Office opened the call as Dictation's.
//
// The recording and the text pass through memory and go nowhere else:
// nothing here writes either to a disk, a log or an event.

/** Why there is no text; `message` is for the Owner. */
export class DictationError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "DictationError";
    this.status = status;
  }
}

/** Asks the AI Gateway to turn `audio` into text. */
export type Transcribe = (request: {
  /** The Agent whose call it is: the Floor's Manager. */
  readonly agentId: string;
  readonly model: string;
  readonly audio: Buffer;
  readonly contentType: string;
  readonly signal: AbortSignal;
}) => Promise<string>;

export interface Dictation {
  /** What must be done before it can be turned on, a sentence each. */
  needs(): Promise<string[]>;
  view(): Promise<DictationView>;
  setSettings(settings: DictationSettings): Promise<DictationView>;
  /** Undefined for a Floor there is not. */
  textOf(
    floorId: string,
    audio: Buffer,
    signal: AbortSignal,
  ): Promise<string | undefined>;
}

/** A recorder stops a moment after it is told to. */
const graceSeconds = 10;

export function createDictation(options: {
  readonly settings: Pick<
    OfficeSettings,
    "dictationSettings" | "setDictationSettings"
  >;
  readonly paidFeatures: Pick<PaidFeatures, "isOn" | "view">;
  readonly pricing: {
    readonly priceOf: (model: string) => ModelPrice | undefined;
  };
  readonly floors: Pick<FloorStore, "get">;
  readonly agents: Pick<AgentStore, "list">;
  readonly transcribe: Transcribe;
}): Dictation {
  const { settings, paidFeatures, pricing } = options;

  /** Asked by `paidFeatures.view`, so it must not ask for that itself. */
  const needsOf = (model: string | null): string[] =>
    model === null
      ? ["Choose the Model that turns speech into text."]
      : pricing.priceOf(model) === undefined
        ? [
            `Give ${model} a price under Model prices, so that its cost can be counted: 0 if it costs nothing.`,
          ]
        : [];

  const problemsOf = async (
    model: string | null,
    enabled: boolean,
  ): Promise<string[]> => {
    const problems = needsOf(model);
    if (!enabled) {
      problems.push("Turn Dictation on under Paid Features.");
      return problems;
    }
    const { features } = await paidFeatures.view();
    const limit = features.find(
      ({ feature }) => feature === "dictation",
    )?.limit;
    if (
      model !== null &&
      limit?.unit === "tokens" &&
      typeof pricing.priceOf(model)?.audioMinute === "number"
    ) {
      problems.push(
        `${model} is billed by the minute, not by tokens: set Dictation's monthly limit in money under Paid Features.`,
      );
    }
    return problems;
  };

  const view = async (): Promise<DictationView> => {
    const { model } = await settings.dictationSettings();
    const enabled = await paidFeatures.isOn("dictation");
    return { model, enabled, problems: await problemsOf(model, enabled) };
  };

  return {
    needs: async () => needsOf((await settings.dictationSettings()).model),

    view,

    async setSettings(next) {
      await settings.setDictationSettings(next);
      return view();
    },

    async textOf(floorId, audio, signal) {
      if ((await options.floors.get(floorId)) === undefined) {
        return undefined;
      }
      const manager = (await options.agents.list(floorId)).find(
        ({ role }) => role === managerRole,
      );
      if (manager === undefined) {
        throw new DictationError(409, "This Floor has no Manager.");
      }
      // Its settings may have changed since the page was opened.
      const { model, problems } = await view();
      if (model === null || problems.length > 0) {
        throw new DictationError(409, problems.join(" "));
      }
      const heard = audioOf(audio);
      if (heard === undefined) {
        throw new DictationError(400, "That is not a recording.");
      }
      if (heard.seconds > maxDictationSeconds + graceSeconds) {
        throw new DictationError(
          413,
          `The recording is longer than ${String(maxDictationSeconds / 60)} minutes.`,
        );
      }
      return options.transcribe({
        agentId: manager.id,
        model,
        audio,
        contentType: heard.contentType,
        signal,
      });
    },
  };
}

/** The longest the AI Gateway is waited for. */
const defaultTimeoutMs = 120_000;

const answerSchema = z.object({ text: z.string() });
const errorSchema = z.object({ error: z.object({ message: z.string() }) });

/**
 * Asks the AI Gateway with the Agent's own Gateway Key, as work AI Office
 * opened for Dictation: no caller can say that of its own call.
 */
export function gatewayTranscribe(options: {
  readonly url: string;
  readonly key: (agentId: string) => Promise<string | undefined>;
  readonly work: (
    agentId: string,
    work: { readonly paidFeature: PaidFeature },
  ) => { readonly token: string; close(): void };
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}): Transcribe {
  const call = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
  return async ({ agentId, model, audio, contentType, signal }) => {
    const key = await options.key(agentId);
    if (key === undefined) {
      throw new DictationError(409, "This Floor's Manager has no Gateway Key.");
    }
    const form = new FormData();
    form.set("model", model);
    form.set("file", new Blob([new Uint8Array(audio)], { type: contentType }));
    const work = options.work(agentId, { paidFeature: "dictation" });
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const response = await call(
        `${options.url.replace(/\/+$/, "")}${transcriptionsPath}`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${key}`,
            [aiOfficeHeaders.work]: work.token,
          },
          body: form,
          signal: AbortSignal.any([signal, timeout]),
        },
      );
      const body: unknown = await response.json().catch(() => null);
      const answer = answerSchema.safeParse(body);
      if (response.ok && answer.success) {
        return answer.data.text;
      }
      const error = errorSchema.safeParse(body);
      throw new DictationError(
        // A refusal the Owner can act on; the rest is the Model's failure.
        response.status === 403
          ? 409
          : response.status === 400 || response.status === 413
            ? response.status
            : 502,
        error.success
          ? error.data.error.message
          : "The Model could not turn that into text.",
      );
    } catch (error) {
      if (error instanceof DictationError || signal.aborted) {
        throw error;
      }
      throw new DictationError(
        502,
        timeout.aborted
          ? "The Model took too long to answer."
          : "The AI Gateway could not be reached.",
      );
    } finally {
      work.close();
    }
  };
}
