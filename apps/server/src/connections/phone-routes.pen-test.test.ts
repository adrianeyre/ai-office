import {
  createPhone,
  createTwilioApi,
  memoryCommunicationsStore,
  memoryPhoneStore,
  connectionCredentialsContext,
  type OutsideQuestion,
} from "@ai-office/communications";
import {
  fakeOwnerNumber,
  fakeTwilioAccount,
  heardOn,
  nextOf,
  serveFakeTwilio,
  signedAsTwilio,
  type FakeTwilioRequest,
} from "@ai-office/communications/testing/twilio";
import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createRedactor, phoneInfoSchema } from "@ai-office/shared";
import { encryptorFromKey } from "@ai-office/shared/crypto";
import { afterEach, describe, expect, it } from "vitest";

import { hashPassword, verifyPassword } from "../auth/password.ts";
import { probedApp, probeStart } from "../pen-test-support.ts";
import { signIn } from "../test-support.ts";
import { twilioRequestLimits } from "./phone-routes.ts";

// Anyone against `POST /api/phone/calls/<address>/<step>` (Texts and calls
// PRD, FR-722, FR-729, FR-730, FR-735, FR-736, §7; ADR 0043), on the real
// app, with a fake Twilio. It needs no session, so all that is proved is
// what a signature proves: that Twilio sent this, for this step of a call
// that is going. What a call that is believed can do is probed in the
// orchestrator's `outside/phone-scenario.test.ts`.

const pin = "482913";
const publicUrl = "https://office.example.com";
const refusedBody = { error: "unauthorized", message: "Refused." };

const close: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const each of close.splice(0)) {
    await each();
  }
});

