import {
  createEventBus,
  memoryEventStore,
  type EventBus,
} from "@ai-office/events";
import {
  runnerCodeMs,
  runnerLostMs,
  runnerProtocol,
  type EnrolledRunner,
  type OfficeMessage,
  type RunnerHello,
} from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { sandboxImages } from "../sandbox/images.ts";
import {
  createRunners,
  LeaseEndedError,
  type Place,
  type RunnerConnection,
  type Runners,
} from "./runners.ts";
import { memoryRunnerStore, type RunnerStore } from "./store.ts";

// Codes, leases and choosing a machine (Remote sandbox runners PRD §7),
// with a clock of the test's own and sockets that are only lists.

interface Setup {
  readonly runners: Runners;
  readonly store: RunnerStore;
  readonly bus: EventBus;
  readonly notices: string[];
  /** What was done about leases that ended early, in order. */
  readonly done: string[];
  pass(ms: number): void;
  /** Starts another AI Office on the same store. */
  again(): Setup;
}

function setUp(ownCapacity = 1, kept?: RunnerStore, at = 0): Setup {
  let clock = at === 0 ? Date.parse("2026-12-27T10:00:00.000Z") : at;
  const store = kept ?? memoryRunnerStore();
  const bus = createEventBus({ store: memoryEventStore() });
  const notices: string[] = [];
  const done: string[] = [];
  const runners = createRunners({
    store,
    events: bus,
    notices: {
      raise: ({ title }) => {
        notices.push(title);
        return Promise.resolve(undefined as never);
      },
    },
    ownCapacity: () => Promise.resolve(ownCapacity),
    revokeKey: ({ number }) => {
      done.push(`revoke ${String(number)}`);
      return Promise.resolve();
    },
    requeue: ({ number }) => {
      done.push(`requeue ${String(number)}`);
      return Promise.resolve();
    },
    gateway: (stream) => stream.destroy(),
    now: () => new Date(clock),
    sweepMs: 5,
  });
  return {
    runners,
    store,
    bus,
    notices,
    done,
    pass(ms) {
      clock += ms;
    },
    again: () => setUp(ownCapacity, store, clock),
  };
}

const typesOf = async (bus: EventBus) =>
  (await bus.eventsAfter(0)).map(({ event }) => event.type);

const enrolled = async (
  { runners }: Setup,
  name: string,
  capacity = 1,
): Promise<EnrolledRunner> => {
  const { code } = await runners.invite({ name, capacity });
  return runners.enrol({ code, platform: "linux" });
};

interface Connected {
  readonly connection: RunnerConnection;
  readonly said: OfficeMessage[];
  readonly closed: () => boolean;
}

async function connected(
  { runners }: Setup,
  { key }: EnrolledRunner,
  hello: Partial<RunnerHello> = {},
): Promise<Connected> {
  const record = await runners.authenticate(key);
  if (record === undefined) {
    throw new Error("The key is not known.");
  }
  const said: OfficeMessage[] = [];
  let closed = false;
  const connection = runners.connect(record, {
    send: () => undefined,
    sendText: (message) => {
      said.push(JSON.parse(message) as OfficeMessage);
    },
    close: () => {
      closed = true;
    },
  });
  connection.text(
    JSON.stringify({
      type: "hello",
      protocol: runnerProtocol,
      platform: "linux",
      session: null,
      received: 0,
      readiness: { problem: null, images: Object.values(sandboxImages) },
      ...hello,
    } satisfies RunnerHello),
  );
  await expect.poll(() => said.length > 0 || closed).toBe(true);
  return { connection, said, closed: () => closed };
}

const place = (
  { runners }: Setup,
  issue = 1,
  stage: "work" | "review" = "work",
): Promise<Place> =>
  runners.place({
    floor: { id: "web-shop" },
    agent: { id: "ada" },
    issue: { number: issue },
    stage,
  } as unknown as Parameters<Runners["place"]>[0]);

const whose = (chosen: Place): string =>
  chosen.kind === "own" ? "own" : chosen.place.lease.runnerId;

