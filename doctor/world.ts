// Everything the Doctor reads from outside itself, so that its tests can
// stand in for it. Nothing here writes: each command it runs only asks.
import { execFile } from "node:child_process";
import { statfs } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";

export interface CommandResult {
  /** Null when the program is not installed, or did not end in time. */
  readonly code: number | null;
  readonly missing: boolean;
  readonly stdout: string;
  /** Only ever looked at, never shown: it may hold anything. */
  readonly stderr: string;
}

/** What a request answered; undefined when nothing did. */
export interface Answer {
  readonly status: number;
  readonly body: unknown;
}

export interface World {
  readonly nodeVersion: string;
  /** The user's ID, where there is one. */
  readonly uid: number | undefined;
  now(): Date;
  run(command: string, args: readonly string[]): Promise<CommandResult>;
  get(
    url: string,
    headers?: Readonly<Record<string, string>>,
  ): Promise<Answer | undefined>;
  /** Whether anything accepts connections there. */
  isListening(host: string, port: number): Promise<boolean>;
  /** The free space where `path` is, in bytes. */
  freeBytes(path: string): Promise<number>;
}

const commandTimeoutMs = 20_000;
const requestTimeoutMs = 10_000;

export const realWorld = (): World => ({
  nodeVersion: process.versions.node,
  uid: process.getuid?.(),
  now: () => new Date(),
  run: (command, args) =>
    new Promise((resolve) => {
      execFile(
        command,
        args,
        {
          // Not the clone: there, pnpm may refuse or fetch another version.
          cwd: tmpdir(),
          timeout: commandTimeoutMs,
          maxBuffer: 16 * 1024 * 1024,
          // On Windows, pnpm is a `.cmd`, which only a shell runs. No
          // argument given here holds anything a shell would act on.
          shell: process.platform === "win32" && command === "pnpm",
        },
        (error, stdout, stderr) => {
          resolve({
            code:
              error === null
                ? 0
                : typeof error.code === "number"
                  ? error.code
                  : null,
            missing: (error?.code as unknown) === "ENOENT",
            stdout,
            stderr,
          });
        },
      );
    }),
  async get(url, headers = {}) {
    try {
      const response = await fetch(url, {
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
      const text = await response.text();
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
      return { status: response.status, body };
    } catch {
      return undefined;
    }
  },
  isListening: (host, port) =>
    new Promise((resolve) => {
      const socket = createConnection({ host, port, timeout: 3_000 });
      const answer = (listening: boolean) => {
        socket.destroy();
        resolve(listening);
      };
      socket.once("connect", () => {
        answer(true);
      });
      socket.once("timeout", () => {
        answer(false);
      });
      socket.once("error", () => {
        answer(false);
      });
    }),
  async freeBytes(path) {
    const { bavail, bsize } = await statfs(path);
    return bavail * bsize;
  },
});
