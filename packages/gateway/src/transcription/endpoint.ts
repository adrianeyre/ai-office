import {
  maxTranscriptionBytes,
  maxTranscriptionSeconds,
  retryDelayMs,
  type GatewayRetrySettings,
} from "@ai-office/shared";
import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  onRequestAsyncHookHandler,
} from "fastify";

import { authHeaders } from "../accounts/auth-headers.ts";
import {
  AccountsUnavailableError,
  ForcedAccountError,
} from "../balancing/balancing.ts";
import type {
  AccountSource,
  CapCheck,
  ChosenAccount,
  GatewayAccount,
  GatewayPaidFeatures,
} from "../gateway.ts";
import type { GatewayCaller } from "../keys/keys.ts";
import { outcomeOf, type AccountOutcome } from "../limits/detect.ts";
import type { CostEstimator } from "../pricing/pricing.ts";
import type { GatewayRequestRecord, RequestLog } from "../request-log.ts";
import { credentialsSent, scrubbed } from "../scrub.ts";
import { SpendRefusedError, type GatewaySpendCaps } from "../spend.ts";
import { openAiError, openAiErrorType } from "../translate/openai.ts";
import { noUsage } from "../usage.ts";
import type { CallWork } from "../work.ts";
import { audioOf, type Audio } from "./audio.ts";
import { formParts } from "./form.ts";
import {
  requestFor,
  transcriptOf,
  type Transcript,
  type TranscriptionRequest,
} from "./upstream.ts";

// The AI Gateway's transcription endpoint (Dictation PRD, FR-742 to
// FR-744): `POST /v1/audio/transcriptions` in OpenAI's format, served from
// an AI Account whose AI Provider has a Model that turns speech into text.
//
// - **Who may.** An Owner tool's key only when the Owner allowed it; and AI
//   Office itself for Dictation, by the work it opened (`AgentWork`), which
//   no caller can claim. An Agent's sandbox may not.
// - **What is counted.** Each request is in the history with its Model, how
//   long its audio was, its tokens and cost, and counts towards Token Caps
//   and Spend Caps; AI Office's own towards Dictation's limit too.
// - **What is kept.** Nothing that was said. The sound file and the text
//   are in memory only, while the request runs: never in the history, even
//   with body storage on, never in a recorded fixture, and never in a log.

/** The path, as OpenAI's own. */
export const transcriptionsPath = "/v1/audio/transcriptions";

type Who = Pick<
  GatewayRequestRecord,
  | "gatewayKeyId"
  | "agentId"
  | "floorId"
  | "ownerTool"
  | "issue"
  | "pullRequest"
  | "session"
> &
  Pick<CallWork, "paidFeature" | "issue">;

/** What the endpoint takes from the Gateway it is part of. */
export interface TranscriptionOptions {
  readonly accounts: AccountSource;
  readonly requestLog: RequestLog;
  readonly pricing: CostEstimator | undefined;
  readonly paidFeatures: GatewayPaidFeatures | undefined;
  readonly spendCaps: GatewaySpendCaps | undefined;
  readonly retries: () => Pick<
    GatewayRetrySettings,
    "attempts" | "delayMs" | "multiplier"
  >;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly now: () => Date;
  readonly fetch: typeof fetch;
  readonly takeTurn: (who: string) => Promise<() => void>;
  readonly tellOutcome: (
    account: GatewayAccount,
    outcome: AccountOutcome,
    log: FastifyBaseLogger,
    headers?: Headers,
  ) => Promise<void>;
  readonly requireKey: (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => Promise<unknown>;
  readonly callerOf: (request: FastifyRequest) => GatewayCaller | undefined;
  readonly whoOf: (caller: GatewayCaller, request: FastifyRequest) => Who;
  /** The Token Cap the caller is at, if any. */
  readonly capRefusal: (caller: GatewayCaller, who: Who) => Promise<CapCheck>;
  readonly routingOf: (
    caller: GatewayCaller,
    request: FastifyRequest,
  ) => { sessionKey: string; forcedAccount: string | null };
  readonly shownHeaders: (
    headers: FastifyRequest["headers"],
  ) => Record<string, string>;
  readonly refusalHeader: string;
}

/** Room for the form around a file of the largest size. */
const formRoom = 64 * 1024;

const minutes = (seconds: number): string =>
  seconds < 60
    ? `${String(seconds)} seconds`
    : `${String(seconds / 60)} minutes`;

/** Why a request is not taken; a sentence for its sender. */
class RefusedRequest extends Error {
  readonly param: string | null;
  readonly status: number;

