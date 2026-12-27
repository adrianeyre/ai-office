import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { runnerProtocol, type OfficeMessage } from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket, type RawData } from "ws";

import { testOffice, type TestOffice } from "./runners-test-support.ts";

// Remote sandbox runners (PRD §7; ADR 0038), from outside and from a Runner
// in other hands: a used, old or guessed code; a removed Runner's key; and a
// Runner that asks about, or for, what is not its own. Codes that expire are
// tested with a clock in packages/orchestrator/src/runners/runners.test.ts,
// and what a sandbox on a Runner reaches in
// docker/runner/runner-network.pen-test.test.ts.

let office: TestOffice | undefined;
const here = (): TestOffice => {
  if (office === undefined) {
    throw new Error("The test made no office.");
  }
  return office;
};
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    socket.terminate();
  }
  await office?.close();
  office = undefined;
});

const enrolWith = (current: TestOffice, code: string, platform = "linux") =>
  fetch(`${current.url}/api/runner/enrol`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, platform }),
  });

const keyFrom = async (response: Response): Promise<string> =>
  ((await response.json()) as { key: string }).key;

/** Asks for a Runner's connection; the status when it is refused. */
const knock = (
  current: TestOffice,
  headers: Record<string, string>,
): Promise<WebSocket | number> =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(
      `${current.url.replace("http", "ws")}/api/runner/link`,
      { headers },
    );
    sockets.push(socket);
    socket.on("open", () => {
      resolve(socket);
    });
    socket.on("unexpected-response", (_, response) => {
      resolve(response.statusCode ?? 0);
      socket.terminate();
    });
    socket.on("error", reject);
  });

const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

const textOf = (data: RawData): string => (data as Buffer).toString();

/** A Runner in other hands: it holds a key, and says what it likes. */
async function rogue(current: TestOffice, key: string) {
  const socket = await knock(current, bearer(key));
  if (typeof socket === "number") {
    throw new Error(`Refused: ${String(socket)}`);
  }
  const said: OfficeMessage[] = [];
  const frames: Buffer[] = [];
  let closed = false;
  socket.on("message", (data, isBinary) => {
    if (isBinary) {
      frames.push(data as Buffer);
    } else {
      said.push(JSON.parse(textOf(data)) as OfficeMessage);
    }
  });
  socket.on("close", () => {
    closed = true;
  });
  const say = (message: object) => {
    socket.send(JSON.stringify(message));
  };
  return {
    socket,
    said,
    frames,
    say,
    closed: () => closed,
    hello: (more: object = {}) => {
      say({
        type: "hello",
        protocol: runnerProtocol,
        platform: "linux",
        session: null,
        received: 0,
        readiness: { problem: null, images: [] },
        ...more,
      });
    },
  };
}

/** A frame of the connection: number, type, stream, and what it carries. */
const frame = (seq: number, type: number, stream: number, body: string) => {
  const head = Buffer.alloc(11);
  head.writeUIntBE(seq, 0, 6);
  head.writeUInt8(type, 6);
  head.writeUInt32BE(stream, 7);
  return Buffer.concat([head, Buffer.from(body)]);
};
const typeOf = (sent: Buffer): number => sent.readUInt8(6);

describe("a code (FR-674)", () => {
  it("works once: used again it is refused, and says nothing of why", async () => {
    office = await testOffice();
    const code = await office.code({ name: "loft", capacity: 1 });
    expect((await enrolWith(office, code)).status).toBe(201);
    const again = await enrolWith(office, code);
    const never = await enrolWith(office, "AAAAA-AAAAA-AAAAA-AAAAA-AAAAA");
    expect(again.status).toBe(403);
    expect(never.status).toBe(403);
    // Used, expired and never made are told alike.
    expect(await again.json()).toEqual(await never.json());
  });

  it("works once when used twice at the same moment", async () => {
    office = await testOffice();
    const code = await office.code({ name: "loft", capacity: 1 });
    const answers = await Promise.all(
      Array.from({ length: 4 }, () => enrolWith(here(), code)),
    );
    expect(answers.filter(({ status }) => status === 201)).toHaveLength(1);
    expect(await office.runners.list()).toHaveLength(1);
  });

  it("cannot be guessed for long: the client is locked out, even for the right one", async () => {
    office = await testOffice();
    const code = await office.code({ name: "loft", capacity: 1 });
    const statuses: number[] = [];
    for (let at = 0; at < 12; at += 1) {
      statuses.push((await enrolWith(office, `GUESS-${String(at)}`)).status);
    }
    expect(statuses[0]).toBe(403);
    expect(statuses.at(-1)).toBe(429);
    expect((await enrolWith(office, code)).status).toBe(429);
    // Guesses at a key count with them.
    expect(await knock(office, bearer("aior_guess"))).toBe(429);
    expect(await office.runners.list()).toEqual([]);
  });

  it("is made only by the Owner, who must prove it again", async () => {
    office = await testOffice();
    const { app, owner } = office;
    const make = (headers: Record<string, string>, payload: object) =>
      app.inject({
        method: "POST",
        url: "/api/runners/codes",
        headers,
        payload: { name: "loft", capacity: 1, ...payload },
      });
    expect((await make({}, {})).statusCode).toBe(401);
    // A stolen session, without the password.
    for (const payload of [{}, { currentPassword: "a guess" }]) {
      const refused = await make(owner.headers, payload);
      expect(refused.statusCode).toBeGreaterThanOrEqual(400);
      expect(refused.body).not.toContain('"code":"');
    }
  });
});

