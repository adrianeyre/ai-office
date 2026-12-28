import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";

import { gatewayKeys, gatewayRequests } from "@ai-office/db";
import { postgresTest } from "@ai-office/db/testing";
import { pino } from "pino";
import { afterEach, describe, expect, it } from "vitest";

import { directoryFixtureRecorder } from "../fixtures.ts";
import { staticKeys } from "../keys/keys.ts";
import { databaseRequestLog, memoryRequestLog } from "../request-log.ts";
import type { RequestLog } from "../request-log.ts";
import {
  accountKey,
  gatewayKey,
  startFakeUpstream,
  startGateway,
  testCaller,
} from "../test-support.ts";
import { createAgentWork } from "../work.ts";
import { formOf, mp3File, wavFile } from "./sounds.ts";

// Attacks on the transcription endpoint (Dictation PRD, Security): a key
// the Owner did not allow, an Agent's sandbox that says it is Dictation, a
// file that is not audio, one too long or too large, and a look for what
// was said wherever it might have been left.

const allowedKey = "aio_gk_akeytheownerallowedtotranscribe000000000";
const sandboxKey = "aio_gk_adasownkeyforhersandboxcalls00000000000";
const keys = staticKeys({
  [gatewayKey]: testCaller,
  [allowedKey]: {
    kind: "owner_tool",
    keyId: "allowed-key",
    name: "recorder",
    transcription: true,
  },
  [sandboxKey]: {
    kind: "agent",
    keyId: "ada-key",
    agentId: "ada",
    floorId: "web-shop",
    name: "Ada",
    aiProvider: "Claude",
  },
});

const said = "The launch word is heliotrope.";

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {
    await close();
  }
});

async function setUp(
  options: {
    readonly requestLog?: RequestLog;
    readonly status?: number;
    readonly answer?: string;
    readonly fixtures?: string;
  } = {},
) {
  const upstream = await startFakeUpstream((_request, response) => {
    response.writeHead(options.status ?? 200, {
      "content-type": "application/json",
      "x-request-id": "req_1",
    });
    response.end(options.answer ?? JSON.stringify({ text: said }));
  });
  closers.push(() => upstream.close());
  const lines: string[] = [];
  const logger = pino(
    { level: "trace" },
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        lines.push(chunk.toString());
        done();
      },
    }),
  );
  const memory = memoryRequestLog();
  const work = createAgentWork();
  const gateway = await startGateway({
    account: {
      id: null,
      name: "test-account",
      apiKey: accountKey,
      baseUrl: upstream.url,
      apiFormat: "openai",
      transcription: { path: "/audio/transcriptions", dialect: "openai" },
    },
    keys,
    work,
    logger,
    requestLog: options.requestLog ?? memory,
    // As the Owner may have it: every body is kept.
    storeBodies: () => true,
    ...(options.fixtures === undefined
      ? {}
      : {
          fixtureRecorder: directoryFixtureRecorder(options.fixtures, {
            secrets: [],
          }),
        }),
  });
  closers.push(() => gateway.close());
  const post = (
    key: string | undefined,
    body: FormData | string,
    headers: Record<string, string> = {},
  ) =>
    fetch(`${gateway.url}/v1/audio/transcriptions`, {
      method: "POST",
      headers: {
        ...(key === undefined ? {} : { authorization: `Bearer ${key}` }),
        ...headers,
      },
      body,
    });
  return { upstream, post, work, lines, records: memory.records };
}

describe("who may turn speech into text", () => {
  it("is nobody without a key, nor with one the Owner did not allow", async () => {
    const { post, upstream } = await setUp();
    expect((await post(undefined, formOf(wavFile(1)))).status).toBe(401);
    expect((await post("aio_gk_nothing", formOf(wavFile(1)))).status).toBe(401);
    const refused = await post(gatewayKey, formOf(wavFile(1)));
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain("API Key Management");
    expect(upstream.received).toEqual([]);
    expect((await post(allowedKey, formOf(wavFile(1)))).status).toBe(200);
  });

  it("is no Agent's sandbox, whatever it says it is for", async () => {
    const { post, upstream, work } = await setUp();
    const other = work.open("ada", { issue: 7 });
    const paid = work.open("ada", { paidFeature: "telegram" });
    const others = work.open("mary", { paidFeature: "dictation" });
    for (const headers of [
      {},
      { "x-ai-office-work": "dictation" },
      { "x-ai-office-paid-feature": "dictation" },
      { "x-ai-office-work": other.token },
      { "x-ai-office-work": paid.token },
      // Another Agent's, were it ever to leak.
      { "x-ai-office-work": others.token },
    ]) {
      const response = await post(sandboxKey, formOf(wavFile(1)), headers);
      expect(response.status, JSON.stringify(headers)).toBe(403);
    }
    expect(upstream.received).toEqual([]);
  });

  it("is not Dictation's work once that call is over", async () => {
    const { post, work } = await setUp();
    const opened = work.open("ada", { paidFeature: "dictation" });
    opened.close();
    expect(
      (
        await post(sandboxKey, formOf(wavFile(1)), {
          "x-ai-office-work": opened.token,
        })
      ).status,
    ).toBe(403);
  });
});

