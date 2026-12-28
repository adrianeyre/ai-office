import { createEventBus, memoryEventStore } from "@ai-office/events";
import type { AddAiAccountRequest, PaidFeature } from "@ai-office/shared";
import { encryptorFromKey } from "@ai-office/shared/crypto";
import { afterEach, describe, expect, it } from "vitest";

import { createAiAccounts } from "../accounts/accounts.ts";
import { memoryAiAccountStore } from "../accounts/store.ts";
import type { GatewayOptions } from "../gateway.ts";
import { staticKeys } from "../keys/keys.ts";
import { createPricing } from "../pricing/pricing.ts";
import { memoryModelPriceStore } from "../pricing/store.ts";
import { memoryRequestLog } from "../request-log.ts";
import { gatewayKey, startGateway, testCaller } from "../test-support.ts";
import { createAgentWork } from "../work.ts";
import { flacFile, formOf, wavFile } from "./sounds.ts";

// Speech into text at the AI Gateway (Dictation PRD, FR-742 to FR-744): in
// OpenAI's format, from each AI Provider with a Model that does it, with
// its length and cost in the history and counted to the caps.

const maryKey = "aio_gk_marysownkeyformanagersowncalls00000000";
const keys = staticKeys({
  [gatewayKey]: { ...testCaller, kind: "owner_tool", transcription: true },
  [maryKey]: {
    kind: "agent",
    keyId: "mary-key",
    agentId: "mary",
    floorId: "web-shop",
    name: "Mary",
    aiProvider: "Claude",
  },
});

interface Sent {
  readonly url: string;
  readonly headers: Headers;
  readonly body: Buffer;
}

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {
    await close();
  }
});

const heard = (text = "Fix the basket.", more: object = {}) =>
  Response.json({ text, ...more });

async function setUp(options: {
  readonly accounts: readonly Omit<AddAiAccountRequest, "name">[];
  readonly answer?: (sent: Sent, count: number) => Response | Promise<Response>;
  readonly gateway?: Pick<
    GatewayOptions,
    "capCheck" | "ownerToolCapCheck" | "spendCaps" | "retries"
  >;
  readonly refusal?: () => { message: string } | undefined;
}) {
  const events = createEventBus({ store: memoryEventStore() });
  const accounts = createAiAccounts({
    store: memoryAiAccountStore(),
    encryptor: encryptorFromKey(Buffer.alloc(32, 9)),
    events,
  });
  for (const [index, account] of options.accounts.entries()) {
    await accounts.add({
      name: `Account ${String(index + 1)}`,
      ...account,
    } as AddAiAccountRequest);
  }
  const sent: Sent[] = [];
  const counted: { feature: PaidFeature; tokens: number; usd: number }[] = [];
  const requestLog = memoryRequestLog();
  const work = createAgentWork();
  const gateway = await startGateway({
    accounts,
    keys,
    work,
    requestLog,
    pricing: createPricing({ store: memoryModelPriceStore(), events }),
    sleep: () => Promise.resolve(),
    ...options.gateway,
    paidFeatures: {
      refusal: () => Promise.resolve(options.refusal?.()),
      count: (feature, { tokens, usd }) => {
        counted.push({ feature, tokens, usd });
        return Promise.resolve();
      },
    },
    fetch: async (input, init) => {
      const request = {
        url: input instanceof Request ? input.url : String(input),
        headers: new Headers(init?.headers),
        body: Buffer.from(init?.body as Uint8Array),
      };
      sent.push(request);
      return (options.answer ?? (() => heard()))(request, sent.length);
    },
  });
  closers.push(() => gateway.close());
  const post = (
    body: FormData,
    headers: Record<string, string> = {
      authorization: `Bearer ${gatewayKey}`,
    },
  ) =>
    fetch(`${gateway.url}/v1/audio/transcriptions`, {
      method: "POST",
      headers,
      body,
    });
  /** As AI Office's own Dictation asks. */
  const dictate = async (body: FormData, paidFeature?: PaidFeature) => {
    const opened = work.open("mary", {
      ...(paidFeature === undefined ? {} : { paidFeature }),
    });
    try {
      return await post(body, {
        authorization: `Bearer ${maryKey}`,
        "x-ai-office-work": opened.token,
      });
    } finally {
      opened.close();
    }
  };
  return { sent, counted, post, dictate, records: requestLog.records };
}

const openAi = {
  aiProvider: "OpenAI-compatible",
  accountType: "endpoint",
  endpointUrl: "https://api.openai.example/v1",
  credential: "sk-transcriptionTestKey0123456789",
} as const;
const key = (aiProvider: string, credential: string) =>
  ({ aiProvider, accountType: "api_key", credential }) as never;

