import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

import {
  maxFrameBytes,
  type RunnerConnection,
  type Runners,
} from "@ai-office/orchestrator";
import { runnerLinkPath } from "@ai-office/shared";
import { WebSocketServer, type RawData, type WebSocket } from "ws";

import { clientKey, type LoginLimiter } from "../auth/login-limiter.ts";

// Where Runners connect (Remote sandbox runners PRD, FR-675; ADR 0039): one
// path, for a WebSocket and nothing else, taken before AI Office's own
// server sees it. A Runner shows its key as it asks, so nothing is upgraded
// for anyone without one, and guesses are limited per client.

export interface RunnerDoor {
  /** Whether a request asks for a Runner's connection. */
  isFor(request: IncomingMessage): boolean;
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  /** Lets go of every connection, which would outlive the server's close. */
  close(): void;
}

export interface RunnerDoorOptions {
  readonly runners: Pick<Runners, "authenticate" | "connect">;
  readonly guesses: LoginLimiter;
  /** The client's address, by the app's own rules for its proxy. */
  readonly clientAddress: (request: IncomingMessage) => string;
  readonly onError: (error: unknown) => void;
}

/** More than this waiting to go out means the other end is not reading. */
const maxBuffered = 64 * 1024 * 1024;

const bytesOf = (data: RawData): Buffer =>
  Buffer.isBuffer(data)
    ? data
    : Array.isArray(data)
      ? Buffer.concat(data)
      : Buffer.from(data);

export function createRunnerDoor(options: RunnerDoorOptions): RunnerDoor {
  const { runners, guesses } = options;
  const server = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: maxFrameBytes,
  });
  const open = new Set<WebSocket>();

  const refuse = (socket: Duplex, status: string): void => {
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  };

  const serve = (socket: WebSocket, connect: () => RunnerConnection): void => {
    open.add(socket);
    const connection = connect();
    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        connection.frame(bytesOf(data));
      } else {
        connection.text(bytesOf(data).toString());
      }
    });
    socket.on("error", options.onError);
    socket.on("close", () => {
      open.delete(socket);
      connection.closed();
    });
  };

  const admit = async (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> => {
    const client = clientKey(options.clientAddress(request));
    if (guesses.lockedOutFor(client) > 0) {
      refuse(socket, "429 Too Many Requests");
      return;
    }
    const key = /^Bearer (\S{1,200})$/.exec(
      request.headers.authorization ?? "",
    )?.[1];
    const runner =
      key === undefined ? undefined : await runners.authenticate(key);
    if (runner === undefined) {
      guesses.attempt(client);
      refuse(socket, "401 Unauthorized");
      return;
    }
    server.handleUpgrade(request, socket, head, (accepted) => {
      serve(accepted, () =>
        runners.connect(runner, {
          send(frame) {
            if (accepted.bufferedAmount > maxBuffered) {
              accepted.terminate();
            } else if (accepted.readyState === accepted.OPEN) {
              accepted.send(frame);
            }
          },
          sendText(message) {
            if (accepted.readyState === accepted.OPEN) {
              accepted.send(message);
            }
          },
          close() {
            // At once: a removed Runner is not waited for.
            accepted.terminate();
          },
        }),
      );
    });
  };

  return {
    isFor: (request) => (request.url ?? "").split("?", 1)[0] === runnerLinkPath,
    upgrade(request, socket, head) {
      socket.on("error", () => socket.destroy());
      admit(request, socket, head).catch((error: unknown) => {
        options.onError(error);
        refuse(socket, "500 Internal Server Error");
      });
    },
    close() {
      for (const socket of open) {
        socket.terminate();
      }
    },
  };
}
