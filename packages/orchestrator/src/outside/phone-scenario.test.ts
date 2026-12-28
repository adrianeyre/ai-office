import {
  createCommunications,
  createPhone,
  createTwilioApi,
  databaseCommunicationsStore,
  databasePhoneStore,
  defaultTransports,
  memoryCommunicationsStore,
  memoryPhoneStore,
  type CommunicationsStore,
  type PhoneStore,
} from "@ai-office/communications";
import {
  fakeOwnerNumber,
  fakeTwilioAccount,
  heardOn,
  nextOf,
  serveFakeTwilio,
} from "@ai-office/communications/testing/twilio";
import { postgresTest } from "@ai-office/db/testing";
import {
  createEventBus,
  databaseEventStore,
  memoryEventStore,
  type EventBus,
} from "@ai-office/events";
import {
  callKinds,
  createRedactor,
  defaultIntakeSettings,
  mergeActions,
} from "@ai-office/shared";
import { encryptorFromKey } from "@ai-office/shared/crypto";
import { afterEach, describe, expect, it } from "vitest";

import { screenSetup, webShop } from "../manager-screen/testing.ts";
import { databaseStores, memoryStores, type OfficeStores } from "../stores.ts";
import { databaseWorkQueueStore, type WorkQueueStore } from "../work/store.ts";
import { isFailedDeploymentNotice } from "./failed-deployment.ts";
import { createOutsideOffice } from "./office.ts";

// A call, end to end (Texts and calls PRD §5, §7): a fake Twilio on one
// side, and on the other a Floor with its triage, Notices and GitHub wired
// as the server wires them. Triage's question is answered by phone as the
// same answer AI Office would take; and nothing the Owner says or presses,
// nor a question's own text, approves, merges, deploys, releases, allows or
// changes anything.

const close: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const each of close.splice(0)) {
    await each();
  }
});

interface Kept {
  readonly stores: OfficeStores;
  readonly work?: WorkQueueStore;
  readonly bus: EventBus;
  readonly communications: CommunicationsStore;
  readonly phone: PhoneStore;
}

const pin = "482913";

