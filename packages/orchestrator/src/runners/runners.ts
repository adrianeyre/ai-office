import { createHash, randomBytes, randomUUID } from "node:crypto";

import type { EventBus } from "@ai-office/events";
import {
  maxWaitingRunnerCodes,
  runnerCodeMs,
  runnerErrorCodes,
  runnerHelloSchema,
  runnerLostMs,
  runnerMessageSchema,
  runnerProtocol,
  runnerStages,
  type EnrolRunner,
  type EnrolledRunner,
  type NewRunner,
  type OfficeMessage,
  type Runner,
  type RunnerCode,
  type RunnerErrorCode,
  type RunnerReadiness,
  type RunnerStage,
} from "@ai-office/shared";

import type { Notices } from "../notices/notices.ts";
import { sandboxImages } from "../sandbox/images.ts";
import type { SandboxTask } from "../sandbox/runner.ts";
import {
  createLink,
  type FrameSocket,
  type Link,
  type LinkStream,
  type StreamHeader,
} from "./link.ts";
import type { LeaseOutcome, RunnerRecord, RunnerStore } from "./store.ts";

// Runners (Remote sandbox runners PRD, FR-674 to FR-687; ADR 0038): the
// Owner's other machines, AI Office's side. A machine is enrolled with a
// code that works once, and then keeps one connection open to AI Office,
// which gives it sandboxes to run (`provider.ts`).
//
// Each sandbox there is held on a lease, whose number is higher than every
// one before it. A lease ends when its sandbox does, or when the Runner is
// removed, stops or is silent for two minutes. Ending one for any of those
// reasons goes in this order, so that work is never done twice: the lease
// is ended, so nothing more is taken under its number; the Agent's Gateway
// Key is replaced; its work is put back in the queue; and only then are the
// streams of its sandbox ended. A Runner that comes back later finds its
// session gone, and removes what it still ran.

export class RunnerError extends Error {
  readonly code: RunnerErrorCode;

  constructor(code: RunnerErrorCode, message: string) {
    super(message);
    this.name = "RunnerError";
    this.code = code;
  }
}

/** Why a sandbox on a Runner ended before its work did. */
export class LeaseEndedError extends Error {
  constructor(runner: string, outcome: LeaseOutcome) {
    super(
      outcome === "removed"
        ? `The Runner ${runner} was removed.`
        : outcome === "stopped"
          ? `The Runner ${runner} stopped.`
          : `The Runner ${runner} was lost.`,
    );
    this.name = "LeaseEndedError";
  }
}

/** A lease, and what it is for. */
export interface Lease {
  readonly number: number;
  readonly runnerId: string;
  readonly floorId: string;
  readonly issue: number;
  readonly agentId: string;
  readonly stage: RunnerStage;
  readonly startedAt: Date;
}

/** A Runner's connection, as the server's end of the WebSocket gives it. */
export interface RunnerSocket extends FrameSocket {
  sendText(message: string): void;
  close(): void;
}

/** What the server's end of the WebSocket tells of it. */
export interface RunnerConnection {
  text(message: string): void;
  frame(frame: Buffer): void;
  closed(): void;
}

/** A place on a Runner for one sandbox, taken until it is ended. */
export interface RemotePlace {
  readonly lease: Lease;
  /** Opens a stream for it; throws once the lease has ended. */
  open(header: StreamHeader): LinkStream;
  /** Throws once the lease has ended: asked before anything is taken. */
  check(): void;
  end(): Promise<void>;
}

/** Where a sandbox is to run. */
export type Place =
  | { readonly kind: "own"; readonly end: () => void }
  | { readonly kind: "runner"; readonly place: RemotePlace };

export interface Runners {
  /** Makes a code that enrols one machine. */
  invite(machine: NewRunner): Promise<RunnerCode>;
  enrol(request: EnrolRunner): Promise<EnrolledRunner>;
  list(): Promise<Runner[]>;
  change(id: string, changes: { readonly capacity: number }): Promise<Runner>;
  /** Removes a machine: once done, it can do nothing more (FR-683). */
  remove(id: string): Promise<void>;
  /** The Runner whose key it is, if any's. */
  authenticate(key: string): Promise<RunnerRecord | undefined>;
  /** Takes a connection an authenticated Runner opened. */
  connect(runner: RunnerRecord, socket: RunnerSocket): RunnerConnection;
  /** How many more sandboxes may run than on AI Office's own machine. */
  extraCapacity(): number;
  /** Chooses where a sandbox runs (FR-676), and takes its place there. */
  place(
    task: Pick<SandboxTask, "floor" | "agent" | "issue" | "stage">,
  ): Promise<Place>;
  start(): Promise<void>;
  /** AI Office is stopping: lets go of every connection. */
  stop(): Promise<void>;
}