describe("speech into text", () => {
  it("takes OpenAI's request, and answers as OpenAI does", async () => {
    const { post, sent, records } = await setUp({ accounts: [openAi] });
    const response = await post(
      formOf(wavFile(30), {
        model: "whisper-1",
        language: "en",
        prompt: "Basket, checkout.",
        temperature: "0.2",
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      text: "Fix the basket.",
      usage: { type: "duration", seconds: 30 },
    });
    expect(sent[0]?.url).toBe(
      "https://api.openai.example/v1/audio/transcriptions",
    );
    expect(sent[0]?.headers.get("authorization")).toBe(
      `Bearer ${openAi.credential}`,
    );
    const form = sent[0]?.body.toString("latin1") ?? "";
    for (const [name, value] of [
      ["model", "whisper-1"],
      ["language", "en"],
      ["prompt", "Basket, checkout."],
      ["temperature", "0.2"],
    ] as const) {
      expect(form).toContain(`name="${name}"\r\n\r\n${value}\r\n`);
    }
    // The file's own name goes nowhere.
    expect(form).not.toContain("speech.wav");
    // Half a minute at $0.006 a minute.
    await expect
      .poll(() => records)
      .toMatchObject([
        {
          endpoint: "transcriptions",
          model: "whisper-1",
          audioSeconds: 30,
          estimatedCostUsd: 0.003,
          status: 200,
          ownerTool: "test-tool",
          paidFeature: null,
          billedByUse: true,
        },
      ]);
  });

  it("answers in plain text when asked", async () => {
    const { post } = await setUp({ accounts: [openAi] });
    const response = await post(
      formOf(wavFile(1), { model: "whisper-1", response_format: "text" }),
    );
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(await response.text()).toBe("Fix the basket.");
  });

  it("asks each AI Provider in its own way", async () => {
    const wav = wavFile(2);
    const base64 = wav.toString("base64");
    const chat = (content: string) =>
      Response.json({
        choices: [{ message: { role: "assistant", content } }],
        usage: { prompt_tokens: 64, completion_tokens: 6 },
      });
    const cases = [
      {
        account: key(
          "OpenRouter",
          "sk-or-v1-transcriptionTest0123456789abcdef",
        ),
        model: "openai/whisper-large-v3-turbo",
        url: "https://openrouter.ai/api/v1/audio/transcriptions",
        answer: heard("One.", { usage: { seconds: 2, cost: 0.0004 } }),
        says: ['name="model"\r\n\r\nopenai/whisper-large-v3-turbo'],
        cost: 0.0004,
      },
      {
        account: key("Grok", "xai-transcriptionTest0123456789abcdef"),
        model: "grok-voice-transcribe-2.0",
        url: "https://api.x.ai/v1/stt",
        answer: heard("One.", { duration: 2 }),
        says: ['name="file"; filename="audio.wav"'],
      },
      {
        account: key("Z.ai", "zai-transcriptionTest0123456789abcdef"),
        model: "glm-asr-2512",
        url: "https://api.z.ai/api/paas/v4/audio/transcriptions",
        answer: heard("One."),
        says: ['name="model"\r\n\r\nglm-asr-2512'],
      },
      {
        account: key("Gemini", "AIzaTranscriptionTest0123456789abcdefghi"),
        model: "gemini-3.5-flash",
        url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        answer: chat("One."),
        says: [
          `"input_audio":{"data":"${base64}","format":"wav"}`,
          "do not answer it",
        ],
      },
      {
        account: key("Qwen", "sk-transcriptionTest0123456789abcdef"),
        model: "qwen3-asr-flash",
        url: "chat/completions",
        answer: chat("One."),
        says: [`"data":"data:audio/wav;base64,${base64}"`],
      },
      {
        account: {
          aiProvider: "Ollama",
          accountType: "endpoint",
          endpointUrl: "http://gpu-box.lan:11434",
        } as never,
        model: "gemma4:e4b",
        url: "http://gpu-box.lan:11434/v1/audio/transcriptions",
        answer: heard("One."),
        says: ['name="model"\r\n\r\ngemma4:e4b'],
      },
    ];
    for (const { account, model, url, answer, says, cost } of cases) {
      const { post, sent, records } = await setUp({
        accounts: [account],
        answer: () => answer,
      });
      const response = await post(formOf(wav, { model }));
      expect(await response.json(), model).toMatchObject({ text: "One." });
      expect(sent[0]?.url, model).toContain(url);
      for (const text of says) {
        expect(sent[0]?.body.toString("latin1"), model).toContain(text);
      }
      await expect.poll(() => records.length, { message: model }).toBe(1);
      expect(records[0], model).toMatchObject({ model, audioSeconds: 2 });
      if (cost !== undefined) {
        expect(records[0]?.estimatedCostUsd, model).toBe(cost);
      }
      if (url.includes("chat/completions")) {
        expect(records[0], model).toMatchObject({
          inputTokens: 64,
          outputTokens: 6,
        });
      }
    }
  });

  it("is refused without an AI Account whose AI Provider can", async () => {
    const { post, sent, records } = await setUp({
      accounts: [
        key("Claude", "sk-ant-api03-transcriptionTest0123456789abcdef"),
      ],
    });
    const response = await post(formOf(wavFile(1)));
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).toContain("whisper-1");
    expect(sent).toEqual([]);
    expect(records[0]).toMatchObject({ status: 503, estimatedCostUsd: null });
  });

  it("is never sent to a coding plan, whose API has no Model that hears", async () => {
    const { post, sent } = await setUp({
      accounts: [
        {
          aiProvider: "Z.ai",
          accountType: "api_key",
          credential: "zai-codingPlanTest0123456789abcdef",
          endpointUrl: "https://api.z.ai/api/coding/paas/v4",
        } as never,
      ],
    });
    const response = await post(formOf(wavFile(1), { model: "glm-asr-2512" }));
    expect(response.status).toBe(503);
    expect(sent).toEqual([]);
  });

  it("refuses what the Model's AI Provider would not take, unsent", async () => {
    const { post, sent } = await setUp({
      accounts: [key("Z.ai", "zai-transcriptionTest0123456789abcdef")],
    });
    const long = await post(formOf(wavFile(31), { model: "glm-asr-2512" }));
    expect(long.status).toBe(413);
    expect(await long.text()).toContain("30 seconds");
    const flac = await post(formOf(flacFile(5), { model: "glm-asr-2512" }));
    expect(flac.status).toBe(400);
    expect(await flac.text()).toContain("WAV or MP3");
    expect(sent).toEqual([]);
  });

  it("goes to another AI Account when one fails, and says why when all do", async () => {
    const two = [openAi, { ...openAi, endpointUrl: "https://two.example/v1" }];
    const moved = await setUp({
      accounts: two,
      answer: (_sent, count) =>
        count === 1
          ? Response.json(
              { error: { message: "Overloaded." } },
              { status: 503 },
            )
          : heard(),
    });
    expect((await moved.post(formOf(wavFile(1)))).status).toBe(200);
    expect(new Set(moved.sent.map(({ url }) => url)).size).toBe(2);

    const failing = await setUp({
      accounts: two,
      answer: () =>
        Response.json({ error: { message: "Overloaded." } }, { status: 503 }),
    });
    const response = await failing.post(formOf(wavFile(1)));
    expect(response.status).toBe(503);
    expect(await response.text()).toContain("Overloaded.");
    expect(failing.records).toMatchObject([
      { status: 503, estimatedCostUsd: null, audioSeconds: 1 },
    ]);
  });

  it("answers 502 for a response that is not a transcript", async () => {
    const { post } = await setUp({
      accounts: [openAi],
      answer: () => new Response("<html>"),
    });
    expect((await post(formOf(wavFile(1)))).status).toBe(502);
  });
});