async function setUp(address = publicUrl) {
  const fake = await serveFakeTwilio();
  const clock = { now: probeStart };
  const now = () => clock.now;
  const connections = memoryCommunicationsStore();
  const store = memoryPhoneStore();
  const encryptor = encryptorFromKey(Buffer.alloc(32, 7));
  const id = "connection-1";
  await connections.addConnection({
    id,
    name: "My phone",
    type: "twilio",
    credentials: encryptor.encrypt(
      JSON.stringify(fakeTwilioAccount),
      connectionCredentialsContext(id),
    ),
    settings: { from: "001" },
    hint: "account AC0123…",
    rules: {
      actionNotices: true,
      infoNotices: false,
      workComplete: false,
      floorIds: [],
    },
    detailLevel: "titles_and_summaries",
    paused: false,
    status: "ok",
    consecutiveFailures: 0,
    createdAt: clock.now,
    digestCursor: 0,
    lastDigestAt: null,
  });
  const question: OutsideQuestion = {
    floor: { id: "web-shop", name: "web-shop" },
    subject: "issue:41",
    fingerprint: "print",
    kind: "issue",
    title: "It waits",
    questions: [{ text: "Which currency?" }],
    noticeId: "notice-1",
    path: "/",
  };
  const answers: string[] = [];
  const raised: string[] = [];
  let asked = 0;
  const events = createEventBus({ store: memoryEventStore(), now });
  const phone = createPhone({
    store,
    connections,
    api: createTwilioApi({ apiUrl: fake.url }),
    office: {
      waiting() {
        asked += 1;
        return Promise.resolve([question]);
      },
      answerIssue(_key, text) {
        answers.push(text);
        return Promise.resolve({ outcome: "answered", said: "Thank you." });
      },
    },
    notices: {
      open: () =>
        Promise.resolve([
          {
            id: "notice-1",
            kind: "action" as const,
            title: "Which currency?",
            floorId: "web-shop",
            issue: null,
            pullRequest: null,
            ciRunUrl: null,
            links: [],
            createdAt: probeStart,
          },
        ]),
      raise: ({ title }) => {
        raised.push(title);
        return Promise.resolve({ id: "notice-2" });
      },
    },
    isFailedDeployment: () => Promise.resolve(false),
    floorName: (floorId) => Promise.resolve(floorId),
    paid: {
      isOn: () => Promise.resolve(true),
      reserve: () => Promise.resolve({ ok: true, id: "use-1" }),
      settle: () => Promise.resolve(),
      release: () => Promise.resolve(),
      countBetween: () => Promise.resolve(0),
    },
    pins: { hash: hashPassword, verify: verifyPassword },
    encryptor,
    events,
    timeZone: () => Promise.resolve("Europe/London"),
    usdPer: () => Promise.resolve(undefined),
    publicUrl: address,
    redactor: createRedactor(),
    now,
  });
  const probed = await probedApp({ phone, clock, events, publicUrl: address });
  close.push(() => probed.server.close(), fake.close);
  const owner = await signIn(probed.server);
  const api = (
    method: "GET" | "PUT" | "POST" | "PATCH",
    path: string,
    payload?: object,
  ) =>
    probed.server.inject({
      method,
      url: `/api/connections/${id}/phone${path}`,
      headers: owner.headers,
      ...(payload === undefined ? {} : { payload }),
    });
  await api("PATCH", "", {
    callKinds: ["questions"],
    textPriceUsd: 0.05,
    callMinutePriceUsd: 0.02,
  });
  await api("PUT", "/number", { number: fakeOwnerNumber });
  await api("POST", "/confirm", {
    code: /\d{6}/.exec(fake.texts[0]?.body ?? "")?.[0],
  });
  /** Twilio's request, or anybody's, as it arrives. */
  const post = (
    { url, fields, signature }: FakeTwilioRequest,
    options: { signed?: boolean; ip?: string; raw?: string } = {},
  ) =>
    probed.server.inject({
      method: "POST",
      url: new URL(url).pathname,
      remoteAddress: options.ip ?? "54.172.60.1",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        ...(options.signed === false
          ? {}
          : { "x-twilio-signature": signature }),
      },
      payload: options.raw ?? new URLSearchParams(fields).toString(),
    });
  /** The Owner's phone rings. */
  const ring = async () => {
    clock.now = new Date(clock.now.getTime() + 16 * 60_000);
    await phone.look();
    const call = fake.calls.at(-1);
    if (call === undefined) {
      throw new Error("Nobody was rung.");
    }
    const url = call.asked["Url"] ?? "";
    return { call, url };
  };
  return {
    ...probed,
    fake,
    phone,
    store,
    api,
    post,
    ring,
    answers,
    raised,
    events,
    /** How often the Office was asked anything. */
    reached: () => asked,
  };
}