describe("enrolling a machine", () => {
  it("swaps a code for a key once, of which only a hash is kept", async () => {
    const setup = setUp();
    const { code, expiresAt } = await setup.runners.invite({
      name: "loft",
      capacity: 2,
    });
    expect(code).toMatch(/^(?:[A-Z2-9]{5}-){4}[A-Z2-9]{5}$/);
    expect(expiresAt).toBe("2026-12-27T10:15:00.000Z");
    const { key, name } = await setup.runners.enrol({
      // As typed by hand.
      code: ` ${code.toLowerCase()} `,
      platform: "linux",
    });
    expect(name).toBe("loft");
    expect(key).toMatch(/^aior_[\w-]{43}$/);
    expect(JSON.stringify(await setup.store.list())).not.toContain(key);
    await expect(
      setup.runners.enrol({ code, platform: "linux" }),
    ).rejects.toThrow("That code does not work");
  });

  it("refuses a code after 15 minutes, a name taken and too many codes", async () => {
    const setup = setUp();
    const { code } = await setup.runners.invite({ name: "loft", capacity: 1 });
    setup.pass(runnerCodeMs);
    await expect(
      setup.runners.enrol({ code, platform: "linux" }),
    ).rejects.toMatchObject({ code: "runner_bad_code" });
    await enrolled(setup, "loft");
    await expect(
      setup.runners.invite({ name: "loft", capacity: 1 }),
    ).rejects.toMatchObject({ code: "runner_name_taken" });
    for (let at = 0; at < 20; at += 1) {
      await setup.runners.invite({ name: `m${String(at)}`, capacity: 1 });
    }
    await expect(
      setup.runners.invite({ name: "more", capacity: 1 }),
    ).rejects.toMatchObject({ code: "runner_too_many_codes" });
  });

  it("refuses a Mac and Windows, each with the reason, and uses no code up", async () => {
    const setup = setUp();
    const { code } = await setup.runners.invite({ name: "loft", capacity: 1 });
    await expect(
      setup.runners.enrol({ code, platform: "darwin" }),
    ).rejects.toThrow("virtual machine of its own");
    await expect(
      setup.runners.enrol({ code, platform: "win32" }),
    ).rejects.toThrow("Only Linux machines");
    await setup.runners.enrol({ code, platform: "linux" });
    // Nor may an enrolled one turn out to be a Mac as it connects.
    const attic = await enrolled(setup, "attic");
    const mac = await connected(setup, attic, { platform: "darwin" });
    expect(mac.closed()).toBe(true);
    expect(setup.runners.extraCapacity()).toBe(0);
  });
});

describe("choosing a machine", () => {
  it("fills AI Office's own first, then the Runner with the most room, then its own again", async () => {
    const setup = setUp(1);
    const loft = await enrolled(setup, "loft", 1);
    const attic = await enrolled(setup, "attic", 2);
    await connected(setup, loft);
    await connected(setup, attic);
    expect(setup.runners.extraCapacity()).toBe(3);
    const first = await place(setup, 1);
    const places = [
      first,
      await place(setup, 2),
      await place(setup, 3),
      await place(setup, 4),
      await place(setup, 5),
    ];
    const ids = places.map(whose);
    expect(ids[0]).toBe("own");
    expect(ids[1]).toBe(attic.id);
    expect(ids.slice(2, 4).sort()).toEqual([attic.id, loft.id].sort());
    expect(ids[4]).toBe("own");
    // Room given back is used again, its own first.
    if (first.kind === "own") {
      first.end();
      first.end();
    }
    const last = places[4];
    if (last?.kind === "own") {
      last.end();
    }
    expect(whose(await place(setup, 6))).toBe("own");
  });

  it("gives leases numbers that only go up", async () => {
    const setup = setUp(0);
    await connected(setup, await enrolled(setup, "loft", 3));
    const numbers: number[] = [];
    for (let issue = 1; issue <= 3; issue += 1) {
      const chosen = await place(setup, issue);
      if (chosen.kind === "runner") {
        numbers.push(chosen.place.lease.number);
        await chosen.place.end();
      }
    }
    expect(numbers).toEqual([1, 2, 3]);
  });

  it("sends a Runner no other Stage's work, and none it cannot hold", async () => {
    const setup = setUp(0);
    const loft = await enrolled(setup, "loft");
    const readiness = { problem: "Its Docker does not answer.", images: [] };
    const { connection, said } = await connected(setup, loft, { readiness });
    expect(whose(await place(setup))).toBe("own");
    expect(setup.runners.extraCapacity()).toBe(0);
    expect((await setup.runners.list())[0]).toMatchObject({
      connected: true,
      problem: "Its Docker does not answer.",
    });
    // Ready, but without an image that work may need.
    const alive = (images: string[]) => {
      const before = said.length;
      connection.text(
        JSON.stringify({
          type: "alive",
          leases: [],
          readiness: { problem: null, images },
        }),
      );
      return expect.poll(() => said.length).toBe(before + 1);
    };
    await alive([sandboxImages["Claude Code"], "ai-office/sandbox-codex:1"]);
    expect(whose(await place(setup))).toBe("own");
    expect(setup.runners.extraCapacity()).toBe(0);
    expect((await setup.runners.list())[0]?.problem).toContain(
      `does not have the sandbox image ${sandboxImages.Codex}`,
    );
    await alive(Object.values(sandboxImages));
    expect(whose(await place(setup, 1, "review"))).toBe("own");
    expect(whose(await place(setup))).toBe(loft.id);
  });

  it("gives no work to one that speaks another version", async () => {
    const setup = setUp(0);
    await connected(setup, await enrolled(setup, "loft"), {
      protocol: runnerProtocol + 1,
    });
    expect((await setup.runners.list())[0]?.problem).toContain(
      "another version of AI Office",
    );
    expect(whose(await place(setup))).toBe("own");
  });
});