export interface RunnersOptions {
  readonly store: RunnerStore;
  readonly events: Pick<EventBus, "publish">;
  readonly notices: Pick<Notices, "raise">;
  /** How many sandboxes AI Office's own machine runs at once (FR-22). */
  readonly ownCapacity: () => Promise<number>;
  /** Replaces an Agent's Gateway Key: its sandbox may be out of reach. */
  readonly revokeKey: (lease: Lease) => Promise<void>;
  /**
   * Stops the lease's work and puts it back in the queue; resolves once it
   * can no longer end in any other way, not once it has ended.
   */
  readonly requeue: (lease: Lease) => Promise<void>;
  /** Connects a stream to the AI Gateway: a sandbox's one way to it. */
  readonly gateway: (stream: LinkStream) => void;
  readonly now?: () => Date;
  /** How often to look for Runners that have gone silent. */
  readonly sweepMs?: number;
  readonly lostMs?: number;
  readonly onError?: (error: unknown) => void;
}

const hashOf = (secret: string): string =>
  createHash("sha256").update(secret).digest("hex");

/** Letters and digits that are not taken for one another. */
const codeLetters = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
const newCode = (): string =>
  Array.from({ length: 5 }, () =>
    Array.from(randomBytes(5), (byte) => byte)
      // 30 letters: 240 of a byte's 256 values are even between them.
      .map((byte) => {
        let value = byte;
        while (value >= 240) {
          value = randomBytes(1).readUInt8();
        }
        return codeLetters.charAt(value % codeLetters.length);
      })
      .join(""),
  ).join("-");

/** What a Runner says of itself, unless it is not as AI Office needs. */
const readinessOf = (
  protocol: number,
  readiness: RunnerReadiness,
): RunnerReadiness => {
  if (protocol !== runnerProtocol) {
    return {
      ...readiness,
      problem:
        "It runs another version of AI Office: update the one that is older.",
    };
  }
  // Every one, so that any work the queue starts for its room fits there.
  const missing = Object.values(sandboxImages).find(
    (image) => !readiness.images.includes(image),
  );
  return readiness.problem === null && missing !== undefined
    ? {
        ...readiness,
        problem: `It does not have the sandbox image ${missing}: update it with docker/runner/start.sh.`,
      }
    : readiness;
};

const isRunnerStage = (stage: unknown): stage is RunnerStage =>
  (runnerStages as readonly unknown[]).includes(stage);

interface Session {
  readonly id: string;
  readonly runnerId: string;
  name: string;
  capacity: number;
  readonly link: Link;
  /** The connection it is on now; undefined between two. */
  socket: RunnerSocket | undefined;
  readonly protocol: number;
  readiness: RunnerReadiness;
  /** When anything last came from it. */
  heard: number;
  readonly leases: Map<number, Lease>;
  /** Sandboxes given a place whose lease is still being written. */
  taking: number;
  ended: boolean;
}

