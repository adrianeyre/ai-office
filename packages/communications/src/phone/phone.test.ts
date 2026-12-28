import { postgresTest } from "@ai-office/db/testing";
import { notices as noticesTable } from "@ai-office/db";
import { createEventBus, memoryEventStore } from "@ai-office/events";
import {
  createRedactor,
  type ConnectionRules,
  type NewNotice,
} from "@ai-office/shared";
import { encryptorFromKey } from "@ai-office/shared/crypto";
import { afterEach, describe, expect, it } from "vitest";

import { createCommunications } from "../communications.ts";
import type { OutsideQuestion } from "../outside.ts";
import {
  databaseCommunicationsStore,
  memoryCommunicationsStore,
  type CommunicationsStore,
} from "../store.ts";
import { defaultTransports } from "../transports/defaults.ts";
import { createTwilioApi } from "../twilio-api.ts";
import {
  fakeOwnerNumber,
  fakeTwilioAccount,
  heardOn,
  nextOf,
  serveFakeTwilio,
  type FakeCall,
} from "../twilio-fakes.ts";
import { createPhone, whyNotPublic, type PhoneNotice } from "./phone.ts";
import {
  databasePhoneStore,
  memoryPhoneStore,
  type PhoneStore,
} from "./store.ts";
import { twilioSignature } from "./twiml.ts";

// Texts and calls against a fake Twilio (their PRD, §5 and §7): the number
// and the PIN; when it rings, with quiet hours, a clock change, the daily
// limits and the second try; what a call says before the PIN and after it;
// an answer read back; and a restart in the middle of a call.

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of open.splice(0)) {
    await close();
  }
});

interface Stores {
  readonly communications: CommunicationsStore;
  readonly phone: PhoneStore;
  /** Keeps a Notice where the phone's own rows can name it. */
  keep(notice: PhoneNotice): Promise<void>;
}

const pin = "482913";
const start = Date.parse("2026-12-28T12:00:00.000Z");
const minute = 60_000;