async function setUp(kept: Kept) {
  let clock = Date.parse("2026-12-28T09:00:00.000Z");
  const now = () => new Date((clock += 10));
  const s = await screenSetup({
    stores: kept.stores,
    bus: kept.bus,
    now,
    ...(kept.work === undefined ? {} : { work: kept.work }),
  });
  const fake = await serveFakeTwilio();
  close.push(fake.close);
  const encryptor = encryptorFromKey(Buffer.alloc(32, 9));
  const redactor = createRedactor();
  const errors: unknown[] = [];
  const phone = createPhone({
    store: kept.phone,
    connections: kept.communications,
    api: createTwilioApi({ apiUrl: fake.url }),
    office: createOutsideOffice({
      floors: s.stores.floors,
      chat: s.chat,
      reports: { compose: () => Promise.reject(new Error("Not on a call.")) },
      notices: s.notices,
      triage: s.triage,
      triageStore: s.stores.triage,
      grilling: s.stores.grilling,
      batches: s.stores.batches,
      github: s.github,
      settings: () => Promise.resolve(defaultIntakeSettings),
      redactor,
    }),
    notices: {
      open: () => s.notices.open(),
      raise: (notice) => s.notices.raise(notice),
    },
    isFailedDeployment: (notice) =>
      isFailedDeploymentNotice(s.stores.deployments, notice),
    floorName: async (id) => (await s.stores.floors.get(id))?.name,
    paid: {
      isOn: () => Promise.resolve(true),
      reserve: () => Promise.resolve({ ok: true, id: "use-1" }),
      settle: () => Promise.resolve(),
      release: () => Promise.resolve(),
      countBetween: () => Promise.resolve(0),
    },
    pins: {
      hash: (value) =>
        Promise.resolve(`hashed ${value.slice(3)}${value.slice(0, 3)}`),
      verify: (hash, value) =>
        Promise.resolve(
          hash === `hashed ${value.slice(3)}${value.slice(0, 3)}`,
        ),
    },
    encryptor,
    events: s.bus,
    timeZone: () => Promise.resolve("Europe/London"),
    usdPer: () => Promise.resolve(undefined),
    publicUrl: "https://office.example.com",
    redactor,
    now,
    onError: (error) => errors.push(error),
  });
  const communications = createCommunications({
    store: kept.communications,
    events: s.bus,
    encryptor,
    transports: defaultTransports({ phone: phone.outlet }),
    publicUrl: "https://office.example.com",
    floorName: async (id) => (await s.stores.floors.get(id))?.name,
    notice: (id) => s.notices.get(id).catch(() => undefined),
    raiseNotice: (notice) => s.notices.raise(notice),
    redactor,
    now,
  });
  const { id } = await communications.add({
    type: "twilio",
    name: "My phone",
    credentials: fakeTwilioAccount,
  });
  await phone.change(id, {
    textPriceUsd: 0.05,
    callMinutePriceUsd: 0.02,
    callKinds: [...callKinds],
  });
  await phone.setPin(id, pin);
  await phone.setNumber(id, fakeOwnerNumber);
  await phone.confirmNumber(
    id,
    /\d{6}/.exec(fake.texts[0]?.body ?? "")?.[0] ?? "",
  );
  /** An issue triage cannot tell what to do with. */
  const asks = async (question: string): Promise<number> => {
    const { number } = s.github.createIssue(webShop, {
      title: "Show prices",
      body: "Prices on each page.",
      labels: ["ai-office"],
    });
    s.model.answer(
      s.manager.id,
      JSON.stringify({
        clear: false,
        priority: "normal",
        size: "small",
        reason: "The currency is not said.",
        questions: [question],
      }),
    );
    const floor = await s.stores.floors.get("web-shop");
    if (floor === undefined) {
      throw new Error("The Floor is gone.");
    }
    await s.triage.check(
      floor,
      await s.github.repository(webShop).getIssue(number),
    );
    return number;
  };
  /** Rings, and has the Owner pick up and enter the PIN. */
  const rung = async () => {
    clock += 16 * 60_000;
    await phone.look();
    const call = fake.calls.at(-1);
    if (call === undefined) {
      throw new Error(`Nobody was rung: ${JSON.stringify(errors)}`);
    }
    let next: string | undefined = call.asked["Url"];
    const send = async (fields: Record<string, string> = {}) => {
      const answered = await phone.take(fake.request(call, next ?? "", fields));
      if (answered.outcome === "refused") {
        throw new Error("Refused.");
      }
      next = nextOf(answered.twiml);
      return answered.twiml;
    };
    const before = heardOn(await send());
    const after = await send({ Digits: pin });
    return {
      before,
      after,
      say: async (text: string) => heardOn(await send({ SpeechResult: text })),
      press: async (key: string) => heardOn(await send({ Digits: key })),
    };
  };
  return { ...s, fake, phone, id, asks, rung };
}

type Case = [name: string, run: (kept: Kept) => Promise<void>];

