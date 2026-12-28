import { connections as connectionsTable, floors } from "@ai-office/db";
import { postgresTest } from "@ai-office/db/testing";
import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createRedactor, type NewNotice } from "@ai-office/shared";
import { encryptorFromKey } from "@ai-office/shared/crypto";
import { afterEach, describe, expect, it } from "vitest";

import { createCommunications } from "../communications.ts";
import type {
  OutsideAsked,
  OutsideOffice,
  OutsideQuestion,
} from "../outside.ts";
import {
  databaseCommunicationsStore,
  memoryCommunicationsStore,
  type CommunicationsStore,
} from "../store.ts";
import { createTelegramApi } from "../telegram-api.ts";
import {
  fakeBotToken,
  serveFakeTelegram,
  type FakeTelegram,
} from "../telegram-fakes.ts";
import { defaultTransports } from "../transports/defaults.ts";
import {
  databaseTelegramStore,
  memoryTelegramStore,
  type TelegramStore,
} from "./store.ts";
import { createTelegram } from "./telegram.ts";

// The Linked Chat (Telegram PRD, FR-705 to FR-719) against a fake Telegram:
// linking and unlinking, who is read, each message acted on once, and what
// is sent. Each case runs in memory and in Postgres 18. What the Office
// itself does with an answer is `outside/telegram-scenario.test.ts`'s.

const owner = { id: 77001, first_name: "Ada", username: "ada" };
const stranger = { id: 99009, first_name: "Ada", username: "ada" };
const start = Date.UTC(2026, 11, 28, 9, 0, 0);

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of open.splice(0)) {
    await close();
  }
});

const webShop = { id: "web-shop", name: "web-shop" };
const docsSite = { id: "docs-site", name: "docs-site" };

interface Stores {
  readonly communications: CommunicationsStore;
  readonly telegram: TelegramStore;
}