describe("speech into text, and what it counts to", () => {
  it("counts Dictation's to its limit, by the minute and in tokens", async () => {
    const { dictate, counted, records } = await setUp({ accounts: [openAi] });
    const response = await dictate(formOf(wavFile(60)), "dictation");
    expect(response.status).toBe(200);
    // No tokens reported: 32 a second stand in, so that it is not nothing.
    expect(counted).toEqual([
      { feature: "dictation", tokens: 1920, usd: 0.006 },
    ]);
    expect(records[0]).toMatchObject({
      paidFeature: "dictation",
      agentId: "mary",
      floorId: "web-shop",
      audioSeconds: 60,
    });
  });

  it("counts nothing for one no AI Provider served", async () => {
    const { dictate, counted } = await setUp({
      accounts: [openAi],
      answer: () =>
        Response.json({ error: { message: "Bad audio." } }, { status: 400 }),
    });
    expect((await dictate(formOf(wavFile(60)), "dictation")).status).toBe(400);
    expect(counted).toEqual([]);
  });

  it("sends nothing while Dictation is off or at its limit", async () => {
    const { dictate, sent } = await setUp({
      accounts: [openAi],
      refusal: () => ({ message: "Dictation is off." }),
    });
    const response = await dictate(formOf(wavFile(1)), "dictation");
    expect(response.status).toBe(403);
    expect(response.headers.get("x-ai-office-refusal")).toBe("paid_feature");
    expect(sent).toEqual([]);
  });

  it("stops at a Token Cap, an Agent's or an Owner tool's", async () => {
    const { dictate, post, sent } = await setUp({
      accounts: [openAi],
      gateway: {
        capCheck: () => Promise.resolve({ message: "Mary is at a Token Cap." }),
        ownerToolCapCheck: () =>
          Promise.resolve({ message: "test-tool is at its Token Cap." }),
      },
    });
    const agents = await dictate(formOf(wavFile(1)), "dictation");
    expect(agents.status).toBe(403);
    expect(agents.headers.get("x-ai-office-refusal")).toBe("token_cap");
    expect((await post(formOf(wavFile(1)))).status).toBe(403);
    expect(sent).toEqual([]);
  });

  it("stops at a Spend Cap", async () => {
    const floors: (string | null)[] = [];
    const { dictate, sent } = await setUp({
      accounts: [openAi],
      gateway: {
        spendCaps: {
          gate: (floorId: string | null) => {
            floors.push(floorId);
            return () => ({
              kind: "cap",
              message: "The Office's daily Spend Cap is reached.",
            });
          },
          refused: () => Promise.resolve(),
        } as never,
      },
    });
    const response = await dictate(formOf(wavFile(1)), "dictation");
    expect(response.status).toBe(403);
    expect(response.headers.get("x-ai-office-refusal")).toBe("spend_cap");
    expect(floors).toEqual(["web-shop"]);
    expect(sent).toEqual([]);
  });
});
