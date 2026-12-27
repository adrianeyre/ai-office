import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { pipeline } from "node:stream/promises";

import {
  createLink,
  maxFrameBytes,
  type FrameSocket,
  type Link,
  type RunnerMachine,
} from "@ai-office/orchestrator";
import {
  enrolledRunnerSchema,
  officeMessageSchema,
  runnerAliveMs,
  runnerEnrolPath,
  runnerLinkPath,
  runnerLostMs,
  runnerProtocol,
  type EnrolledRunner,
  type RunnerHello,
  type RunnerMessage,
  type RunnerReadiness,
} from "@ai-office/shared";
import { WebSocket, type RawData } from "ws";

// A Runner's connection to AI Office (Remote sandbox runners PRD, FR-575,
// FR-579 to FR-582; ADR 0037): one WebSocket, opened by this machine and
// opened again whenever it drops. Everything AI Office asks for, and every
// call this machine's sandboxes make to the AI Gateway, goes through it.
//
// After two minutes without a word from AI Office, its leases have ended
// there, so its sandboxes and their files are removed here.

/** AI Office does not take this machine, or its key, any more. */
export class RefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RefusedError";
  }
}

/** Names that are this same machine, which plain HTTP never leaves. */
const sameMachine = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
  "host.docker.internal",
]);

/** AI Office's address, over TLS unless it is on this machine (FR-575). */
export function officeAddress(url: string): URL {
  const address = new URL(url);
  if (
    address.protocol !== "https:" &&
    !(address.protocol === "http:" && sameMachine.has(address.hostname))
  ) {
    throw new Error(
      "AI Office's address must start with https://, unless it is on this machine.",
    );
  }
  return address;
}

/** Swaps the Owner's code for this machine's key (FR-574). */
export async function enrol(options: {
  readonly url: string;
  readonly code: string;
  readonly platform?: string;
}): Promise<EnrolledRunner> {
  const response = await fetch(
    new URL(runnerEnrolPath, officeAddress(options.url)),
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code: options.code,
        platform: options.platform ?? process.platform,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    },
  );
  const body = (await response.json().catch(() => ({}))) as {
    message?: unknown;
  };
  if (!response.ok) {
    throw new RefusedError(
      typeof body.message === "string"
        ? body.message
        : `AI Office answered ${String(response.status)}.`,
    );
  }
  return enrolledRunnerSchema.parse(body);
}

export interface StartRunner {
  readonly url: string;
  readonly key: string;
  readonly machine: RunnerMachine;
  /** What this machine can do now, asked each time it says it is alive. */
  readonly readiness: () => RunnerReadiness;
  /** Where the sandbox relay reaches the AI Gateway through this Runner. */
  readonly gateway: { readonly host: string; readonly port: number };
  readonly log?: (message: string) => void;
  readonly aliveMs?: number;
  readonly lostMs?: number;
  /** The longest to wait before connecting again. */
  readonly retryMs?: number;
  readonly platform?: string;
}

export interface RunningRunner {
  readonly gatewayPort: number;
  /** Resolves once stopped; rejects when AI Office refuses the machine. */
  readonly done: Promise<void>;
  /** Drops the connection without a word, as a lost network does. */
  readonly dropConnection: () => void;
  /** Tells AI Office, removes every sandbox and closes the connection. */
  stop(): Promise<void>;
}

const bytesOf = (data: RawData): Buffer =>
  Buffer.isBuffer(data)
    ? data
    : Array.isArray(data)
      ? Buffer.concat(data)
      : Buffer.from(data);

