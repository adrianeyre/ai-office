import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";

import {
  createBindMountSandboxProvider,
  type SandboxProvider,
} from "@ai-hero/sandcastle";
import type { AgentTool } from "@ai-office/shared";

import type { SandboxEnvironment } from "../sandbox/environment.ts";
import type { SandboxTask } from "../sandbox/runner.ts";
import type { SandboxMount } from "../sandbox/skills.ts";
import {
  bindMountParts,
  type CreateSandbox,
  type SandboxHandle,
} from "./bind-mount.ts";
import { readTree, sendTree, takeEntry } from "./files.ts";
import type { LinkStream } from "./link.ts";
import { recordReader, writeAll } from "./records.ts";
import type { RemotePlace, Runners } from "./runners.ts";

// The sandboxes of AI Office's Agents, wherever they run (Remote sandbox
// runners PRD, FR-676, FR-677): a Sandcastle provider that starts each one
// on AI Office's own machine, with the provider it always used, or on a
// Runner. There it is started by the same code (`machine.ts`), with the
// same environment and copies of the same mounts, and what it changes is
// fetched back as each command ends, so Sandcastle and all that follows
// find the clone as they would have here.

type AnyRecord = Readonly<Record<string, unknown>>;

const recordIn = (value: unknown): AnyRecord => {
  if (typeof value !== "object" || value === null) {
    throw new Error("The Runner's answer cannot be read.");
  }
  return value as AnyRecord;
};

/** Each record of an answer, until the one that says it is done. */
async function* answersIn(place: RemotePlace, stream: LinkStream) {
  const reader = recordReader(stream);
  try {
    for (;;) {
      const next = await reader.next();
      // Nothing is taken once the lease has ended (FR-681).
      place.check();
      if (next === undefined) {
        throw new Error("The Runner's answer was cut short.");
      }
      const record = recordIn(next);
      if (typeof record["error"] === "string") {
        throw new Error(record["error"]);
      }
      if (record["done"] === true) {
        return;
      }
      yield { record, reader };
    }
  } finally {
    stream.destroy();
  }
}