describe("a lease", () => {
  it("ends after 2 minutes of silence, and only then: its key is replaced, then its work queued again", async () => {
    const setup = setUp(0);
    await setup.runners.start();
    await connected(setup, await enrolled(setup, "loft"));
    const chosen = await place(setup, 7);
    if (chosen.kind !== "runner") {
      throw new Error("It goes to the Runner.");
    }
    setup.pass(runnerLostMs - 1);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(setup.done).toEqual([]);
    chosen.place.check();

    setup.pass(1);
    await expect.poll(() => setup.notices).toHaveLength(1);
    expect(setup.done).toEqual(["revoke 1", "requeue 1"]);
    expect(setup.notices).toEqual([
      "The Runner loft is lost: it was silent for 2 minutes, and 1 piece of work went back in the queue. Check the machine, or remove it.",
    ]);
    // Nothing is taken under its number any more, nor asked.
    expect(() => {
      chosen.place.check();
    }).toThrow(LeaseEndedError);
    expect(() => chosen.place.open({ op: "exec" })).toThrow(LeaseEndedError);
    expect(await setup.store.endLease(1, "finished", new Date())).toBe(false);
    expect((await setup.runners.list())[0]).toMatchObject({
      connected: false,
      running: [],
    });
    await setup.runners.stop();
  });

  it("is named as ended to a Runner that still holds it, and to one that asks about another's", async () => {
    const setup = setUp(0);
    const loft = await connected(setup, await enrolled(setup, "loft"));
    const mine = await place(setup, 1);
    const attic = await connected(setup, await enrolled(setup, "attic"));
    loft.connection.text(
      JSON.stringify({
        type: "alive",
        leases: [1, 99],
        readiness: { problem: null, images: [] },
      }),
    );
    await expect
      .poll(() => loft.said.at(-1))
      .toEqual({
        type: "alive",
        ended: [99],
      });
    // Another's lease and one that never was are answered alike.
    attic.connection.text(
      JSON.stringify({
        type: "alive",
        leases: [1, 99],
        readiness: { problem: null, images: [] },
      }),
    );
    await expect
      .poll(() => attic.said.at(-1))
      .toEqual({
        type: "alive",
        ended: [1, 99],
      });
    expect(mine.kind).toBe("runner");
    expect(setup.done).toEqual([]);
  });

  it("ends when the Runner is removed, before removing it resolves", async () => {
    const setup = setUp(0);
    const loft = await enrolled(setup, "loft");
    const socket = await connected(setup, loft);
    await place(setup, 1);
    await setup.runners.remove(loft.id);
    expect(setup.done).toEqual(["revoke 1", "requeue 1"]);
    expect(socket.closed()).toBe(true);
    expect(await setup.runners.authenticate(loft.key)).toBeUndefined();
    expect(await typesOf(setup.bus)).toContain("runner.removed");
    await expect(setup.runners.remove(loft.id)).rejects.toMatchObject({
      code: "runner_not_found",
    });
  });

  it("does not outlive AI Office: a Runner that comes back after a restart starts afresh", async () => {
    const first = setUp(0);
    const loft = await enrolled(first, "loft");
    const { said } = await connected(first, loft);
    const [welcome] = said;
    await place(first, 1);
    await first.runners.stop();
    // Its work is queued again as AI Office starts, by the queue itself.
    expect(first.done).toEqual([]);

    const second = first.again();
    await second.runners.start();
    const back = await connected(second, loft, {
      session: welcome?.type === "welcome" ? welcome.session : null,
      received: 0,
    });
    expect(back.said[0]).toMatchObject({ type: "welcome", resumed: false });
    await second.runners.stop();
  });

  it("raises a Notice for a Runner that does not come back after a restart", async () => {
    const first = setUp();
    await connected(first, await enrolled(first, "loft"));
    await first.runners.stop();
    const second = first.again();
    await second.runners.start();
    second.pass(runnerLostMs);
    await expect
      .poll(() => second.notices)
      .toEqual([
        "The Runner loft is lost: it was silent for 2 minutes. Check the machine, or remove it.",
      ]);
    await second.runners.stop();
  });
});