async function setUp(
  stores: Stores,
  options: { publicUrl?: string; at?: number; rules?: ConnectionRules } = {},
) {
  let at = options.at ?? start;
  const now = () => new Date(at);
  const publicUrl = options.publicUrl ?? "https://office.example.com";
  const fake = await serveFakeTwilio();
  open.push(fake.close);
  const events = createEventBus({ store: memoryEventStore() });
  const encryptor = encryptorFromKey(Buffer.alloc(32, 7));
  const redactor = createRedactor();
  const board: PhoneNotice[] = [];
  const raised: NewNotice[] = [];
  const questions: OutsideQuestion[] = [];
  const answers: { subject: string; text: string; via: string }[] = [];
  const on = { texts: true, calls: true };
  const money = { limit: 100 };
  const uses = new Map<string, { feature: string; at: Date; usd: number }>();
  const failed = new Set<string>();
  const errors: unknown[] = [];
  let answerTakes: Promise<void> = Promise.resolve();
  const add = async (notice: PhoneNotice): Promise<string> => {
    board.push(notice);
    await stores.keep(notice);
    return notice.id;
  };
  let made = 0;
  /** An action Notice on the Board. */
  const notice = (more: Partial<PhoneNotice> = {}): Promise<string> => {
    made += 1;
    return add({
      id: `notice-${String(made)}`,
      kind: "action",
      title: "Something secret happened",
      floorId: null,
      issue: null,
      pullRequest: null,
      ciRunUrl: null,
      links: [],
      createdAt: now(),
      ...more,
    });
  };
  /** A question triage asks, with its Notice. */
  const asks = async (text: string, floor = "web-shop"): Promise<string> => {
    const id = await notice();
    questions.push({
      floor: { id: floor, name: floor },
      subject: `issue:${String(40 + made)}`,
      fingerprint: `print-${id}`,
      kind: "issue",
      title: "It waits for your answer",
      questions: [{ text }],
      noticeId: id,
      path: "/",
    });
    return id;
  };
  const settle = (id: string) => {
    board.splice(0, board.length, ...board.filter((each) => each.id !== id));
    questions.splice(
      0,
      questions.length,
      ...questions.filter(({ noticeId }) => noticeId !== id),
    );
  };
  const api = createTwilioApi({ apiUrl: fake.url });
  const make = () =>
    createPhone({
      store: stores.phone,
      connections: stores.communications,
      api,
      office: {
        waiting: () => Promise.resolve([...questions]),
        async answerIssue(key, text, via) {
          const question = questions.find(
            ({ subject, fingerprint }) =>
              subject === key.subject && fingerprint === key.fingerprint,
          );
          if (question === undefined) {
            return { outcome: "gone" };
          }
          await answerTakes;
          answers.push({ subject: key.subject, text, via });
          settle(question.noticeId ?? "");
          return { outcome: "answered", said: "Thank you." };
        },
      },
      notices: {
        open: () => Promise.resolve([...board]),
        async raise(input) {
          raised.push(input);
          return {
            id: await notice({
              kind: input.kind,
              title: input.title,
              floorId: input.floorId ?? null,
              links: input.links ?? [],
            }),
          };
        },
      },
      isFailedDeployment: ({ id }) => Promise.resolve(failed.has(id)),
      floorName: (id) => Promise.resolve(id),
      paid: {
        isOn: (feature) => Promise.resolve(on[feature]),
        reserve(feature, usd) {
          const used = [...uses.values()].reduce((sum, u) => sum + u.usd, 0);
          if (!on[feature] || usd === undefined || used + usd > money.limit) {
            return Promise.resolve({
              ok: false,
              refusal: { message: "Texts and Calls would pass the limit." },
            });
          }
          const id = `use-${String(uses.size + 1)}`;
          uses.set(id, { feature, at: now(), usd });
          return Promise.resolve({ ok: true, id });
        },
        settle(id, usd) {
          const use = uses.get(id);
          if (use !== undefined) {
            uses.set(id, { ...use, usd });
          }
          return Promise.resolve();
        },
        release(id) {
          uses.delete(id);
          return Promise.resolve();
        },
        countBetween: (feature, from, to) =>
          Promise.resolve(
            [...uses.values()].filter(
              (use) => use.feature === feature && use.at >= from && use.at < to,
            ).length,
          ),
      },
      pins: {
        hash: (value) =>
          Promise.resolve(`hashed:${twilioSignature(value, "", {})}`),
        verify: (hash, value) =>
          Promise.resolve(hash === `hashed:${twilioSignature(value, "", {})}`),
      },
      encryptor,
      events,
      timeZone: () => Promise.resolve("Europe/London"),
      usdPer: () => Promise.resolve(1.25),
      publicUrl,
      redactor,
      now,
      onError: (error) => errors.push(error),
      answerWithinMs: 100,
    });
  let phone = make();
  const communications = createCommunications({
    store: stores.communications,
    events,
    encryptor,
    transports: defaultTransports({
      phone: { text: (...args) => phone.outlet.text(...args) },
    }),
    publicUrl,
    floorName: (id) => Promise.resolve(id),
    notice: (id) => Promise.resolve(board.find((each) => each.id === id)),
    raiseNotice: (input) => {
      raised.push(input);
      return Promise.resolve({ id: "raised" });
    },
    redactor,
    now,
  });
  const { id } = await communications.add({
    type: "twilio",
    name: "My phone",
    credentials: fakeTwilioAccount,
    ...(options.rules === undefined ? {} : { rules: options.rules }),
  });
  await phone.change(id, { textPriceUsd: 0.05, callMinutePriceUsd: 0.02 });
  const codeIn = () => /(\d{6})/.exec(fake.texts.at(-1)?.body ?? "")?.[1] ?? "";
  const confirm = async () => {
    await phone.setNumber(id, fakeOwnerNumber);
    await phone.confirmNumber(id, codeIn());
    uses.clear();
    fake.texts.length = 0;
  };
  /** Somebody picks the phone up: answers what they hear. */
  const pickUp = (call: FakeCall) => {
    call.status = "in-progress";
    let next: string | undefined = call.asked["Url"] ?? "";
    const send = async (fields: Record<string, string> = {}) => {
      if (next === undefined) {
        throw new Error("The call has ended.");
      }
      const answered = await phone.take(fake.request(call, next, fields));
      if (answered.outcome === "refused") {
        throw new Error("Refused.");
      }
      next = nextOf(answered.twiml);
      return heardOn(answered.twiml);
    };
    return {
      send,
      press: (digits: string) => send({ Digits: digits }),
      say: (text: string) => send({ SpeechResult: text }),
      ended: () => next === undefined,
      nextUrl: () => next ?? "",
    };
  };
  /** The call is over; Twilio says how. */
  const hangUp = async (call: FakeCall, status = "completed") => {
    call.status = status;
    await phone.take(
      fake.request(call, call.asked["StatusCallback"] ?? "", {}),
    );
    await phone.settled();
  };
  return {
    fake,
    id,
    events,
    communications,
    notice,
    asks,
    settle,
    failed,
    answers,
    raised,
    board,
    on,
    money,
    uses,
    errors,
    confirm,
    codeIn,
    pickUp,
    hangUp,
    get phone() {
      return phone;
    },
    restart: () => {
      phone = make();
      return phone;
    },
    slowly: (until: Promise<void>) => {
      answerTakes = until;
    },
    pass: (ms: number) => {
      at += ms;
    },
    now,
    look: () => phone.look(),
    deliveries: () => stores.communications.deliveries(id, 50),
  };
}
type Phone = Awaited<ReturnType<typeof setUp>>;