export async function startRunner(
  options: StartRunner,
): Promise<RunningRunner> {
  const { machine } = options;
  const log = options.log ?? (() => undefined);
  const aliveMs = options.aliveMs ?? runnerAliveMs;
  const lostMs = options.lostMs ?? runnerLostMs;
  const retryMs = options.retryMs ?? 15_000;
  const address = new URL(runnerLinkPath, officeAddress(options.url));
  address.protocol = address.protocol === "https:" ? "wss:" : "ws:";

  let session: { readonly id: string; readonly link: Link } | undefined;
  let socket: WebSocket | undefined;
  /** When AI Office last said anything. */
  let heard = Date.now();
  let tries = 0;
  let stopped = false;
  let retry: NodeJS.Timeout | undefined;
  const finished = Promise.withResolvers<undefined>();
  // Whoever started it need not be waiting when it is refused.
  finished.promise.catch(() => undefined);

  const forget = async (why: string): Promise<void> => {
    session?.link.destroy(new Error(why));
    session = undefined;
    await machine.dropAll();
  };

  // The sandbox relay's connections, each a stream of its own to AI Office.
  const gateway = createServer({ allowHalfOpen: true }, (connection) => {
    connection.on("error", () => undefined);
    if (session === undefined) {
      connection.destroy();
      return;
    }
    const stream = session.link.open({ op: "gateway" });
    pipeline(connection, stream, connection).catch(() => undefined);
  });
  gateway.listen(options.gateway.port, options.gateway.host);
  await once(gateway, "listening");

  const say = (to: WebSocket, message: RunnerHello | RunnerMessage): void => {
    if (to.readyState === WebSocket.OPEN) {
      to.send(JSON.stringify(message));
    }
  };

  const connect = (): void => {
    const opened = new WebSocket(address, {
      headers: { authorization: `Bearer ${options.key}` },
      perMessageDeflate: false,
      maxPayload: maxFrameBytes,
      handshakeTimeout: 20_000,
      followRedirects: false,
    });
    socket = opened;
    const frames: FrameSocket = {
      send(frame) {
        if (opened.readyState === WebSocket.OPEN) {
          opened.send(frame);
        }
      },
    };
    opened.on("open", () => {
      say(opened, {
        type: "hello",
        protocol: runnerProtocol,
        platform: options.platform ?? process.platform,
        session: session?.id ?? null,
        received: session?.link.received ?? 0,
        readiness: options.readiness(),
      });
    });
    opened.on("message", (data, isBinary) => {
      if (socket !== opened) {
        return;
      }
      heard = Date.now();
      try {
        if (isBinary) {
          session?.link.take(bytesOf(data));
          return;
        }
        const message = officeMessageSchema.parse(
          JSON.parse(bytesOf(data).toString()),
        );
        if (message.type === "alive") {
          machine.drop(message.ended).catch(() => undefined);
          return;
        }
        tries = 0;
        log(message.resumed ? "Connected again." : "Connected to AI Office.");
        if (!message.resumed || message.session !== session?.id) {
          // AI Office ended what this machine held: none of it is wanted.
          void forget("AI Office ended the session.");
          session = {
            id: message.session,
            link: createLink({
              side: "runner",
              onStream: (header, stream) => {
                machine.handle(header, stream);
              },
            }),
          };
        }
        session.link.attach(frames, message.received);
      } catch (error) {
        log(`What AI Office sent was not understood: ${String(error)}`);
        opened.terminate();
      }
    });
    opened.on("unexpected-response", (_request, response) => {
      const { statusCode } = response;
      response.resume();
      if (statusCode === 401 && !stopped) {
        stopped = true;
        const refused = new RefusedError(
          "AI Office does not know this machine's key: it was removed. Enrol it again with a new code.",
        );
        void forget(refused.message).finally(() => {
          shut();
          finished.reject(refused);
        });
      }
      opened.terminate();
    });
    opened.on("error", (error) => {
      if (!stopped) {
        log(`The connection failed: ${error.message}`);
      }
    });
    opened.on("close", () => {
      session?.link.detach(frames);
      if (socket !== opened || stopped) {
        return;
      }
      tries += 1;
      retry = setTimeout(
        connect,
        Math.min(retryMs, 500 * 2 ** Math.min(tries, 10)) *
          (0.5 + Math.random() / 2),
      );
    });
  };

  const beat = setInterval(() => {
    const silent = Date.now() - heard;
    if (
      silent >= lostMs &&
      (session !== undefined || machine.leases().length > 0)
    ) {
      log(
        "AI Office has not answered for 2 minutes: its work here is removed.",
      );
      void forget("AI Office was silent for too long.");
    }
    if (socket === undefined) {
      return;
    }
    if (silent >= 3 * aliveMs && socket.readyState === WebSocket.OPEN) {
      // Open in name only.
      socket.terminate();
      return;
    }
    say(socket, {
      type: "alive",
      leases: machine.leases(),
      readiness: options.readiness(),
    });
  }, aliveMs);

  const shut = (): void => {
    clearInterval(beat);
    clearTimeout(retry);
    gateway.close();
    socket?.close();
  };
  connect();

  return {
    gatewayPort: (gateway.address() as AddressInfo).port,
    done: finished.promise,
    dropConnection() {
      socket?.terminate();
    },
    async stop() {
      if (stopped) {
        return;
      }
      stopped = true;
      if (socket !== undefined) {
        say(socket, { type: "stopping" });
      }
      await forget("This Runner is stopping.");
      shut();
      finished.resolve(undefined);
    },
  };
}