async function setUp(stores: Stores, options: { floors?: number } = {}) {
  let at = start;
  const now = () => new Date(at);
  const fake: FakeTelegram = await serveFakeTelegram({ now });
  open.push(fake.close);
  const events = createEventBus({ store: memoryEventStore() });
  const encryptor = encryptorFromKey(Buffer.alloc(32, 7));
  const redactor = createRedactor();
  const notices: NewNotice[] = [];
  const feature = { on: true, refused: undefined as string | undefined };
  const asked: { floorId: string; text: string }[] = [];
  const answers: { subject: string; text: string }[] = [];
  const waiting: OutsideQuestion[] = [];
  let reply: (text: string) => OutsideAsked = (text) => ({
    outcome: "asked",
    messageId: null as unknown as number,
    done: Promise.resolve([{ text: `Heard: ${text}`, round: false }]),
  });
  const office: OutsideOffice = {
    floors: () =>
      Promise.resolve([webShop, docsSite].slice(0, options.floors ?? 1)),
    status: (floorId) => Promise.resolve(`Status report on ${floorId}.`),
    waiting: () => Promise.resolve(waiting),
    read: (floorId, text) =>
      Promise.resolve(
        text === "status"
          ? { kind: "status" }
          : /^approve/i.test(text)
            ? { kind: "needs_office", path: `/floors/${floorId}/plan` }
            : { kind: "request" },
      ),
    ask: (floorId, text) => {
      asked.push({ floorId, text });
      return Promise.resolve(reply(text));
    },
    answerIssue: ({ subject, fingerprint }, text) => {
      const question = waiting.find(
        (each) => each.subject === subject && each.fingerprint === fingerprint,
      );
      if (question === undefined) {
        return Promise.resolve({ outcome: "gone" });
      }
      waiting.splice(waiting.indexOf(question), 1);
      answers.push({ subject, text });
      return Promise.resolve({ outcome: "answered", said: "Thank you." });
    },
    answerRound: ({ floorId }, text) => {
      asked.push({ floorId, text });
      return Promise.resolve(reply(text));
    },
    chatPath: (floorId) => `/floors/${floorId}/manager`,
  };
  const make = () =>
    createTelegram({
      store: stores.telegram,
      connections: stores.communications,
      api: createTelegramApi({ apiUrl: fake.url }),
      office,
      encryptor,
      events,
      raiseNotice: (notice) => {
        notices.push(notice);
        return Promise.resolve();
      },
      feature: {
        isOn: () => Promise.resolve(feature.on),
        refusal: () => Promise.resolve(feature.refused),
      },
      publicUrl: "https://office.example.com",
      redactor,
      now,
      idleMs: 20,
      waitSeconds: 0,
    });
  const telegram = make();
  const communications = createCommunications({
    store: stores.communications,
    events,
    encryptor,
    transports: defaultTransports({
      telegram: telegram.outlet,
      telegramApi: createTelegramApi({ apiUrl: fake.url }),
    }),
    publicUrl: "https://office.example.com",
    floorName: (id) => Promise.resolve(id),
    notice: () => Promise.resolve(undefined),
    raiseNotice: () => Promise.resolve({ id: "notice-1" }),
    redactor,
    now,
  });
  const connection = await communications.add({
    type: "telegram",
    name: "My bot",
    credentials: { botToken: fakeBotToken },
  });
  const id = connection.id;
  /** Collects, and waits for what the Manager was asked. */
  const collect = async (from = telegram) => {
    await from.collect(0);
    await from.settled();
  };
  const linkOwner = async () => {
    const { code } = await telegram.createCode(id);
    fake.writes(owner, code);
    await collect();
    at += 5000;
    await telegram.confirm(id, String(owner.id));
    fake.sent.length = 0;
  };
  return {
    fake,
    telegram,
    make,
    communications,
    events,
    notices,
    feature,
    asked,
    answers,
    waiting,
    id,
    collect,
    linkOwner,
    now,
    pass: (ms: number) => {
      at += ms;
    },
    replyWith: (made: typeof reply) => {
      reply = made;
    },
    types: async () =>
      (await events.history({ limit: 50 }))
        .map(({ event }) =>
          event.type === "telegram.message_acted"
            ? `acted:${event.did}`
            : event.type,
        )
        .filter((type) => /^(telegram|acted)/.test(type))
        .reverse(),
  };
}

type Case = [name: string, run: (stores: Stores) => Promise<void>];