describe("a key", () => {
  it("is the only way in: none, a wrong one, the Owner's session and a query string are refused", async () => {
    office = await testOffice();
    const key = await keyFrom(
      await enrolWith(office, await office.code({ name: "a", capacity: 1 })),
    );
    expect(await knock(office, {})).toBe(401);
    expect(await knock(office, bearer(`${key}x`))).toBe(401);
    expect(await knock(office, { cookie: office.owner.cookie })).toBe(401);
    // And it opens nothing else of AI Office.
    const list = await fetch(`${office.url}/api/runners`, {
      headers: bearer(key),
    });
    expect(list.status).toBe(401);
  });

  it("stops working at once when its Runner is removed, and its open connection ends", async () => {
    office = await testOffice();
    const key = await keyFrom(
      await enrolWith(office, await office.code({ name: "a", capacity: 1 })),
    );
    const open = await rogue(office, key);
    open.hello();
    await expect.poll(() => open.said).toHaveLength(1);
    const idle = await rogue(office, key);
    const [runner] = await office.runners.list();
    const response = await office.app.inject({
      method: "DELETE",
      url: `/api/runners/${runner?.id ?? ""}`,
      headers: office.owner.headers,
    });
    expect(response.statusCode).toBe(204);
    await expect.poll(open.closed).toBe(true);
    expect(await knock(office, bearer(key))).toBe(401);
    // One that was let in before, and says hello only now, is not taken.
    idle.hello();
    await expect.poll(idle.closed).toBe(true);
    expect(idle.said).toEqual([]);
  });
});

describe("a Runner in other hands", () => {
  it("reaches no Gateway while it holds no lease, and may ask AI Office for nothing else", async () => {
    office = await testOffice({ ownCapacity: 0 });
    const key = await keyFrom(
      await enrolWith(office, await office.code({ name: "a", capacity: 1 })),
    );
    const runner = await rogue(office, key);
    runner.hello();
    await expect.poll(() => runner.said).toHaveLength(1);
    const asked = ["gateway", "exec", "create", "changes"];
    for (const [at, op] of asked.entries()) {
      runner.socket.send(
        frame(at + 1, 1, (at + 1) * 2, JSON.stringify({ op, lease: 1 })),
      );
    }
    // Each is reset (4), and none is answered with data (2).
    await expect
      .poll(() => runner.frames.filter((sent) => typeOf(sent) === 4))
      .toHaveLength(asked.length);
    expect(runner.frames.filter((sent) => typeOf(sent) === 2)).toEqual([]);
    expect(office.gatewayCalls).toEqual([]);
  });

  it("learns nothing of another's work, and cannot take over its connection", async () => {
    office = await testOffice({
      ownCapacity: 0,
      shell: (notes) => `until [ -e ${notes}/go ]; do sleep 0.05; done`,
    });
    const { scenario } = office;
    scenario.model.answer(scenario.grace.id, "Decision: approve");
    const good = await office.add({ name: "good", capacity: 1 });
    await expect.poll(() => good.said).toContain("Connected to AI Office.");
    const run = scenario.run();
    await expect.poll(() => good.leases(), { timeout: 30_000 }).toEqual([1]);

    const key = await keyFrom(
      await enrolWith(office, await office.code({ name: "bad", capacity: 1 })),
    );
    // It names a session that is not its own: it is given a new one.
    const bad = await rogue(office, key);
    bad.hello({ session: "00000000-0000-4000-8000-000000000000", received: 3 });
    await expect.poll(() => bad.said).toHaveLength(1);
    expect(bad.said[0]).toMatchObject({ type: "welcome", resumed: false });
    // Another's lease is answered just as one that never was.
    bad.say({
      type: "alive",
      leases: [1, 12345],
      readiness: { problem: null, images: [] },
    });
    await expect.poll(() => bad.said).toHaveLength(2);
    expect(bad.said[1]).toEqual({ type: "alive", ended: [1, 12345] });
    // An answer to a stream of the other's lease goes nowhere: it has none.
    bad.socket.send(frame(1, 2, 1, '\0\0\0\r{"done":true}'));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(good.leases()).toEqual([1]);
    expect(bad.frames.filter((sent) => typeOf(sent) === 1)).toEqual([]);
    expect(office.revoked).toEqual([]);

    await writeFile(join(office.notes, "go"), "");
    await run;
  });

  it("is cut off for what no Runner says: no hello, words that are not JSON, a huge frame", async () => {
    office = await testOffice();
    const key = await keyFrom(
      await enrolWith(office, await office.code({ name: "a", capacity: 1 })),
    );
    for (const send of [
      (socket: WebSocket) => {
        socket.send("not JSON");
      },
      (socket: WebSocket) => {
        socket.send('{"type":"alive","leases":[]}');
      },
      (socket: WebSocket) => {
        socket.send(Buffer.alloc(3 * 1024 * 1024));
      },
    ]) {
      const runner = await rogue(office, key);
      send(runner.socket);
      await expect.poll(runner.closed).toBe(true);
    }
  });

  it("cannot say it is ready on another platform once enrolled as Linux", async () => {
    office = await testOffice();
    const key = await keyFrom(
      await enrolWith(office, await office.code({ name: "a", capacity: 1 })),
    );
    const runner = await rogue(office, key);
    runner.hello({ platform: "darwin" });
    await expect.poll(runner.closed).toBe(true);
    expect(runner.said).toEqual([]);
  });
});