describe("a file sent as a recording", () => {
  it("is refused unsent when it is not audio, whatever it calls itself", async () => {
    const { post, upstream, records } = await setUp();
    for (const [name, file] of [
      ["speech.wav", Buffer.from("#!/bin/sh\nrm -rf /")],
      ["speech.mp3", Buffer.from("<svg onload=alert(1)>")],
      ["speech.flac", Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0, 0])],
      ["speech.ogg", Buffer.alloc(0)],
      ["../../etc/passwd", Buffer.from("root:x:0:0")],
    ] as const) {
      const response = await post(
        allowedKey,
        formOf(file, { model: "whisper-1" }, name),
      );
      expect(response.status, name).toBe(400);
    }
    expect(upstream.received).toEqual([]);
    expect(records).toHaveLength(5);
  });

  it("is refused unsent when it is longer than 10 minutes, though its header says it is short", async () => {
    const { post, upstream } = await setUp();
    const lying = wavFile(601);
    lying.writeUInt32LE(32_000, 40);
    for (const file of [wavFile(601), lying, mp3File(23_100)]) {
      const response = await post(allowedKey, formOf(file));
      expect(response.status).toBe(413);
      expect(await response.text()).toContain("10 minutes");
    }
    expect(upstream.received).toEqual([]);
  });

  it("is refused when it is larger than 25 MB, before all of it is read", async () => {
    const { post, upstream } = await setUp();
    const response = await post(allowedKey, formOf(wavFile(300, 48_000))).catch(
      () => undefined,
    );
    // The connection may close before the answer is read.
    expect(response?.status ?? 413).toBe(413);
    expect(upstream.received).toEqual([]);
  });

  it("is refused in any form but the one asked for", async () => {
    const { post, upstream } = await setUp();
    const cases: [FormData | string, Record<string, string>][] = [
      ["{}", { "content-type": "application/json" }],
      ["x", { "content-type": "multipart/form-data" }],
      ["x", { "content-type": "multipart/form-data; boundary=b" }],
      [formOf(undefined), {}],
      [formOf("not a file"), {}],
      [formOf(wavFile(1), {}), {}],
      [formOf(wavFile(1), { model: "a".repeat(500) }), {}],
      [formOf(wavFile(1), { model: "m", language: "en\r\nx: y" }), {}],
      [formOf(wavFile(1), { model: "m", temperature: "9" }), {}],
      [formOf(wavFile(1), { model: "m", response_format: "srt" }), {}],
      [formOf(wavFile(1), { model: "m", stream: "true" }), {}],
    ];
    for (const [body, headers] of cases) {
      const response = await post(allowedKey, body, headers);
      expect([400, 415]).toContain(response.status);
    }
    expect(upstream.received).toEqual([]);
  });

  it("cannot add a field to what the AI Provider is sent", async () => {
    const { post, upstream } = await setUp();
    await post(
      allowedKey,
      formOf(wavFile(1), {
        model: "whisper-1",
        prompt:
          'x\r\n------ai-office\r\ncontent-disposition: form-data; name="model"\r\n\r\nother',
      }),
    );
    const { headers, body } = upstream.received[0] ?? {};
    const boundary = /boundary=(.+)$/.exec(
      headers?.["content-type"] ?? "",
    )?.[1];
    // Its own parts, and no more: model, prompt and file.
    expect(body?.split(`--${boundary ?? ""}`)).toHaveLength(5);
  });
});

/** Everything under `folder`, as text. */
async function filesIn(folder: string): Promise<string[]> {
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  });
  return Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => readFile(join(entry.parentPath, entry.name), "latin1")),
  );
}

describe("what was said", () => {
  postgresTest(
    "is not in the history, a log, a fixture or a temporary file, with bodies kept and every line logged",
    async ({ database }) => {
      await database.db.insert(gatewayKeys).values({
        id: "allowed-key",
        kind: "owner_tool",
        name: "recorder",
        hint: "aio_gk_akey",
        keyHash: "hash",
        createdAt: new Date(),
      });
      const folder = await mkdtemp(join(tmpdir(), "ai-office-dictation-"));
      closers.push(() => rm(folder, { recursive: true, force: true }));
      const before = process.env["TMPDIR"];
      process.env["TMPDIR"] = folder;
      closers.push(() => {
        if (before === undefined) {
          delete process.env["TMPDIR"];
        } else {
          process.env["TMPDIR"] = before;
        }
        return Promise.resolve();
      });
      // A sound that can be looked for.
      const sound = wavFile(3);
      sound.write("soundmarkheliotrope", 1000, "latin1");
      const { post, lines } = await setUp({
        requestLog: databaseRequestLog(database.db),
        fixtures: folder,
      });
      const response = await post(
        allowedKey,
        formOf(sound, { model: "whisper-1", prompt: "heliotrope, mauve" }),
      );
      expect(await response.json()).toMatchObject({ text: said });

      // Refused with what it heard in its error: not logged either.
      const refusing = await setUp({
        requestLog: databaseRequestLog(database.db),
        fixtures: folder,
        status: 400,
        answer: JSON.stringify({ error: { message: `Refused: ${said}` } }),
      });
      expect((await refusing.post(allowedKey, formOf(sound))).status).toBe(400);

      const rows = await database.db.select().from(gatewayRequests);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        endpoint: "transcriptions",
        audioSeconds: 3,
      });
      const left = [
        JSON.stringify(rows),
        ...lines,
        ...refusing.lines,
        ...(await filesIn(folder)),
      ];
      expect(lines.length).toBeGreaterThan(0);
      for (const text of left) {
        expect(text).not.toContain("heliotrope");
        expect(text).not.toContain(
          Buffer.from("soundmarkheliotrope").toString("base64").slice(2, 20),
        );
      }
    },
  );

  it("and the AI Account's key, are not passed on by an AI Provider that repeats it", async () => {
    const { post } = await setUp({
      answer: JSON.stringify({ text: `Your key is ${accountKey}.` }),
    });
    expect(
      await (await post(allowedKey, formOf(wavFile(1)))).text(),
    ).not.toContain(accountKey);
  });
});