  constructor(message: string, param: string | null = null, status = 400) {
    super(message);
    this.param = param;
    this.status = status;
  }
}

/** Reads and checks the form, in memory. */
function readForm(
  contentType: string | undefined,
  body: Buffer,
): { request: TranscriptionRequest; asText: boolean } {
  if (!/^multipart\/form-data\s*;/i.test(contentType ?? "")) {
    throw new RefusedRequest(
      "Send the sound file as multipart/form-data, as OpenAI's API takes it.",
    );
  }
  const form = formParts(contentType ?? "", body);
  if (form === undefined) {
    throw new RefusedRequest("The form could not be read.");
  }
  const field = (name: string, most: number): string | undefined => {
    const value = form.get(name)?.toString("utf8");
    if (value !== undefined && value.length > most) {
      throw new RefusedRequest(`Invalid value for '${name}'.`, name);
    }
    return value === "" ? undefined : value;
  };
  const model = field("model", 200)?.trim();
  if (model === undefined || model === "") {
    throw new RefusedRequest("Name the Model.", "model");
  }
  const language = field("language", 20);
  if (
    language !== undefined &&
    !/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(language)
  ) {
    throw new RefusedRequest(
      "Give the language as its code, such as en.",
      "language",
    );
  }
  const prompt = field("prompt", 8000);
  const temperature = field("temperature", 10);
  if (
    temperature !== undefined &&
    !(Number(temperature) >= 0 && Number(temperature) <= 1)
  ) {
    throw new RefusedRequest(
      "Give the temperature from 0 to 1.",
      "temperature",
    );
  }
  const format = field("response_format", 40) ?? "json";
  if (format !== "json" && format !== "text") {
    throw new RefusedRequest(
      "The AI Gateway answers in json or text.",
      "response_format",
    );
  }
  if (field("stream", 10) === "true") {
    throw new RefusedRequest(
      "The AI Gateway does not stream transcriptions.",
      "stream",
    );
  }
  const bytes = form.get("file");
  if (bytes === undefined) {
    throw new RefusedRequest("Send the sound file as 'file'.", "file");
  }
  if (bytes.length > maxTranscriptionBytes) {
    throw new RefusedRequest(
      `The sound file is larger than ${String(maxTranscriptionBytes / 1024 / 1024)} MB.`,
      "file",
      413,
    );
  }
  const audio = audioOf(bytes);
  if (audio === undefined) {
    throw new RefusedRequest(
      "That is not a sound file the AI Gateway can read: send WAV, MP3, FLAC or Ogg.",
      "file",
    );
  }
  if (audio.seconds > maxTranscriptionSeconds) {
    throw new RefusedRequest(
      `The recording is longer than ${minutes(maxTranscriptionSeconds)}.`,
      "file",
      413,
    );
  }
  return {
    request: {
      audio,
      bytes,
      model,
      ...(language === undefined ? {} : { language }),
      ...(prompt === undefined ? {} : { prompt }),
      ...(temperature === undefined ? {} : { temperature }),
    },
    asText: format === "text",
  };
}

/**
 * The tokens audio is taken to be when the AI Provider does not say, for a
 * Paid Feature's limit alone: as many as Gemini counts, more than most.
 */
const tokensPerSecond = 32;

export function registerTranscriptions(
  app: FastifyInstance,
  options: TranscriptionOptions,
): void {
  const { accounts, callerOf, pricing, paidFeatures, whoOf } = options;

  /** Refuses a key that may not, before its file is read. */
  const mayTranscribe: onRequestAsyncHookHandler = async (request, reply) => {
    const caller = callerOf(request);
    if (caller === undefined) {
      return;
    }
    if (
      caller.kind === "owner_tool"
        ? caller.transcription === true
        : whoOf(caller, request).paidFeature === "dictation"
    ) {
      return;
    }
    request.log.info(
      { endpoint: "transcriptions", gatewayKeyId: caller.keyId },
      "A Gateway Key not allowed to transcribe was refused.",
    );
    await reply
      .code(403)
      .send(
        openAiError(
          openAiErrorType(403),
          "This Gateway Key may not turn speech into text. Allow it in API Key Management.",
          null,
        ),
      );
  };

  app.post(
    transcriptionsPath,
    {
      onRequest: [options.requireKey, mayTranscribe],
      bodyLimit: maxTranscriptionBytes + formRoom,
    },
    async (request, reply) => {
      const startedAt = new Date();
      const start = performance.now();
      const caller = callerOf(request);
      if (caller === undefined) {
        throw new Error("A transcription reached its route unchecked.");
      }
      const who = whoOf(caller, request);
      const { paidFeature } = who;
      const abort = new AbortController();
      reply.raw.once("close", () => {
        if (!reply.raw.writableFinished) {
          abort.abort();
        }
      });
      /** Whether the caller has gone. */
      const hasLeft = (): boolean => abort.signal.aborted;
      /** What the record says, as it is learnt. */
      const learnt: {
        account?: ChosenAccount;
        model: string | null;
        audio?: Audio;
        /** Whether an AI Provider has been sent it, and served it. */
        sent: boolean;
        served: boolean;
        transcript?: Transcript;
        upstreamRequestId: string | null;
        firstByteAt?: number;
      } = { model: null, sent: false, served: false, upstreamRequestId: null };
      const turns: (() => void)[] = [];

      /** Counts and records the request, then lets the next one go. */
      const finish = async (status: number): Promise<void> => {
        const { account, audio, transcript, model } = learnt;
        const usage = transcript?.usage ?? noUsage;
        const seconds = transcript?.seconds ?? audio?.seconds;
        // One given up on once it was sent may be charged all the same.
        const charged = learnt.served || (learnt.sent && status === 499);
        const cost = charged
          ? (transcript?.usd ??
            pricing?.estimate(model, usage, seconds) ??
            null)
          : null;
        const reported = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
        const latencyMs = Math.round(performance.now() - start);
        request.log.info(
          {
            endpoint: "transcriptions",
            model,
            status,
            latencyMs,
            account: account?.name ?? null,
            agentId: who.agentId,
            ownerTool: who.ownerTool,
            audioSeconds: audio?.seconds ?? null,
          },
          "A Gateway request finished.",
        );
        try {
          if (
            paidFeature !== undefined &&
            paidFeatures !== undefined &&
            charged
          ) {
            const tokens =
              reported > 0
                ? reported
                : Math.ceil((seconds ?? 0) * tokensPerSecond);
            await paidFeatures
              .count(paidFeature, {
                at: startedAt,
                tokens,
                usd:
                  cost ??
                  pricing?.estimate(model, {
                    ...noUsage,
                    inputTokens: tokens,
                    outputTokens: 0,
                  }) ??
                  0,
              })
              .catch((error: unknown) => {
                request.log.error(
                  { err: error },
                  "A Paid Feature's use could not be counted.",
                );
              });
          }
          await options.requestLog.record({
            startedAt,
            account: account?.name ?? null,
            accountId: account?.id ?? null,
            ...who,
            paidFeature: paidFeature ?? null,
            endpoint: "transcriptions",
            model,
            streamed: false,
            status,
            latencyMs,
            ...usage,
            upstreamRequestId: learnt.upstreamRequestId,
            estimatedCostUsd: cost,
            timeToFirstByteMs:
              learnt.firstByteAt === undefined
                ? null
                : Math.round(learnt.firstByteAt - start),
            requestHeaders: options.shownHeaders(request.headers),
            responseHeaders: {},
            billedByUse: account?.billedByUse ?? false,
            audioSeconds: audio?.seconds ?? null,
          });
        } catch (error) {
          request.log.error(
            { err: error },
            "Could not record a Gateway request.",
          );
        } finally {
          for (const end of turns.splice(0).reverse()) {
            end();
          }
        }
      };
      const refuse = async (
        status: number,
        message: string,
        param: string | null = null,
        headers: Record<string, string> = {},
      ) => {
        await finish(status);
        return reply
          .code(status)
          .headers(headers)
          .send(openAiError(openAiErrorType(status), message, param));
      };
      const gone = async () => {
        await finish(499);
        return reply;
      };

      try {
        let asked: TranscriptionRequest;
        let asText: boolean;
        try {
          ({ request: asked, asText } = readForm(
            request.headers["content-type"],
            Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0),
          ));
        } catch (error) {
          if (error instanceof RefusedRequest) {
            return await refuse(error.status, error.message, error.param);
          }
          throw error;
        }
        learnt.audio = asked.audio;
        learnt.model = asked.model;

        // One at a time, so a cap or a limit is passed by one at most.
        // Dictation does not wait for the Manager whose key it presents: the
        // Owner speaks while it works.
        turns.push(
          await options.takeTurn(
            paidFeature === undefined
              ? `owner_tool:${caller.name}`
              : `paid_feature:${paidFeature}`,
          ),
        );
        if (hasLeft()) {
          return await gone();
        }
        try {
          const refusal =
            paidFeature === undefined
              ? undefined
              : paidFeatures === undefined
                ? { message: "Paid Features are not available here." }
                : await paidFeatures.refusal(paidFeature);
          if (refusal !== undefined) {
            return await refuse(403, refusal.message, null, {
              [options.refusalHeader]: "paid_feature",
            });
          }
          const cap = await options.capRefusal(caller, who);
          if (cap !== undefined) {
            return await refuse(403, cap.message, null, {
              [options.refusalHeader]: "token_cap",
            });
          }
        } catch (error) {
          request.log.error({ err: error }, "The caps could not be read.");
          return await refuse(503, "The AI Gateway could not check its caps.");
        }

        const retry = options.retries();
        const routing = options.routingOf(caller, request);
        const attempts = routing.forcedAccount === null ? retry.attempts : 1;
        const tried: string[] = [];
        let backoffs = 0;
        let failure = {
          status: 502,
          message: "The AI Gateway could not reach the AI Provider.",
        };
        for (let attempt = 1; attempt <= attempts; attempt += 1) {
          let chosen: ChosenAccount | undefined;
          try {
            const spendGate = options.spendCaps?.gate(who.floorId);
            chosen = await accounts.select({
              agentTool: null,
              ...routing,
              avoid: tried,
              model: asked.model,
              endpoint: "transcriptions",
              ...(caller.kind === "owner_tool" &&
              caller.aiProviders !== undefined
                ? { aiProviders: caller.aiProviders }
                : {}),
              ...(spendGate === undefined ? {} : { spendGate }),
            });
          } catch (error) {
            if (attempt > 1) {
              break;
            }
            if (error instanceof SpendRefusedError) {
              return error.refusal.kind === "unread"
                ? await refuse(503, error.refusal.message)
                : await refuse(403, error.refusal.message, null, {
                    [options.refusalHeader]: "spend_cap",
                  });
            }
            if (error instanceof ForcedAccountError) {
              return await refuse(503, error.message);
            }
            if (error instanceof AccountsUnavailableError) {
              return await refuse(error.status, error.message);
            }
            request.log.error(
              { err: error },
              "The AI Accounts could not be read.",
            );
            return await refuse(
              503,
              "The AI Gateway could not read its AI Accounts.",
            );
          }
          const api = chosen?.transcription;
          if (chosen === undefined || api === undefined) {
            if (attempt > 1) {
              break;
            }
            return await refuse(
              503,
              `No AI Account can turn speech into text with ${asked.model}.`,
            );
          }
          learnt.account = chosen;
          learnt.model = chosen.model ?? asked.model;
          if (
            api.formats !== undefined &&
            !api.formats.includes(asked.audio.format)
          ) {
            return await refuse(
              400,
              `This Model's AI Provider takes only ${api.formats.map((each) => each.toUpperCase()).join(" or ")} files.`,
              "file",
            );
          }
          if (
            api.maxSeconds !== undefined &&
            asked.audio.seconds > api.maxSeconds
          ) {
            return await refuse(
              413,
              `This Model's AI Provider takes at most ${minutes(api.maxSeconds)} at a time.`,
              "file",
            );
          }
          const key = chosen.id ?? chosen.name;
          if (tried.includes(key)) {
            backoffs += 1;
            await options.sleep(retryDelayMs(retry, backoffs), abort.signal);
            if (hasLeft()) {
              return await gone();
            }
          }
          tried.push(key);

          const { contentType, body } = requestFor(api, {
            ...asked,
            model: learnt.model,
          });
          const auth = authHeaders(chosen);
          const credentials = credentialsSent(chosen.apiKey, auth);
          let upstream: Response;
          let answer: string;
          learnt.sent = true;
          try {
            upstream = await options.fetch(
              `${chosen.baseUrl.replace(/\/+$/, "")}${(chosen.apiPath ?? "/v1").replace(/\/+$/, "")}${api.path}`,
              {
                method: "POST",
                headers: {
                  "content-type": contentType,
                  accept: "application/json",
                  ...auth,
                  ...chosen.headers,
                },
                body: new Uint8Array(body),
                signal: abort.signal,
                // Its credential goes to its own endpoint only (G1-7).
                redirect: "manual",
              },
            );
            learnt.firstByteAt ??= performance.now();
            answer = await upstream.text();
          } catch (error) {
            if (hasLeft()) {
              return await gone();
            }
            request.log.warn(
              { err: error, account: chosen.name, attempt },
              "The AI Provider could not be reached.",
            );
            await options.tellOutcome(chosen, { kind: "failed" }, request.log);
            continue;
          }
          const upstreamId =
            upstream.headers.get("x-request-id") ??
            upstream.headers.get("request-id");
          learnt.upstreamRequestId =
            upstreamId === null ? null : scrubbed(upstreamId, credentials);
          if (upstream.ok) {
            learnt.served = true;
            void options.tellOutcome(
              chosen,
              { kind: "served" },
              request.log,
              upstream.headers,
            );
            const transcript = transcriptOf(api, answer);
            if (transcript === undefined) {
              return await refuse(
                502,
                "The AI Provider's response could not be read.",
              );
            }
            learnt.transcript = transcript;
            const text = scrubbed(transcript.text, credentials);
            // Counted before it is answered, so the next is checked with it.
            await finish(200);
            return await (asText
              ? reply.type("text/plain; charset=utf-8").send(text)
              : reply.send({
                  text,
                  usage: { type: "duration", seconds: asked.audio.seconds },
                }));
          }
          if (upstream.status >= 300 && upstream.status < 400) {
            await options.tellOutcome(chosen, { kind: "failed" }, request.log);
            continue;
          }
          const outcome = outcomeOf(
            {
              status: upstream.status,
              headers: upstream.headers,
              body: answer,
            },
            options.now(),
          );
          await options.tellOutcome(
            chosen,
            outcome,
            request.log,
            upstream.headers,
          );
          // Its own words may repeat what was said, so they are not logged.
          failure = {
            status: upstream.status,
            message: scrubbed(messageIn(answer), credentials),
          };
          request.log.warn(
            {
              account: chosen.name,
              status: upstream.status,
              outcome: outcome.kind,
              attempt,
            },
            "An AI Account could not turn speech into text.",
          );
          if (outcome.kind === "refused") {
            break;
          }
        }
        return await refuse(failure.status, failure.message);
      } finally {
        for (const end of turns.splice(0).reverse()) {
          end();
        }
      }
    },
  );
}

/** What an AI Provider's error says, or that it refused. */
function messageIn(answer: string): string {
  try {
    const body = JSON.parse(answer) as {
      error?: { message?: unknown } | string;
      message?: unknown;
    };
    const message =
      typeof body.error === "object" ? body.error.message : body.message;
    if (typeof message === "string" && message !== "") {
      return message.slice(0, 500);
    }
  } catch {
    // Not JSON: nothing of it is passed on.
  }
  return "The AI Provider refused the recording.";
}