/** A phone set up to ring for everything, and one Notice due. */
const ready = async (s: Phone) => {
  await s.confirm();
  await s.phone.setPin(s.id, pin);
  await s.phone.change(s.id, {
    callKinds: [
      "failed_deployments",
      "production_errors",
      "questions",
      "other_actions",
    ],
  });
};
const theCall = (s: Phone, index = -1): FakeCall => {
  const call = s.fake.calls.at(index);
  if (call === undefined) {
    throw new Error("Nobody was rung.");
  }
  return call;
};

type Case = [name: string, run: (stores: Stores) => Promise<void>];

const cases: Case[] = [
  [
    "counts a number only once its code is entered, and keeps it sealed (FR-721)",
    async (stores) => {
      const s = await setUp(stores);
      const view = await s.phone.setNumber(s.id, fakeOwnerNumber);
      expect(view.number).toEqual({ hint: "123", confirmed: false });
      expect((await s.communications.sendTest(s.id)).error).toContain(
        "not confirmed",
      );
      const code = s.codeIn();
      const wrong = code === "000000" ? "000001" : "000000";
      await expect(s.phone.confirmNumber(s.id, wrong)).rejects.toThrow(
        "not right",
      );
      const confirmed = await s.phone.confirmNumber(s.id, code);
      expect(confirmed.number?.confirmed).toBe(true);
      await expect(s.phone.confirmNumber(s.id, code)).rejects.toThrow(
        "no longer works",
      );
      const kept = JSON.stringify([
        await stores.phone.settings(s.id),
        confirmed,
        await s.deliveries(),
        await s.events.history({ limit: 50 }),
      ]);
      expect(kept).not.toContain(fakeOwnerNumber.slice(1));
      expect(kept).not.toContain(code);
      expect(kept).not.toContain(fakeTwilioAccount.authToken);
    },
  ],
  [
    "sends the code while Texts are off, uncounted, and logs what it cost (FR-738)",
    async (stores) => {
      const s = await setUp(stores);
      s.on.texts = false;
      await s.phone.setNumber(s.id, fakeOwnerNumber);
      const [text] = s.fake.texts;
      if (text !== undefined) {
        text.price = "-0.0400";
      }
      await s.look();
      expect(s.uses.size).toBe(0);
      expect((await s.deliveries())[0]?.costUsd).toBe(0.04);
      expect(await stores.phone.texts()).toEqual([]);
    },
  ],
  [
    "drops a code after ten minutes, or five wrong tries, and sends five an hour",
    async (stores) => {
      const s = await setUp(stores);
      await s.phone.setNumber(s.id, fakeOwnerNumber);
      s.pass(10 * minute);
      await expect(s.phone.confirmNumber(s.id, s.codeIn())).rejects.toThrow(
        "no longer works",
      );
      await s.phone.setNumber(s.id, fakeOwnerNumber);
      const wrong = s.codeIn() === "000000" ? "000001" : "000000";
      for (let tries = 0; tries < 5; tries += 1) {
        await expect(s.phone.confirmNumber(s.id, wrong)).rejects.toThrow(
          "not right",
        );
      }
      await expect(s.phone.confirmNumber(s.id, s.codeIn())).rejects.toThrow(
        "no longer works",
      );
      for (let sent = 0; sent < 3; sent += 1) {
        await s.phone.setNumber(s.id, fakeOwnerNumber);
      }
      await expect(s.phone.setNumber(s.id, fakeOwnerNumber)).rejects.toThrow(
        "Too many codes",
      );
    },
  ],
  [
    "texts a title, its Floor and a link, and logs what it cost (FR-723, FR-738)",
    async (stores) => {
      const s = await setUp(stores);
      await s.confirm();
      expect((await s.communications.sendTest(s.id)).delivered).toBe(true);
      const id = await s.notice({
        title: "Deployment failed",
        floorId: null,
      });
      await s.events.publish({
        type: "notice.raised",
        version: 1,
        noticeId: id,
        kind: "action",
        title: "Deployment failed",
        floorId: "web-shop",
      });
      await s.communications.takeIn();
      await s.communications.deliverDue();
      const text = s.fake.texts.at(-1);
      expect(text?.to).toBe(fakeOwnerNumber);
      expect(text?.body).toMatch(
        /^AI Office: Deployment failed \(web-shop\)\nhttps:\/\/office\.example\.com\/\S+$/,
      );
      const [use] = [...s.uses.values()].slice(-1);
      expect(use?.usd).toBe(0.05);
      if (text !== undefined) {
        text.price = "-0.0410";
      }
      await s.look();
      const [delivery] = (await s.deliveries()).filter(({ test }) => !test);
      expect(delivery).toMatchObject({ status: "delivered", costUsd: 0.041 });
      expect([...s.uses.values()].at(-1)?.usd).toBe(0.041);
    },
  ],
  [
    "sends no text with the switch off, at the monthly limit or past the day's number (FR-727, FR-737)",
    async (stores) => {
      const s = await setUp(stores);
      await s.confirm();
      await s.phone.change(s.id, { textsPerDay: 1 });
      const send = async () => (await s.communications.sendTest(s.id)).error;
      s.on.texts = false;
      expect(await send()).not.toBeNull();
      s.on.texts = true;
      s.money.limit = 0.04;
      expect(await send()).toContain("limit");
      s.money.limit = 100;
      expect(s.fake.texts).toEqual([]);
      expect(await send()).toBeNull();
      expect(await send()).toContain("Today's limit of 1 texts");
      s.pass(24 * 60 * minute);
      expect(await send()).toBeNull();
      expect(s.fake.texts).toHaveLength(2);
    },
  ],
  [
    "rings for nothing until a kind is ticked (FR-724)",
    async (stores) => {
      const s = await setUp(stores);
      await s.confirm();
      await s.phone.setPin(s.id, pin);
      const failed = await s.notice();
      s.failed.add(failed);
      await s.asks("Which currency?");
      s.pass(20 * minute);
      await s.look();
      expect(s.fake.calls).toEqual([]);
      await s.phone.change(s.id, { callKinds: ["failed_deployments"] });
      await s.look();
      expect(s.fake.calls).toHaveLength(1);
      expect((await stores.phone.going())[0]?.noticeIds).toEqual([failed]);
    },
  ],
  [
    "rings after the wait, for what still waits, all in one call (FR-725, FR-727)",
    async (stores) => {
      const s = await setUp(stores);
      await ready(s);
      const first = await s.notice();
      const second = await s.notice();
      const dealtWith = await s.notice();
      s.pass(14 * minute);
      await s.look();
      expect(s.fake.calls).toEqual([]);
      s.settle(dealtWith);
      s.pass(minute);
      await s.look();
      await s.look();
      expect(s.fake.calls).toHaveLength(1);
      expect((await stores.phone.going())[0]?.noticeIds).toEqual([
        first,
        second,
      ]);
      expect(theCall(s).asked).toMatchObject({
        To: fakeOwnerNumber,
        TimeLimit: "300",
        Record: "false",
      });
    },
  ],
  [
    "never rings in quiet hours, and rings when they end if it still waits (FR-726)",
    async (stores) => {
      const s = await setUp(stores, {
        at: Date.parse("2026-12-28T23:00:00.000Z"),
        rules: {
          actionNotices: true,
          infoNotices: false,
          workComplete: false,
          floorIds: [],
          quietHours: {
            start: "22:00",
            end: "07:00",
            timeZone: "Europe/London",
            actionNotices: true,
          },
        },
      });
      await ready(s);
      await s.notice();
      const gone = await s.notice();
      s.pass(20 * minute);
      await s.look();
      s.pass(7 * 60 * minute);
      await s.look();
      expect(s.fake.calls).toEqual([]);
      s.settle(gone);
      s.pass(41 * minute);
      await s.look();
      expect(s.fake.calls).toHaveLength(1);
      expect((await stores.phone.going())[0]?.noticeIds).toHaveLength(1);
    },
  ],
  [
    "follows the clocks when they change in quiet hours (FR-726)",
    async (stores) => {
      // On 28 March 2027 London's clocks go from 01:00 to 02:00.
      const s = await setUp(stores, {
        at: Date.parse("2027-03-28T00:30:00.000Z"),
        rules: {
          actionNotices: true,
          infoNotices: false,
          workComplete: false,
          floorIds: [],
          quietHours: {
            start: "22:00",
            end: "07:00",
            timeZone: "Europe/London",
            actionNotices: false,
          },
        },
      });
      await ready(s);
      await s.notice();
      s.pass(5 * 60 * minute + 29 * minute); // 05:59 UTC is 06:59.
      await s.look();
      expect(s.fake.calls).toEqual([]);
      s.pass(minute); // 06:00 UTC is 07:00 now.
      await s.look();
      expect(s.fake.calls).toHaveLength(1);
    },
  ],
  [
    "tries once more after five minutes, then never again for that Notice (FR-728)",
    async (stores) => {
      const s = await setUp(stores);
      await ready(s);
      await s.notice();
      s.pass(15 * minute);
      await s.look();
      await s.hangUp(theCall(s), "no-answer");
      s.pass(4 * minute);
      await s.look();
      expect(s.fake.calls).toHaveLength(1);
      s.pass(minute);
      await s.look();
      expect(s.fake.calls).toHaveLength(2);
      // Voicemail: it hears the one sentence, and enters nothing.
      const heard = await s.pickUp(theCall(s)).send();
      expect(
        heard
          .replaceAll("This is AI Office. Please enter your PIN.", "")
          .trim(),
      ).toBe("");
      await s.hangUp(theCall(s));
      for (let hour = 0; hour < 5; hour += 1) {
        s.pass(60 * minute);
        await s.look();
      }
      expect(s.fake.calls).toHaveLength(2);
      const log = (await s.deliveries()).filter(({ test }) => !test);
      expect(log.map(({ message }) => message.title)).toEqual([
        "Call: it ended before the PIN was entered",
        "Call: it was not answered",
      ]);
      expect(log.every(({ status }) => status === "failed")).toBe(true);
    },
  ],
  [
    "counts second tries towards the day's calls (FR-727)",
    async (stores) => {
      const s = await setUp(stores);
      await ready(s);
      await s.phone.change(s.id, { callsPerDay: 1 });
      await s.notice();
      s.pass(15 * minute);
      await s.look();
      await s.hangUp(theCall(s), "busy");
      s.pass(6 * minute);
      await s.look();
      expect(s.fake.calls).toHaveLength(1);
      await expect(s.phone.testCall(s.id)).rejects.toThrow(
        "Today's limit of 1 calls",
      );
    },
  ],
  [
    "never rings with the switch off, paused, at the limit, for another Floor or about itself",
    async (stores) => {
      const s = await setUp(stores, {
        rules: {
          actionNotices: true,
          infoNotices: false,
          workComplete: false,
          floorIds: ["docs-site"],
        },
      });
      await ready(s);
      await s.notice({ floorId: "web-shop" });
      await s.notice({ kind: "info" });
      await s.notice({
        links: [
          {
            label: "Open the Connection",
            url: `https://office.example.com/general-settings/connections?connection=${s.id}`,
          },
        ],
      });
      s.pass(20 * minute);
      await s.look();
      expect(s.fake.calls).toEqual([]);
      await s.notice();
      s.pass(20 * minute);
      s.on.calls = false;
      await s.look();
      s.on.calls = true;
      s.money.limit = 0;
      await s.look();
      s.money.limit = 100;
      await s.communications.update(s.id, { paused: true });
      await s.look();
      expect(s.fake.calls).toEqual([]);
      await s.communications.update(s.id, { paused: false });
      await s.look();
      expect(s.fake.calls).toHaveLength(1);
    },
  ],
  [
    "only tells without a public address, by the Floor and the kind alone (FR-736)",
    async (stores) => {
      const s = await setUp(stores, { publicUrl: "http://localhost:3045" });
      await ready(s);
      expect((await s.phone.view(s.id)).onlyTells).toContain("not https");
      s.failed.add(await s.notice({ floorId: "web-shop" }));
      await s.asks("Which currency?");
      s.pass(15 * minute);
      await s.look();
      const { asked } = theCall(s);
      expect(asked["Url"]).toBeUndefined();
      const heard = heardOn(asked["Twiml"] ?? "");
      expect(heard).toContain(
        "This is AI Office. A production Deployment failed on web-shop.",
      );
      expect(heard).toContain("A question is waiting in the Office.");
      expect(asked["Twiml"]).not.toMatch(/secret|currency|Gather/);

      // Nobody can tell AI Office how it went, so it asks Twilio.
      theCall(s).status = "completed";
      theCall(s).price = "-0.0200";
      s.pass(minute);
      await s.look();
      await s.look();
      const [log] = await s.deliveries();
      expect(log).toMatchObject({
        status: "delivered",
        costUsd: 0.02,
        message: { title: "Call: the Owner was told what waits" },
      });
      s.pass(60 * minute);
      await s.look();
      expect(s.fake.calls).toHaveLength(1);
    },
  ],
  [
    "asks after the PIN, reads the answer back and gives it on 1 (FR-731, FR-733)",
    async (stores) => {
      const s = await setUp(stores);
      await ready(s);
      await s.asks("Which currency?");
      s.pass(15 * minute);
      await s.look();
      const call = s.pickUp(theCall(s));
      expect(await call.send()).not.toContain("web-shop");
      const asked = await call.press(pin);
      expect(asked).toContain("web-shop asks: Which currency?");
      expect(await call.say("hounds throughout")).toContain(
        "I heard: hounds throughout Press 1",
      );
      expect(await call.press("2")).toContain("Which currency?");
      expect(await call.say("pounds throughout")).toContain(
        "pounds throughout",
      );
      expect(s.answers).toEqual([]);
      expect(await call.press("1")).toContain("Your answer was given.");
      expect(call.ended()).toBe(true);
      expect(s.answers).toEqual([
        { subject: "issue:41", text: "pounds throughout", via: "phone" },
      ]);
      await s.phone.settled();
      const records = JSON.stringify([
        await s.deliveries(),
        await s.events.history({ limit: 50 }),
        s.raised,
      ]);
      expect(records).toContain("the Owner answered by phone");
      expect(records).not.toMatch(/pounds|hounds|currency|482913/);
      expect((await stores.phone.unpriced())[0]?.heard).toBeNull();
    },
  ],
  [
    "leaves a question on 3, on silence and on no key, and never rings for it again",
    async (stores) => {
      const s = await setUp(stores);
      await ready(s);
      await s.asks("Which currency?");
      await s.asks("Which country?");
      await s.asks("Which colour?");
      s.pass(15 * minute);
      await s.look();
      const call = s.pickUp(theCall(s));
      await call.send();
      await call.press(pin);
      await call.say("pounds");
      // Any other key reads it back again; speaking there does nothing.
      expect(await call.press("9")).toContain("I heard: pounds");
      expect(await call.press("3")).toContain("Which country?");
      expect(await call.say("")).toContain("I did not hear anything.");
      expect(await call.say("")).toContain("Which colour?");
      await call.say("blue");
      expect(await call.say("one")).toContain("No key was pressed");
      expect(s.answers).toEqual([]);
      await s.hangUp(theCall(s));
      s.pass(60 * minute);
      await s.look();
      expect(s.fake.calls).toHaveLength(1);
      expect((await s.deliveries())[0]?.message.title).toBe(
        "Call: the question was left waiting",
      );
    },
  ],
  [
    "changes nothing that was answered meanwhile, and says so (FR-733)",
    async (stores) => {
      const s = await setUp(stores);
      await ready(s);
      const first = await s.asks("Which currency?");
      s.pass(15 * minute);
      await s.look();
      const call = s.pickUp(theCall(s));
      await call.send();
      s.settle(first);
      expect(await call.press(pin)).toContain("Nothing is waiting now.");

      const second = await s.asks("Which country?");
      s.pass(15 * minute);
      await s.look();
      const later = s.pickUp(theCall(s));
      await later.send();
      await later.press(pin);
      await later.say("France");
      s.settle(second);
      expect(await later.press("1")).toContain(
        "That question is no longer waiting. Nothing was changed.",
      );
      expect(s.answers).toEqual([]);
    },
  ],
  [
    "tells of a question over 500 characters, and does not ask it (FR-732)",
    async (stores) => {
      const s = await setUp(stores);
      await ready(s);
      await s.asks(`Which ${"very ".repeat(100)}long thing?`);
      s.pass(15 * minute);
      await s.look();
      const call = s.pickUp(theCall(s));
      await call.send();
      const heard = await call.press(pin);
      expect(heard).toContain("too long to ask here");
      expect(heard).not.toContain("very very");
      expect(call.ended()).toBe(true);
    },
  ],
  [
    "ends after three wrong PINs with an action Notice, and is not tried again (FR-730)",
    async (stores) => {
      const s = await setUp(stores);
      await ready(s);
      await s.asks("Which currency?");
      s.pass(15 * minute);
      await s.look();
      const call = s.pickUp(theCall(s));
      const heard = [
        await call.send(),
        await call.press("111112"),
        await call.press("222223"),
        await call.press("333334"),
      ].join(" ");
      expect(call.ended()).toBe(true);
      expect(heard).not.toMatch(/web-shop|currency|question/i);
      expect(s.raised.at(-1)).toMatchObject({ kind: "action" });
      expect(s.raised.at(-1)?.title).toContain("Three wrong PINs");
      s.pass(60 * minute);
      await s.look();
      // The Notice of it is about this Connection, so it does not ring.
      expect(s.fake.calls).toHaveLength(1);
    },
  ],
  [
    "carries on with a call after a restart, and gives what was accepted once",
    async (stores) => {
      const s = await setUp(stores);
      await ready(s);
      await s.asks("Which currency?");
      s.pass(15 * minute);
      await s.look();
      const call = s.pickUp(theCall(s));
      await call.send();
      s.restart();
      await call.press(pin);
      s.restart();
      await call.say("pounds");

      // It stops while the answer is being given, slower than Twilio waits.
      let stop: () => void = () => undefined;
      s.slowly(
        new Promise((_resolve, reject) => {
          stop = () => {
            reject(new Error("AI Office stopped"));
          };
        }),
      );
      expect(await call.press("1")).toContain("Your answer is being given.");
      const [going] = await stores.phone.going();
      expect(going?.question?.accepted).toBe(true);
      s.slowly(Promise.resolve());
      const again = s.restart();
      again.start();
      await again.settled();
      await again.stop();
      expect(s.answers.map(({ text }) => text)).toEqual(["pounds"]);
      expect(await stores.phone.going()).toEqual([]);
      stop();
    },
  ],
  [
    "takes each request once, for its own call, while it is going (FR-735)",
    async (stores) => {
      const s = await setUp(stores);
      await ready(s);
      await s.asks("Which currency?");
      s.pass(15 * minute);
      await s.look();
      const call = theCall(s);
      const first = s.fake.request(call, call.asked["Url"] ?? "");
      const take = async (request: Parameters<Phone["phone"]["take"]>[0]) =>
        (await s.phone.take(request)).outcome;
      const before = await stores.phone.going();
      expect(await take({ ...first, signature: "" })).toBe("refused");
      expect(
        await take({ ...first, fields: { ...first.fields, Digits: pin } }),
      ).toBe("refused");
      expect(await take({ ...first, step: "1" })).toBe("refused");
      expect(await take({ ...first, address: "a".repeat(43) })).toBe("refused");
      expect(
        await take(
          s.fake.request(
            { ...call, sid: `CA${"f".repeat(32)}` },
            call.asked["Url"] ?? "",
          ),
        ),
      ).toBe("refused");
      expect(await stores.phone.going()).toEqual(before);
      expect(await take(first)).toBe("said");
      expect(await take(first)).toBe("refused");
      await s.hangUp(call, "completed");
      expect(
        await take(
          s.fake.request(call, (call.asked["Url"] ?? "").replace(/0$/, "1"), {
            Digits: pin,
          }),
        ),
      ).toBe("refused");
    },
  ],
  [
    "raises a Notice for a new Production Error when that kind is ticked, and rings for it",
    async (stores) => {
      const s = await setUp(stores);
      await ready(s);
      await s.phone.change(s.id, { callKinds: ["production_errors"] });
      s.phone.start();
      await s.events.publish({
        type: "production_error.filed",
        version: 1,
        floorId: "web-shop",
        issue: 77,
        url: "https://github.com/ada/web-shop/issues/77",
        occurrences: 3,
        returned: false,
      });
      await expect.poll(() => s.raised.length).toBe(1);
      await s.phone.settled();
      s.pass(15 * minute);
      await s.look();
      const call = s.pickUp(theCall(s));
      await call.send();
      expect(await call.press(pin)).toContain("a new Production Error");
      await s.phone.stop();
    },
  ],
  [
    "places a test call, and says the PIN is right (FR-720)",
    async (stores) => {
      const s = await setUp(stores);
      await ready(s);
      await s.phone.testCall(s.id);
      const call = s.pickUp(theCall(s));
      await call.send();
      expect(await call.press(pin)).toContain("This was a test call");
      expect((await s.deliveries())[0]).toMatchObject({
        test: true,
        status: "delivered",
      });
    },
  ],
  [
    "says when a call could not be placed, and does not count its cost",
    async (stores) => {
      const s = await setUp(stores);
      await ready(s);
      s.pass(minute);
      s.fake.failNext(400, {
        code: 21211,
        message: `Invalid ${fakeOwnerNumber}`,
      });
      await expect(s.phone.testCall(s.id)).rejects.toThrow("21211");
      expect(s.uses.size).toBe(0);
      expect(await stores.phone.going()).toEqual([]);
      expect((await s.deliveries())[0]).toMatchObject({
        status: "failed",
        message: { title: "Call: it could not be placed" },
      });
    },
  ],
];