const cases: Case[] = [
  [
    "links the account that sent the code only once the Owner confirms it, and says hello",
    async (stores) => {
      const t = await setUp(stores);
      const { code, bot, expiresAt } = await t.telegram.createCode(t.id);
      expect(bot).toBe("office_bot");
      expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
      expect(expiresAt.getTime() - t.now().getTime()).toBe(10 * 60 * 1000);
      // Only its hash is kept.
      expect((await stores.telegram.bot(t.id)).code?.hash).not.toContain(code);
      t.fake.writes(owner, code.toLowerCase());
      await t.collect();
      expect(t.fake.sent).toEqual([]);
      expect(await t.telegram.link(t.id)).toMatchObject({
        linked: null,
        offered: { userId: "77001", name: "Ada (@ada)" },
        codeExpiresAt: null,
      });
      // Offered is not linked: nothing it says is read yet.
      t.fake.writes(owner, "status");
      await t.collect();
      expect(t.fake.sent).toEqual([]);

      await expect(t.telegram.confirm(t.id, "99009")).rejects.toMatchObject({
        code: "telegram_not_offered",
      });
      const linked = await t.telegram.confirm(t.id, "77001");
      expect(linked.linked?.name).toBe("Ada (@ada)");
      expect(t.fake.sent[0]).toMatchObject({ chatId: 77001 });
      expect(t.fake.sent[0]?.text).toContain("Hello Ada");
      expect(t.notices).toHaveLength(1);
      expect(t.notices[0]?.title).toContain("Telegram was linked");
      expect(await t.types()).toEqual(["telegram.linked"]);
    },
  ],
  [
    "takes a code once, within ten minutes, and drops it after five wrong guesses",
    async (stores) => {
      const t = await setUp(stores);
      const late = await t.telegram.createCode(t.id);
      t.pass(10 * 60 * 1000 + 1);
      t.fake.writes(owner, late.code);
      await t.collect();
      expect((await t.telegram.link(t.id)).offered).toBeNull();

      const guessed = await t.telegram.createCode(t.id);
      for (let guess = 0; guess < 5; guess += 1) {
        t.fake.writes(stranger, `AAAAAAA${String(guess + 2)}`);
      }
      t.fake.writes(owner, guessed.code);
      await t.collect();
      expect(await t.telegram.link(t.id)).toMatchObject({
        offered: null,
        codeExpiresAt: null,
        ignored: expect.any(Number) as number,
      });

      const used = await t.telegram.createCode(t.id);
      t.fake.writes(owner, used.code);
      await t.collect();
      await t.telegram.refuse(t.id);
      const next = await t.telegram.createCode(t.id);
      t.fake.writes(stranger, used.code);
      await t.collect();
      expect((await t.telegram.link(t.id)).offered).toBeNull();
      expect(next.code).not.toBe(used.code);
      expect(t.fake.sent).toEqual([]);
    },
  ],
  [
    "reads nobody but the linked account in its private chat: not a name, a group or a bot",
    async (stores) => {
      const t = await setUp(stores);
      await t.linkOwner();
      const before = (await t.telegram.link(t.id)).ignored;
      t.fake.writes(stranger, "status");
      t.fake.writes(owner, "status", { chat: { id: -5, type: "group" } });
      t.fake.writes(owner, "status", { chat: { id: 77001, type: "channel" } });
      t.fake.writes({ ...owner, is_bot: true }, "status");
      t.fake.writes(stranger, "Add a banner");
      await t.collect();
      expect(t.fake.sent).toEqual([]);
      expect(t.asked).toEqual([]);
      expect((await t.telegram.link(t.id)).ignored).toBe(before + 5);
      // Another name, and it is still the Owner.
      t.fake.writes({ id: 77001, first_name: "Grace" }, "status");
      await t.collect();
      expect(t.fake.sent).toHaveLength(1);
    },
  ],
  [
    "does nothing from the moment it is unlinked, and drops what waited to be sent",
    async (stores) => {
      const t = await setUp(stores);
      await t.linkOwner();
      t.feature.on = true;
      await stores.communications.addDelivery({
        id: "delivery-1",
        connectionId: t.id,
        eventId: null,
        test: false,
        message: {
          kind: "info_notice",
          title: "Something",
          floor: null,
          aiOfficeUrl: "https://office.example.com/",
          githubUrl: null,
          occurredAt: t.now().toISOString(),
        },
        status: "pending",
        attempts: 0,
        createdAt: t.now(),
        nextAttemptAt: t.now(),
        firstAttemptAt: null,
        lastAttemptAt: null,
        deliveredAt: null,
        error: null,
        costUsd: null,
        externalId: null,
      });
      t.fake.writes(owner, "Add a banner");
      await t.telegram.unlink(t.id);
      expect(await t.telegram.collect(0)).toBe(false);
      await t.communications.deliverDue();
      expect(t.fake.sent).toEqual([]);
      expect(t.asked).toEqual([]);
      expect(await t.communications.deliveries(t.id)).toMatchObject([
        {
          status: "skipped",
          error: expect.stringContaining("unlinked") as string,
        },
      ]);
      expect(await t.types()).toEqual(["telegram.linked", "telegram.unlinked"]);
      expect((await t.telegram.needs())[0]).toContain("Link your Telegram");
    },
  ],
  [
    "acts on each message once, though Telegram gives it again",
    async (stores) => {
      const t = await setUp(stores);
      await t.linkOwner();
      t.fake.writes(owner, "Add a banner");
      await t.collect();
      t.fake.repeat();
      await stores.telegram.saveBot(t.id, { nextUpdateId: 0 });
      await t.collect();
      expect(t.asked).toEqual([{ floorId: "web-shop", text: "Add a banner" }]);
      expect(t.fake.sent.map(({ text }) => text)).toEqual([
        "web-shop\nHeard: Add a banner\n\nAI Office: https://office.example.com/floors/web-shop/manager",
      ]);
      // Its text is not kept once it is acted on.
      expect(await stores.telegram.unfinished(t.id)).toEqual([]);
    },
  ],
  [
    "tells the Owner of what a restart cut short, and does not do it again",
    async (stores) => {
      const t = await setUp(stores);
      await t.linkOwner();
      const updateId = t.fake.writes(owner, "Add a banner");
      // It was read and taken, and AI Office stopped before it was done.
      t.replyWith(() => {
        throw new Error("never reached");
      });
      await stores.telegram.receive(t.id, {
        messages: [
          { updateId, replyTo: null, sentAt: t.now(), text: "aio1:sealed" },
        ],
        nextUpdateId: updateId + 1,
        ignored: 0,
      });
      expect(await stores.telegram.claim(t.id, updateId)).toBe(true);
      expect(await stores.telegram.claim(t.id, updateId)).toBe(false);

      const again = t.make();
      again.start();
      await expect.poll(() => t.fake.sent.length).toBe(1);
      await again.stop();
      expect(t.fake.sent[0]?.text).toContain("I have not done it again");
      expect(t.asked).toEqual([]);
      expect(await stores.telegram.unfinished(t.id)).toEqual([]);
    },
  ],
  [
    "acts after a restart on what was read and not yet taken",
    async (stores) => {
      const t = await setUp(stores);
      await t.linkOwner();
      const updateId = t.fake.writes(owner, "status");
      // Kept, and nothing more: the read is confirmed to Telegram.
      const stopped = t.make();
      const claim = stores.telegram.claim.bind(stores.telegram);
      const updateMessage = stores.telegram.updateMessage.bind(stores.telegram);
      Object.assign(stores.telegram, {
        claim: () => Promise.reject(new Error("AI Office stopped")),
        updateMessage: () => Promise.reject(new Error("AI Office stopped")),
      });
      await stopped.collect(0).catch(() => undefined);
      expect(
        (await stores.telegram.unfinished(t.id)).map((each) => each.updateId),
      ).toEqual([updateId]);
      Object.assign(stores.telegram, { claim, updateMessage });
      await t.collect(t.make());
      expect(t.fake.sent.map(({ text }) => text)).toEqual([
        expect.stringContaining("Status report on web-shop."),
      ]);
    },
  ],
  [
    "does not act on a message over an hour old, and says so once",
    async (stores) => {
      const t = await setUp(stores);
      await t.linkOwner();
      t.fake.writes(owner, "Add a banner");
      t.fake.writes(owner, "Add another");
      t.pass(60 * 60 * 1000 + 2000);
      await t.collect();
      expect(t.asked).toEqual([]);
      expect(t.fake.sent).toHaveLength(1);
      expect(t.fake.sent[0]?.text).toContain(
        "2 messages you sent over an hour ago",
      );
    },
  ],
  [
    "answers status and Floors without the Manager, and remembers the Floor",
    async (stores) => {
      const t = await setUp(stores, { floors: 2 });
      await t.linkOwner();
      t.fake.writes(owner, "status");
      await t.collect();
      expect(t.fake.sent.at(-1)?.text).toContain("Choose a Floor first");
      t.fake.writes(owner, "/floors");
      t.fake.writes(owner, "/floor Docs-Site");
      t.fake.writes(owner, "/status@office_bot");
      t.fake.writes(owner, "/floor nowhere");
      await t.collect();
      const texts = t.fake.sent.slice(1).map(({ text }) => text);
      expect(texts[0]).toContain("web-shop\ndocs-site");
      expect(texts[1]).toBe(
        "docs-site\nYou are talking to docs-site's Manager now.",
      );
      expect(texts[2]).toContain("docs-site\nStatus report on docs-site.");
      expect(texts[3]).toContain("There is no Floor by that name");
      expect(t.asked).toEqual([]);
      const again = t.make();
      t.fake.writes(owner, "Fix the search");
      await t.collect(again);
      expect(t.asked).toEqual([
        { floorId: "docs-site", text: "Fix the search" },
      ]);
    },
  ],
  [
    "answers the question a message replies to, on the Floor that asked it, whichever is chosen",
    async (stores) => {
      const t = await setUp(stores, { floors: 2 });
      await t.linkOwner();
      t.waiting.push({
        floor: webShop,
        subject: "issue:41",
        fingerprint: "f1",
        kind: "issue",
        title: "#41 waits for your answer",
        questions: [{ text: "Which currency?" }],
        noticeId: "notice-41",
        path: "/x",
      });
      const outgoing = await t.telegram.outlet.outgoing({
        id: "delivery-9",
        connectionId: t.id,
        test: false,
        message: {
          kind: "action_notice",
          title: "#41 waits",
          floor: webShop,
          aiOfficeUrl:
            "https://office.example.com/floors/web-shop/manager?decision=notice%3Anotice-41",
          githubUrl: null,
          occurredAt: t.now().toISOString(),
        },
      });
      expect(outgoing?.parts[0]).toContain(
        "web-shop\n#41 waits for your answer",
      );
      expect(outgoing?.parts[0]).toContain("Which currency?");
      await outgoing?.sent?.([5001]);
      t.fake.writes(owner, "/floor docs-site");
      t.fake.writes(owner, "GBP throughout", { replyTo: 5001 });
      await t.collect();
      expect(t.answers).toEqual([
        { subject: "issue:41", text: "GBP throughout" },
      ]);
      expect(t.fake.sent.at(-1)?.text).toContain("web-shop\nThank you.");
      // Answered already: nothing is changed, and the Owner is told.
      t.fake.writes(owner, "EUR then", { replyTo: 5001 });
      await t.collect();
      expect(t.answers).toHaveLength(1);
      expect(t.fake.sent.at(-1)?.text).toContain("no longer waits for you");
    },
  ],
  [
    "sends a round once, to be answered by a reply",
    async (stores) => {
      const t = await setUp(stores);
      await t.linkOwner();
      t.waiting.push({
        floor: webShop,
        subject: "round:5:2",
        fingerprint: "r2",
        kind: "round",
        title: "Grilling Session, round 2: 1 question",
        questions: [{ number: 3, text: "Which currency?", recommended: "GBP" }],
        path: "/floors/web-shop/manager",
      });
      await t.telegram.sendRounds();
      await t.telegram.sendRounds();
      expect(t.fake.sent).toHaveLength(1);
      expect(t.fake.sent[0]?.text).toContain("Recommended: GBP");
      t.fake.writes(owner, "yes to all", {
        replyTo: t.fake.sent[0]?.messageId ?? 0,
      });
      await t.collect();
      expect(t.asked).toEqual([{ floorId: "web-shop", text: "yes to all" }]);
      expect(await t.types()).toContain("acted:answered_round");
    },
  ],
  [
    "stops at its limit and at thirty an hour, and still gives the status",
    async (stores) => {
      const t = await setUp(stores);
      await t.linkOwner();
      t.feature.refused = "Telegram has used its limit.";
      t.fake.writes(owner, "Add a banner");
      t.fake.writes(owner, "status");
      await t.collect();
      expect(t.asked).toEqual([]);
      expect(t.fake.sent[0]?.text).toContain("Telegram has used its limit.");
      expect(t.fake.sent[1]?.text).toContain("Status report");
      t.feature.refused = undefined;
      for (let count = 0; count < 31; count += 1) {
        t.fake.writes(owner, `Ask ${String(count)}`);
      }
      await t.collect();
      expect(t.asked).toHaveLength(30);
      expect(
        t.fake.sent.filter(({ text }) => text.includes("at most 30")),
      ).toHaveLength(1);
      t.pass(60 * 60 * 1000 + 2000);
      t.fake.writes(owner, "Ask again");
      await t.collect();
      expect(t.asked).toHaveLength(31);
    },
  ],
  [
    "collects nothing, and sends nothing, while it is turned off",
    async (stores) => {
      const t = await setUp(stores);
      await t.linkOwner();
      t.feature.on = false;
      t.fake.writes(owner, "status");
      t.fake.calls.length = 0;
      expect(await t.telegram.collect(0)).toBe(false);
      expect(t.fake.calls).toEqual([]);
      expect(await t.telegram.outlet.refusal()).toContain("turned off");
    },
  ],
  [
    "says what it cannot read, and does not act on what was forwarded",
    async (stores) => {
      const t = await setUp(stores);
      await t.linkOwner();
      t.fake.writes(owner, undefined);
      t.fake.writes(owner, "Add a banner", {
        extra: { forward_origin: { type: "user" } },
      });
      await t.collect();
      expect(t.fake.sent[0]?.text).toContain("I read text only");
      expect(t.fake.sent[1]?.text).toContain("That was forwarded");
      expect(t.asked).toEqual([]);
    },
  ],
  [
    "takes code and credentials out of what a Manager answers",
    async (stores) => {
      const t = await setUp(stores);
      await t.linkOwner();
      const key = "sk-ant-api03-ownerpastedthiskey-Qw3Er4Ty5Ui6Op7As8Df9";
      t.replyWith(() => ({
        outcome: "asked",
        messageId: null as unknown as number,
        done: Promise.resolve([
          {
            text: `It is this, with ${key}:\n\`\`\`ts\nconst rate = 4;\n\`\`\``,
            round: false,
          },
        ]),
      }));
      t.fake.writes(owner, "Show me the code");
      await t.collect();
      const text = t.fake.sent[0]?.text ?? "";
      expect(text).not.toContain(key);
      expect(text).not.toContain("const rate");
      expect(text).toContain("[code left out: see AI Office]");
      expect(text).toContain("AI Office: https://office.example.com/");
    },
  ],
  [
    "tests the token, linked or not, and never repeats it",
    async (stores) => {
      const t = await setUp(stores);
      const first = await t.communications.sendTest(t.id);
      expect(first).toMatchObject({
        delivered: false,
        error: expect.stringContaining(
          "The token works, for the bot @office_bot",
        ) as string,
      });
      await t.linkOwner();
      expect((await t.communications.sendTest(t.id)).delivered).toBe(true);
      t.fake.failNext(401, { description: `bad token ${fakeBotToken}` });
      const refused = await t.communications.sendTest(t.id);
      expect(refused.error).toBe("Telegram refused the bot's token (401).");
      expect(
        JSON.stringify([
          await t.communications.list(),
          await t.communications.deliveries(t.id),
          await t.events.history({ limit: 50 }),
        ]),
      ).not.toContain(fakeBotToken.split(":")[1]);
      await expect(
        t.communications.add({
          type: "telegram",
          name: "Another",
          credentials: { botToken: fakeBotToken },
        }),
      ).rejects.toMatchObject({ code: "connection_type_taken" });
    },
  ],
];

describe("Telegram, kept in memory", () => {
  for (const [name, run] of cases) {
    it(name, () =>
      run({
        communications: memoryCommunicationsStore(),
        telegram: memoryTelegramStore(),
      }),
    );
  }
});

describe("Telegram, kept in Postgres 18", () => {
  for (const [name, run] of cases) {
    postgresTest(name, async ({ database }) => {
      for (const [index, { id }] of [webShop, docsSite].entries()) {
        await database.db.insert(floors).values({
          id,
          name: id,
          repository: `adrianeyre/${id}`,
          githubRepositoryId: index + 1,
          defaultBranch: "main",
          createdAt: new Date(start),
        });
      }
      expect(await database.db.$count(connectionsTable)).toBe(0);
      await run({
        communications: databaseCommunicationsStore(database.db),
        telegram: databaseTelegramStore(database.db),
      });
    });
  }
});