async function startRemote(
  place: RemotePlace,
  tool: AgentTool,
  sandbox: CreateSandbox,
  onError: (error: unknown) => void,
): Promise<SandboxHandle> {
  const { mounts } = sandbox;
  const ask = (op: string, more: object = {}): LinkStream =>
    place.open({ op, ...more });

  /** Takes what changed there into the clone here. */
  const take = async (stream: LinkStream): Promise<void> => {
    for await (const { record, reader } of answersIn(place, stream)) {
      const mount = mounts[Number(record["mount"])];
      if (mount === undefined || mount.readonly) {
        throw new Error("The Runner sent files for no mount of the sandbox.");
      }
      await takeEntry(mount.hostPath, record, reader);
    }
  };
  /** One fetch at a time, as each is of what changed since the last. */
  let fetched: Promise<void> = Promise.resolve();
  const fetch = (op: "changes" | "close"): Promise<void> => {
    const next = fetched
      .catch(() => undefined)
      .then(async () => {
        const stream = ask(op);
        stream.end();
        await take(stream);
      });
    fetched = next;
    return next;
  };

  const kinds = await Promise.all(
    mounts.map(async ({ hostPath }) =>
      (await stat(hostPath)).isDirectory() ? "directory" : "file",
    ),
  );
  const starting = ask("create", {
    tool,
    env: sandbox.env,
    worktree: mounts.findIndex(
      ({ hostPath }) => hostPath === sandbox.worktreePath,
    ),
    mounts: mounts.map(({ sandboxPath, readonly }, index) => ({
      sandboxPath,
      readonly,
      kind: kinds[index],
    })),
  });
  let worktreePath: string | undefined;
  const sending = (async () => {
    for (const [mount, { hostPath: root }] of mounts.entries()) {
      await sendTree({
        stream: starting,
        mount,
        root,
        tree: await readTree(root),
        maxBytes: Infinity,
      });
    }
    starting.end();
  })();
  // What the Runner says went wrong tells more than that it hung up.
  sending.catch(() => undefined);
  for await (const { record } of answersIn(place, starting)) {
    worktreePath = String(record["worktreePath"]);
  }
  await sending;
  if (worktreePath === undefined) {
    throw new Error("The Runner did not say where the sandbox works.");
  }

  return {
    worktreePath,
    async exec(command, { onLine, cwd, sudo, stdin } = {}) {
      const stream = ask("exec", {
        command,
        lines: onLine !== undefined,
        input: stdin !== undefined,
        ...(cwd === undefined ? {} : { cwd }),
        ...(sudo === undefined ? {} : { sudo }),
      });
      const input = (async () => {
        if (stdin !== undefined) {
          await writeAll(stream, Buffer.from(stdin));
        }
        stream.end();
      })();
      input.catch(() => undefined);
      let result: AnyRecord | undefined;
      for await (const { record } of answersIn(place, stream)) {
        if (typeof record["line"] === "string") {
          onLine?.(record["line"]);
        } else {
          result = record;
        }
      }
      await fetch("changes");
      if (result === undefined) {
        throw new Error("The Runner did not say how the command ended.");
      }
      return {
        stdout: String(result["stdout"]),
        stderr: String(result["stderr"]),
        exitCode: Number(result["exitCode"]),
      };
    },
    async copyFileIn(hostPath, sandboxPath) {
      const stream = ask("copy_in", { sandboxPath });
      for await (const chunk of createReadStream(hostPath)) {
        await writeAll(stream, chunk as Buffer);
      }
      stream.end();
      // It says only that it is done.
      await answersIn(place, stream).next();
    },
    async copyFileOut(sandboxPath, hostPath) {
      const stream = ask("copy_out", { sandboxPath });
      stream.end();
      const file = await open(hostPath, "w", 0o600);
      try {
        for await (const { record, reader } of answersIn(place, stream)) {
          for await (const chunk of reader.content(Number(record["size"]))) {
            await file.writeFile(chunk);
          }
        }
      } finally {
        await file.close();
      }
    },
    async close() {
      try {
        place.check();
      } catch {
        // Ended with its Runner: it is no longer AI Office's to stop, and
        // the clone is thrown away.
        return;
      }
      try {
        await fetch("close");
      } catch (error) {
        onError(error);
      } finally {
        await place.end().catch(onError);
      }
    },
  };
}

/** Starts a sandbox on this machine: `dockerSandbox` in production. */
export type StartSandbox = (
  environment: SandboxEnvironment,
  tool: AgentTool,
  mounts: readonly SandboxMount[],
) => SandboxProvider;

/**
 * Sandboxes on AI Office's own machine, by `own`, and on its Runners, as
 * `runners` places each. With no Runner connected every one is `own`'s, as
 * it was before there were any (FR-684).
 */
export const placedSandbox =
  (options: {
    readonly own: StartSandbox;
    readonly runners: Pick<Runners, "place">;
    readonly onError?: (error: unknown) => void;
  }) =>
  (
    environment: SandboxEnvironment,
    tool: AgentTool,
    mounts: readonly SandboxMount[],
    task: SandboxTask,
  ): SandboxProvider => {
    const provider = options.own(environment, tool, mounts);
    const own = bindMountParts(provider);
    const onError = options.onError ?? (() => undefined);
    return createBindMountSandboxProvider({
      name: "ai-office",
      env: own.env,
      ...(own.sandboxHomedir === undefined
        ? {}
        : { sandboxHomedir: own.sandboxHomedir }),
      create: async (given) => {
        const sandbox: CreateSandbox = {
          ...given,
          mounts: given.mounts.map((mount) => ({
            ...mount,
            readonly: mount.readonly ?? false,
          })),
        };
        const chosen = await options.runners.place(task);
        if (chosen.kind === "own") {
          try {
            const handle = await own.create(sandbox);
            return {
              ...handle,
              close: () => handle.close().finally(chosen.end),
            };
          } catch (error) {
            chosen.end();
            throw error;
          }
        }
        const { place } = chosen;
        try {
          return await startRemote(
            place,
            tool,
            {
              ...sandbox,
              // The Runner's provider is given its mounts whole.
              mounts: [...sandbox.mounts, ...mounts],
            },
            onError,
          );
        } catch (error) {
          await place.end().catch(onError);
          throw error;
        }
      },
    });
  };