describe("texts and calls, in memory", () => {
  it.each(cases)("%s", async (_name, run) => {
    await run({
      communications: memoryCommunicationsStore(),
      phone: memoryPhoneStore(),
      keep: () => Promise.resolve(),
    });
  });
});

describe("texts and calls, in Postgres 18", () => {
  for (const [name, run] of cases) {
    postgresTest(name, async ({ database: { db } }) => {
      await run({
        communications: databaseCommunicationsStore(db),
        phone: databasePhoneStore(db),
        keep: async ({ id, kind, title, createdAt }) => {
          await db.insert(noticesTable).values({ id, kind, title, createdAt });
        },
      });
    });
  }
});

describe("where calls may ask", () => {
  it("needs a public HTTPS address (FR-736)", () => {
    expect(whyNotPublic("https://office.example.com")).toBeUndefined();
    for (const address of [
      "http://office.example.com",
      "https://localhost:3045",
      "https://192.168.1.4",
      "https://office.lan",
      "https://office",
    ]) {
      expect(whyNotPublic(address)).toContain("Calls only tell");
    }
  });
});

describe("Twilio's signature", () => {
  it("is what Twilio's documentation gives for its example", () => {
    expect(
      twilioSignature("12345", "https://mycompany.com/myapp.php?foo=1&bar=2", {
        CallSid: "CA1234567890ABCDE",
        Caller: "+14158675309",
        Digits: "1234",
        From: "+14158675309",
        To: "+18005551212",
      }),
    ).toBe("RSOYDt4T1cUTdK1PDd93/VVr8B8=");
  });
});