describe("the way in from Twilio (FR-735)", () => {
  it("refuses unsigned, altered, replayed and unknown requests alike, and reaches nothing", async () => {
    const s = await setUp();
    await s.api("PUT", "/pin", { pin });
    const { call, url } = await s.ring();
    const before = await s.store.going();
    const reached = s.reached();
    const right = s.fake.request(call, url);
    const step = (to: string) => url.replace(/0$/, to);
    const forged = (fields: Record<string, string>, authToken?: string) => ({
      ...right,
      fields,
      signature: signedAsTwilio(url, fields, authToken),
    });
    const elsewhere = `${publicUrl}/api/phone/calls/${"A".repeat(43)}/0`;
    const attempts: [string, ReturnType<typeof s.post>][] = [
      ["unsigned", s.post(right, { signed: false })],
      ["an empty signature", s.post({ ...right, signature: "" })],
      ["another secret's", s.post(forged(right.fields, "0".repeat(32)))],
      [
        "altered",
        s.post({ ...right, fields: { ...right.fields, Digits: pin } }),
      ],
      ["a step to come", s.post(s.fake.request(call, step("1")))],
      ["a signature for another step", s.post({ ...right, url: step("1") })],
      ["another call's address", s.post(s.fake.request(call, elsewhere))],
      [
        "another call",
        s.post(forged({ ...right.fields, CallSid: `CA${"e".repeat(32)}` })),
      ],
      [
        "another account",
        s.post(forged({ ...right.fields, AccountSid: `AC${"e".repeat(32)}` })),
      ],
      [
        "a field given twice",
        s.post(right, {
          raw: `${new URLSearchParams(right.fields).toString()}&CallStatus=x`,
        }),
      ],
      ["a step that is no number", s.post({ ...right, url: step("0x0") })],
    ];
    for (const [name, attempt] of attempts) {
      const answered = await attempt;
      expect(answered.statusCode, name).toBe(403);
      expect(answered.json(), name).toEqual(refusedBody);
    }
    expect(await s.store.going()).toEqual(before);

    // The one that is right is taken, once.
    expect((await s.post(right)).statusCode).toBe(200);
    expect((await s.post(right)).statusCode).toBe(403);
    expect(s.reached()).toBe(reached);
    expect(s.answers).toEqual([]);
  });

  it("refuses every request once the call has ended, or is too old to be going", async () => {
    const s = await setUp();
    await s.api("PUT", "/pin", { pin });
    const { call, url } = await s.ring();
    const first = await s.post(s.fake.request(call, url));
    const next = nextOf(first.body) ?? "";
    const late = s.fake.request(call, next, { Digits: pin });
    s.wait(10 * 60_000);
    expect((await s.post(late)).statusCode).toBe(403);
    s.wait(-10 * 60_000);
    await s.post(
      s.fake.request(call, call.asked["StatusCallback"] ?? "", {
        CallStatus: "completed",
      }),
    );
    await s.phone.settled();
    expect((await s.post(late)).statusCode).toBe(403);
    expect(s.answers).toEqual([]);
  });

  it("stops listening to a sender whose requests are refused, or are too many", async () => {
    const s = await setUp();
    const nobody = s.fake.request(
      { sid: `CA${"e".repeat(32)}`, asked: {}, status: "", price: null },
      `${publicUrl}/api/phone/calls/${"A".repeat(43)}/0`,
    );
    const codes = new Set<number>();
    for (let sent = 0; sent < 30; sent += 1) {
      codes.add((await s.post(nobody, { ip: "203.0.113.9" })).statusCode);
    }
    expect([...codes]).toEqual([403, 429]);
    // Another sender is not kept out for it.
    expect((await s.post(nobody, { ip: "203.0.113.77" })).statusCode).toBe(403);
    expect(twilioRequestLimits.freeFailures).toBeLessThanOrEqual(120);
    const huge = await s.post(nobody, {
      ip: "203.0.113.78",
      raw: `a=${"x".repeat(40_000)}`,
    });
    expect(huge.statusCode).toBe(413);
  });
});

