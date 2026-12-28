import { createEventBus, memoryEventStore } from "@ai-office/events";
import {
  buildGateway,
  createAgentWork,
  createPricing,
  memoryModelPriceStore,
  memoryRequestLog,
  staticAccounts,
  staticKeys,
  type GatewayCaller,
} from "@ai-office/gateway";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  createOfficeSettings,
  createPaidFeatures,
  memoryStores,
} from "@ai-office/orchestrator";
import { managerRole } from "@ai-office/shared";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth } from "../test-support.ts";
import { createDictation, gatewayTranscribe } from "./dictation.ts";

// AI Office with its AI Gateway and a fake AI Provider, for Dictation's
// tests: a recording goes in at the page's own route, and all that is
// between it and the AI Provider is real. Not used by the server.

/** Silence, as the page sends it: 16 kHz mono WAV. */
export function wavFile(seconds: number): Buffer {
  const data = Buffer.alloc(Math.round(seconds * 16_000) * 2);
  const header = Buffer.from(
    "RIFF\0\0\0\0WAVEfmt \u0010\0\0\0\u0001\0\u0001\0\0\0\0\0\0\0\0\0\u0002\0\u0010\0data\0\0\0\0",
    "latin1",
  );
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

export const managerKey = "aio_gk_themanagersownkeyfordictationtests0000";

export async function dictationOffice(
  options: {
    /** The AI Provider's answer to each recording. */
    readonly answer?: (count: number) => Response | Promise<Response>;
    readonly timeoutMs?: number;
  } = {},
) {
  const events = createEventBus({ store: memoryEventStore() });
  const stores = memoryStores();
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
  const settings = createOfficeSettings({
    store: stores.office,
    floors: stores.floors,
    events,
  });
  const pricing = createPricing({ store: memoryModelPriceStore(), events });
  const paidFeatures = createPaidFeatures({
    store: stores.paidFeatures,
    notices: { raise: () => Promise.resolve({} as never) },
    events,
    timeZone: () => Promise.resolve("Europe/London"),
    usdPer: () => Promise.resolve(1),
    publicUrl: "https://office.example",
  });
  const lines: string[] = [];
  const logger = createLogger({
    level: "trace",
    secrets: [],
    destination: {
      write(line: string) {
        lines.push(line);
      },
    },
  });
  const work = createAgentWork();
  const requestLog = memoryRequestLog();
  const callers: Record<string, GatewayCaller> = {};
  let asked = 0;
  const gateway = await buildGateway({
    logger,
    accounts: staticAccounts({
      id: null,
      name: "OpenRouter",
      apiKey: "sk-or-v1-dictationTest0123456789",
      baseUrl: "https://provider.example",
      apiFormat: "openai",
      transcription: { path: "/audio/transcriptions", dialect: "openai" },
    }),
    keys: {
      authenticate: (key) => staticKeys(callers).authenticate(key),
      allowsBrowserOrigin: () => Promise.resolve(false),
    },
    requestLog,
    pricing,
    paidFeatures,
    work,
    storeBodies: () => true,
    retries: () => ({ attempts: 1, delayMs: 1, multiplier: 1 }),
    fetch: () => {
      asked += 1;
      return Promise.resolve(
        (options.answer ?? (() => Response.json({ text: "Fix the basket." })))(
          asked,
        ),
      );
    },
  });
  const url = await gateway.listen({ port: 0, host: "127.0.0.1" });
  const dictation = createDictation({
    settings,
    paidFeatures,
    pricing,
    floors: stores.floors,
    agents: stores.agents,
    transcribe: gatewayTranscribe({
      url,
      key: () => Promise.resolve(managerKey),
      work: (agentId, of) => work.open(agentId, of),
      ...(options.timeoutMs === undefined
        ? {}
        : { timeoutMs: options.timeoutMs }),
    }),
  });
  paidFeatures.register("dictation", { needs: () => dictation.needs() });
  const server = await buildApp({
    logger,
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events,
    stores,
    github,
    paidFeatures,
    pricing,
    dictation,
  });
  const owner = await signIn(server);
  await server.inject({
    method: "POST",
    url: "/api/floors",
    headers: owner.headers,
    payload: { repository: "adrianeyre/web-shop" },
  });
  const manager = (await stores.agents.list("web-shop")).find(
    ({ role }) => role === managerRole,
  );
  callers[managerKey] = {
    kind: "agent",
    keyId: "manager-key",
    agentId: manager?.id ?? "",
    floorId: "web-shop",
    name: "Manager",
    aiProvider: "Claude",
  };
  const call = (method: "GET" | "PUT", path: string, payload?: object) =>
    server.inject({
      method,
      url: path,
      headers: owner.headers,
      ...(payload === undefined ? {} : { payload }),
    });
  return {
    server,
    owner,
    events,
    lines,
    records: requestLog.records,
    managerId: manager?.id,
    asked: () => asked,
    call,
    /** Chooses the Model and turns Dictation on, with a limit. */
    async turnOn(
      model = "whisper-1",
      limit: object = { unit: "money", amount: 5, currency: "USD" },
    ) {
      await call("PUT", "/api/office/dictation", { model });
      return call("PUT", "/api/office/paid-features/dictation", {
        enabled: true,
        limit,
      });
    },
    dictate: (audio: Buffer, floorId = "web-shop") =>
      server.inject({
        method: "POST",
        url: `/api/floors/${floorId}/dictation`,
        headers: { ...owner.headers, "content-type": "audio/wav" },
        payload: audio,
      }),
    async close() {
      await server.close();
      await gateway.close();
    },
  };
}

export type DictationOffice = Awaited<ReturnType<typeof dictationOffice>>;