export function createRunners(options: RunnersOptions): Runners {
  const { store, events } = options;
  const now = options.now ?? (() => new Date());
  const lostMs = options.lostMs ?? runnerLostMs;
  const report = (error: unknown): void => {
    options.onError?.(error);
  };
  const sessions = new Map<string, Session>();
  /** Runners that should be connected and are not yet, since a restart. */
  const awaited = new Map<string, { name: string; since: number }>();
  /** Sandboxes on AI Office's own machine that a Runner could have had. */
  let own = 0;
  let timer: NodeJS.Timeout | undefined;
  let stopping = false;

  const notFound = () =>
    new RunnerError(runnerErrorCodes.notFound, "There is no such machine.");

  const lose = async (
    session: Session,
    outcome: Exclude<LeaseOutcome, "finished">,
  ): Promise<number> => {
    if (session.ended) {
      return 0;
    }
    // From here nothing is taken from it, whatever it sends.
    session.ended = true;
    if (sessions.get(session.runnerId) === session) {
      sessions.delete(session.runnerId);
    }
    session.socket?.close();
    session.socket = undefined;
    const held = [...session.leases.values()];
    session.leases.clear();
    for (const lease of held) {
      await store.endLease(lease.number, outcome, now()).catch(report);
      // Not while AI Office stops: its work is queued again as it starts.
      if (!stopping) {
        await options.revokeKey(lease).catch(report);
        await options.requeue(lease).catch(report);
      }
    }
    session.link.destroy(new LeaseEndedError(session.name, outcome));
    return held.length;
  };

  const lost = async (
    runnerId: string,
    name: string,
    reason: "silent" | "stopped",
    session?: Session,
  ): Promise<void> => {
    awaited.delete(runnerId);
    const leases =
      session === undefined
        ? 0
        : await lose(session, reason === "silent" ? "lost" : "stopped");
    await store.change(runnerId, { online: false });
    await events.publish({
      type: "runner.lost",
      version: 1,
      runnerId,
      name,
      reason,
      leases,
    });
    if (reason === "silent") {
      await options.notices.raise({
        kind: "action",
        title: `The Runner ${name} is lost: it was silent for 2 minutes${
          leases === 0
            ? ""
            : `, and ${leases === 1 ? "1 piece" : `${String(leases)} pieces`} of work went back in the queue`
        }. Check the machine, or remove it.`,
      });
    }
  };

  const sweep = (): void => {
    const at = now().getTime();
    for (const session of [...sessions.values()]) {
      if (at - session.heard >= lostMs) {
        void lost(session.runnerId, session.name, "silent", session).catch(
          report,
        );
      }
    }
    for (const [runnerId, { name, since }] of [...awaited]) {
      if (at - since >= lostMs) {
        void lost(runnerId, name, "silent").catch(report);
      }
    }
  };

  const shown = (runner: RunnerRecord): Runner => {
    const session = sessions.get(runner.id);
    return {
      id: runner.id,
      name: runner.name,
      capacity: runner.capacity,
      connected: session?.socket !== undefined,
      problem: session?.readiness.problem ?? null,
      enrolledAt: runner.enrolledAt.toISOString(),
      lastSeenAt:
        session === undefined
          ? (runner.lastSeenAt?.toISOString() ?? null)
          : new Date(session.heard).toISOString(),
      running: [...(session?.leases.values() ?? [])].map((lease) => ({
        lease: lease.number,
        floorId: lease.floorId,
        issue: lease.issue,
        agentId: lease.agentId,
        stage: lease.stage,
        startedAt: lease.startedAt.toISOString(),
      })),
    };
  };

  const roomOf = (session: Session): number =>
    session.socket === undefined || session.readiness.problem !== null
      ? 0
      : Math.max(0, session.capacity - session.leases.size - session.taking);

  const ownPlace = (counted: boolean): Place => {
    if (!counted) {
      return { kind: "own", end: () => undefined };
    }
    own += 1;
    let open = true;
    return {
      kind: "own",
      end: () => {
        if (open) {
          open = false;
          own -= 1;
        }
      },
    };
  };

  const remotePlace = (session: Session, lease: Lease): RemotePlace => {
    const check = (): void => {
      if (session.ended || !session.leases.has(lease.number)) {
        throw new LeaseEndedError(session.name, "lost");
      }
    };
    return {
      lease,
      check,
      open(header) {
        check();
        return session.link.open({ ...header, lease: lease.number });
      },
      async end() {
        if (session.leases.delete(lease.number)) {
          await store.endLease(lease.number, "finished", now());
        }
      },
    };
  };

  /** What a Runner may open a stream for: a sandbox's way to the Gateway. */
  const onStream = (
    session: () => Session,
    header: StreamHeader,
    stream: LinkStream,
  ): void => {
    if (header.op !== "gateway") {
      stream.destroy(new Error("A Runner may not ask for that."));
    } else if (session().leases.size === 0) {
      stream.destroy(new Error("This Runner runs no sandbox."));
    } else {
      options.gateway(stream);
    }
  };

  const welcome = async (
    runner: RunnerRecord,
    socket: RunnerSocket,
    text: string,
  ): Promise<Session | undefined> => {
    const hello = runnerHelloSchema.parse(JSON.parse(text));
    // Whoever removed it meanwhile has the last word.
    const current = await store.byKey(runner.keyHash);
    if (stopping || current === undefined || hello.platform !== "linux") {
      return undefined;
    }
    const readiness = readinessOf(hello.protocol, hello.readiness);
    const before = sessions.get(runner.id);
    const say = (session: Session, resumed: boolean): void => {
      const message: OfficeMessage = {
        type: "welcome",
        session: session.id,
        resumed,
        received: session.link.received,
      };
      socket.sendText(JSON.stringify(message));
    };
    if (before?.id === (hello.session ?? "")) {
      const old = before.socket;
      if (old !== undefined) {
        before.link.detach(old);
        old.close();
      }
      before.heard = now().getTime();
      before.readiness = readiness;
      before.socket = socket;
      // First, as the frames it missed follow at once.
      say(before, true);
      if (before.link.attach(socket, hello.received)) {
        return before;
      }
    }
    if (before !== undefined) {
      // It started again, and what it ran has gone.
      await lost(runner.id, before.name, "stopped", before);
      if (sessions.has(runner.id)) {
        return undefined;
      }
    }
    const session: Session = {
      id: randomUUID(),
      runnerId: runner.id,
      name: current.name,
      capacity: current.capacity,
      link: createLink({
        side: "office",
        onStream: (header, stream) => {
          onStream(() => session, header, stream);
        },
      }),
      socket,
      protocol: hello.protocol,
      readiness,
      heard: now().getTime(),
      leases: new Map(),
      taking: 0,
      ended: false,
    };
    sessions.set(runner.id, session);
    awaited.delete(runner.id);
    say(session, false);
    session.link.attach(socket, 0);
    const kept = await store.change(runner.id, {
      online: true,
      lastSeenAt: now(),
    });
    if (kept === undefined) {
      // Removed as it connected.
      await lose(session, "removed");
      return undefined;
    }
    await events.publish({
      type: "runner.connected",
      version: 1,
      runnerId: runner.id,
      name: session.name,
    });
    return session;
  };

  return {
    async invite({ name, capacity }) {
      const taken = (await store.list()).some((runner) => runner.name === name);
      if (taken) {
        throw new RunnerError(
          runnerErrorCodes.nameTaken,
          `There is a machine called ${name} already.`,
        );
      }
      const code = newCode();
      const expiresAt = new Date(now().getTime() + runnerCodeMs);
      const added = await store.addCode(
        { codeHash: hashOf(code), name, capacity, expiresAt },
        maxWaitingRunnerCodes,
        now(),
      );
      if (!added) {
        throw new RunnerError(
          runnerErrorCodes.tooManyCodes,
          "Too many codes are waiting to be used. They expire within 15 minutes.",
        );
      }
      return { name, code, expiresAt: expiresAt.toISOString() };
    },

    async enrol({ code, platform }) {
      // Before the code is used up, so it still works on another machine.
      if (platform !== "linux") {
        throw new RunnerError(
          runnerErrorCodes.notLinux,
          platform === "darwin"
            ? "Macs cannot be enrolled yet: a sandbox on a Mac needs a virtual machine of its own, which is not built (ADR 0038). Use a Linux machine."
            : `Only Linux machines can be enrolled, and this one says it is ${platform}.`,
        );
      }
      const found = await store.takeCode(
        hashOf(code.trim().toUpperCase()),
        now(),
      );
      if (found === undefined) {
        throw new RunnerError(
          runnerErrorCodes.badCode,
          "That code does not work: it was used, has expired or never was one. Make another on the Runners page.",
        );
      }
      const id = randomUUID();
      const key = `aior_${randomBytes(32).toString("base64url")}`;
      const added = await store.add({
        id,
        name: found.name,
        keyHash: hashOf(key),
        capacity: found.capacity,
        enrolledAt: now(),
        lastSeenAt: null,
        online: false,
      });
      if (!added) {
        throw new RunnerError(
          runnerErrorCodes.nameTaken,
          `There is a machine called ${found.name} already.`,
        );
      }
      await events.publish({
        type: "runner.enrolled",
        version: 1,
        runnerId: id,
        name: found.name,
      });
      return { id, name: found.name, key };
    },

    list: async () => (await store.list()).map(shown),

    async change(id, { capacity }) {
      const changed = await store.change(id, { capacity });
      if (changed === undefined) {
        throw notFound();
      }
      const session = sessions.get(id);
      if (session !== undefined) {
        session.capacity = capacity;
      }
      return shown(changed);
    },

    async remove(id) {
      const runner = (await store.list()).find((each) => each.id === id);
      // Its key first, so it cannot connect again; then what it holds.
      if (runner === undefined || !(await store.remove(id))) {
        throw notFound();
      }
      awaited.delete(id);
      const session = sessions.get(id);
      const leases = session === undefined ? 0 : await lose(session, "removed");
      await events.publish({
        type: "runner.removed",
        version: 1,
        runnerId: id,
        name: runner.name,
        leases,
      });
    },

    authenticate: (key) => store.byKey(hashOf(key)),

    connect(runner, socket) {
      let session: Session | undefined;
      let gone = false;
      /** What comes is taken in order, one after another. */
      let turn: Promise<void> = Promise.resolve();
      const refuse = (error?: unknown): void => {
        if (error !== undefined) {
          report(error);
        }
        gone = true;
        socket.close();
      };
      const mine = (): Session | undefined =>
        session !== undefined && !session.ended && session.socket === socket
          ? session
          : undefined;
      const said = async (text: string): Promise<void> => {
        if (gone) {
          return;
        }
        if (session === undefined) {
          session = await welcome(runner, socket, text);
          if (session === undefined) {
            refuse();
          }
          return;
        }
        const held = mine();
        if (held === undefined) {
          refuse();
          return;
        }
        const message = runnerMessageSchema.parse(JSON.parse(text));
        if (message.type === "stopping") {
          await lost(runner.id, held.name, "stopped", held);
          return;
        }
        held.heard = now().getTime();
        held.readiness = readinessOf(held.protocol, message.readiness);
        const reply: OfficeMessage = {
          type: "alive",
          // The same for one that ended, another's and one that never was.
          ended: message.leases.filter((number) => !held.leases.has(number)),
        };
        socket.sendText(JSON.stringify(reply));
        await store.change(runner.id, { lastSeenAt: now() });
      };
      return {
        text(message) {
          turn = turn.then(() => said(message)).catch(refuse);
        },
        frame(frame) {
          turn = turn
            .then(() => {
              const held = mine();
              if (held === undefined) {
                // Sent under a lease that has ended: refused unread.
                return;
              }
              held.heard = now().getTime();
              held.link.take(frame);
            })
            .catch(refuse);
        },
        closed() {
          gone = true;
          turn = turn.then(() => {
            if (session?.socket === socket) {
              session.socket = undefined;
            }
            session?.link.detach(socket);
          });
        },
      };
    },

    extraCapacity: () =>
      [...sessions.values()].reduce(
        (total, session) =>
          session.socket === undefined || session.readiness.problem !== null
            ? total
            : total + session.capacity,
        0,
      ),

    async place(task) {
      const { stage } = task;
      if (!isRunnerStage(stage)) {
        return ownPlace(false);
      }
      const ownCapacity =
        sessions.size === 0 ? Infinity : await options.ownCapacity();
      // Chosen and taken without waiting in between.
      const roomiest = [...sessions.values()]
        .filter((session) => roomOf(session) > 0)
        .sort((a, b) => roomOf(b) - roomOf(a))[0];
      if (own < ownCapacity || roomiest === undefined) {
        return ownPlace(true);
      }
      roomiest.taking += 1;
      try {
        const subject = {
          runnerId: roomiest.runnerId,
          floorId: task.floor.id,
          issue: task.issue.number,
          agentId: task.agent.id,
          stage,
          startedAt: now(),
        };
        const number = await store.startLease(subject);
        const lease: Lease = { ...subject, number };
        if (roomiest.ended) {
          await store.endLease(number, "lost", now());
          return ownPlace(true);
        }
        roomiest.leases.set(number, lease);
        return { kind: "runner", place: remotePlace(roomiest, lease) };
      } catch (error) {
        // Such as when it was removed just now: AI Office runs it itself.
        report(error);
        return ownPlace(true);
      } finally {
        roomiest.taking -= 1;
      }
    },

    async start() {
      timer = setInterval(sweep, options.sweepMs ?? 5_000);
      timer.unref();
      await store.endAllLeases(now());
      for (const runner of await store.list()) {
        if (runner.online && !sessions.has(runner.id)) {
          awaited.set(runner.id, {
            name: runner.name,
            since: now().getTime(),
          });
        }
      }
    },

    async stop() {
      stopping = true;
      clearInterval(timer);
      for (const session of [...sessions.values()]) {
        await lose(session, "stopped");
      }
    },
  };
}