describe("the Phone PIN (FR-722, FR-729, FR-730)", () => {
  it("is asked for before anything about the work is said", async () => {
    const s = await setUp();
    await s.api("PUT", "/pin", { pin });
    const { call, url } = await s.ring();
    // What Twilio is told as it is placed says nothing either.
    expect(JSON.stringify(call.asked)).not.toMatch(/web-shop|currency/i);
    const first = await s.post(s.fake.request(call, url));
    expect(new Set(first.body.match(/<Say[^>]*>[^<]*/g))).toEqual(
      new Set([
        '<Say language="en-GB">This is AI Office. Please enter your PIN.',
      ]),
    );
    expect(first.body).not.toMatch(/web-shop|currency|question|Notice/i);
    const second = await s.post(
      s.fake.request(call, nextOf(first.body) ?? "", { Digits: pin }),
    );
    expect(heardOn(second.body)).toContain("web-shop asks: Which currency?");
  });

  it("ends the call at the third wrong one, tells the Owner, and rings no more", async () => {
    const s = await setUp();
    await s.api("PUT", "/pin", { pin });
    const { call, url } = await s.ring();
    let body = (await s.post(s.fake.request(call, url))).body;
    const heard: string[] = [];
    // Neither spoken digits, nor too few or too many of them, are a PIN.
    for (const fields of [
      { Digits: "000001" },
      { Digits: "", SpeechResult: pin },
      { Digits: `${pin}1` },
    ] as Record<string, string>[]) {
      body = (await s.post(s.fake.request(call, nextOf(body) ?? "", fields)))
        .body;
      heard.push(body);
    }
    expect(nextOf(body)).toBeUndefined();
    expect(heard.join(" ")).not.toMatch(/web-shop|currency/i);
    expect(s.raised).toEqual([expect.stringContaining("Three wrong PINs")]);
    s.wait(60 * 60_000);
    await s.phone.look();
    expect(s.fake.calls).toHaveLength(1);
  });

  it("is kept only as a slow hash, never logged or shown, and refuses the obvious", async () => {
    const s = await setUp();
    for (const obvious of [
      "111111",
      "123456",
      "654321",
      "890123",
      "121212",
      "123123",
      "12345",
      "abcdef",
    ]) {
      const refused = await s.api("PUT", "/pin", { pin: obvious });
      expect(refused.statusCode, obvious).toBe(400);
    }
    const set = await s.api("PUT", "/pin", { pin });
    expect(phoneInfoSchema.parse(set.json()).pinSet).toBe(true);
    const { pinHash } = await s.store.settings("connection-1");
    expect(pinHash).toMatch(/^\$argon2id\$/);

    const { call, url } = await s.ring();
    const first = await s.post(s.fake.request(call, url));
    const asked = await s.post(
      s.fake.request(call, nextOf(first.body) ?? "", { Digits: pin }),
    );
    const back = await s.post(
      s.fake.request(call, nextOf(asked.body) ?? "", {
        SpeechResult: "pounds throughout",
      }),
    );
    await s.post(
      s.fake.request(call, nextOf(back.body) ?? "", { Digits: "1" }),
    );
    expect(s.answers).toEqual(["pounds throughout"]);
    const address = new URL(url).pathname.split("/").at(-2) ?? "";
    const written = [
      ...s.lines,
      JSON.stringify(await s.events.history({ limit: 100 })),
      set.body,
      (await s.api("GET", "")).body,
    ].join("\n");
    for (const kept of [
      pin,
      fakeOwnerNumber.slice(1),
      "pounds throughout",
      address,
      fakeTwilioAccount.authToken,
    ]) {
      expect(written, kept).not.toContain(kept);
    }
  });

  it("is changed only when signed in, as is everything else of the phone's", async () => {
    const s = await setUp();
    for (const [method, path] of [
      ["GET", ""],
      ["PATCH", ""],
      ["PUT", "/pin"],
      ["PUT", "/number"],
      ["POST", "/confirm"],
      ["POST", "/test-call"],
    ] as const) {
      const answered = await s.server.inject({
        method,
        url: `/api/connections/connection-1/phone${path}`,
        ...(method === "GET" ? {} : { payload: { pin } }),
      });
      expect(answered.statusCode, `${method} ${path}`).toBe(401);
    }
    expect((await s.store.settings("connection-1")).pinHash).toBeNull();
  });
});

describe("without a public HTTPS address (FR-736)", () => {
  it.each(["http://office.example.com", "https://office.lan"])(
    "a call from %s only tells, by Floor and kind, and settings say why",
    async (address) => {
      const s = await setUp(address);
      await s.api("PUT", "/pin", { pin });
      const info = phoneInfoSchema.parse((await s.api("GET", "")).json());
      expect(info.onlyTells).toContain("PUBLIC_URL");
      s.wait(16 * 60_000);
      await s.phone.look();
      const asked = s.fake.calls.at(-1)?.asked ?? {};
      expect(asked["Url"]).toBeUndefined();
      expect(asked["StatusCallback"]).toBeUndefined();
      const heard = heardOn(asked["Twiml"] ?? "");
      expect(heard).toContain("A question is waiting on web-shop.");
      expect(heard).not.toContain("currency");
      expect(asked["Twiml"]).not.toContain("<Gather");
    },
  );
});