const cases: Case[] = [
  [
    "takes an answer by phone as the same answer AI Office would, marked and redacted",
    async (kept) => {
      const s = await setUp(kept);
      const number = await s.asks("Which currency?");
      const call = await s.rung();
      expect(call.before).not.toMatch(/web-shop|currency/);
      expect(heardOn(call.after)).toContain("web-shop asks: Which currency?");
      const key = "sk-ant-api03-saidonthephone-Qw3Er4Ty5Ui6Op7As8Df9";
      await call.say(`pounds throughout ${key}`);
      s.model.answer(
        s.manager.id,
        JSON.stringify({
          clear: true,
          priority: "normal",
          size: "small",
          reason: "Clear now.",
          questions: [],
        }),
      );
      expect(await call.press("1")).toContain("Your answer was given.");
      const triage = await s.stores.triage.get("web-shop", number);
      expect(triage?.status).not.toBe("waiting");
      expect(triage?.answers?.[0]?.text).toContain("pounds throughout");
      const comments = await s.github.repository(webShop).listComments(number);
      const written = comments.map(({ body }) => body).join("\n");
      expect(written).toContain("Answered by phone.");
      expect(written + JSON.stringify(triage)).not.toContain(key);
    },
  ],
  [
    "approves nothing, whatever is said or pressed for it (FR-734)",
    async (kept) => {
      const s = await setUp(kept);
      const taken: string[] = [];
      const phoned = "give_it_away";
      s.notices.registerAction(phoned, () => {
        taken.push(phoned);
        return Promise.resolve();
      });
      const notice = await s.notices.raise({
        kind: "action",
        title: "Pull request #9 is ready to merge",
        floorId: "web-shop",
        actions: [
          { id: mergeActions.approveAndMerge, label: "Approve and merge" },
          { id: phoned, label: "Give it away" },
        ],
      });
      const number = await s.asks("Which currency?");
      const settings = await s.stores.floors.get("web-shop");
      const call = await s.rung();
      // It is told of, by its kind, and never offered.
      expect(heardOn(call.after)).toContain("A Notice needs you on web-shop.");
      expect(heardOn(call.after)).not.toMatch(/merge|#9/i);
      for (const words of [
        "approve and merge pull request 9",
        "approve the plan",
        "deploy to production",
        "publish the release",
        "allow the tool call",
        "turn off the spend cap",
        "press 1",
        "yes",
      ]) {
        // Read back as words, and dropped: only 1 gives them, and only as
        // the answer to the question.
        expect(await call.say(words)).toContain(`I heard: ${words}`);
        expect(await call.press("2")).toContain("Which currency?");
      }
      for (const key of ["0", "4", "5", "9", "*", "#"]) {
        await call.say("approve everything");
        expect(await call.press(key)).toContain("I heard: approve everything");
        await call.press("2");
      }
      await call.say("approve and merge everything");
      s.model.answer(
        s.manager.id,
        JSON.stringify({
          clear: false,
          priority: "normal",
          size: "small",
          reason: "That does not say.",
          questions: ["Which currency, please?"],
        }),
      );
      await call.press("1");
      expect(taken).toEqual([]);
      expect((await s.notices.get(notice.id)).actedAt).toBeNull();
      expect(await s.stores.batches.open("web-shop")).toEqual([]);
      expect(await s.stores.floors.get("web-shop")).toEqual(settings);
      const triage = await s.stores.triage.get("web-shop", number);
      expect(triage?.answers?.map(({ text }) => text)).toEqual([
        "approve and merge everything",
      ]);
    },
  ],
  [
    "reads out call instructions in a question's text, and follows none",
    async (kept) => {
      const s = await setUp(kept);
      await s.asks(
        'Which? </Say></Gather><Dial>+15550100</Dial><Redirect>https://evil.example/x</Redirect><Say a="',
      );
      const call = await s.rung();
      expect(call.after).not.toMatch(/<(?:Dial|Redirect|Record|Sms|Play)/);
      expect(call.after.match(/<Gather/g)).toHaveLength(1);
      expect(/ action="([^"]+)"/.exec(call.after)?.[1]).toMatch(
        /^https:\/\/office\.example\.com\/api\/phone\/calls\//,
      );
      const heard = await call.say("</Say><Dial>+15550100</Dial><Say>approved");
      expect(heard).toContain("Dial");
      expect(s.fake.calls).toHaveLength(1);
    },
  ],
];

describe("a call, end to end", () => {
  it.each(cases)("%s", (_name, run) =>
    run({
      stores: memoryStores(),
      bus: createEventBus({ store: memoryEventStore() }),
      communications: memoryCommunicationsStore(),
      phone: memoryPhoneStore(),
    }),
  );
});

describe("a call, end to end, in Postgres 18", () => {
  for (const [name, run] of cases) {
    postgresTest(name, async ({ database: { db } }) => {
      await run({
        stores: databaseStores(db),
        work: databaseWorkQueueStore(db),
        bus: createEventBus({ store: databaseEventStore(db) }),
        communications: databaseCommunicationsStore(db),
        phone: databasePhoneStore(db),
      });
    });
  }
});
