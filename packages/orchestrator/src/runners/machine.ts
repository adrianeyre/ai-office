import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

import type { SandboxProvider } from "@ai-hero/sandcastle";
import { agentTools, type AgentTool } from "@ai-office/shared";

import type { SandboxMount } from "../sandbox/skills.ts";
import { makeWorkDir } from "../sandbox/work-dir.ts";
import { bindMountParts, type SandboxHandle } from "./bind-mount.ts";
import { readTree, sendTree, takeEntry, type Tree } from "./files.ts";
import type { LinkStream, StreamHeader } from "./link.ts";
import { recordReader, writeAll, writeRecord } from "./records.ts";

// The sandboxes on a Runner (Remote sandbox runners PRD, FR-677 to FR-682;
// ADR 0038), started and stopped as AI Office asks over the Runner's
// connection. Each is started by the code that starts one on AI Office's
// own machine (`dockerSandbox`), so it has the same hardening and a network
// of its own that only the sandbox relay joins (ADR 0006, ADR 0008).
//
// A sandbox's files are under a directory of its own, and are deleted with
// it. AI Office never names a path on this machine: only which mount, and
// where it is in the sandbox.

export interface RunnerMachine {
  /** Does what AI Office opened a stream for. */
  handle(header: StreamHeader, stream: LinkStream): void;
  /** The leases it holds sandboxes for. */
  leases(): number[];
  /** Removes these leases' sandboxes and their files. */
  drop(leases: readonly number[]): Promise<void>;
  /** Removes every sandbox and all of their files. */
  dropAll(): Promise<void>;
}

export interface RunnerMachineOptions {
  /** Starts a sandbox: `dockerSandbox`, unless a test's. */
  readonly sandbox: (
    environment: Record<string, string>,
    tool: AgentTool,
    mounts: readonly SandboxMount[],
  ) => SandboxProvider;
  readonly workDir: string;
  readonly onError?: (error: unknown) => void;
}

interface Held {
  readonly lease: number;
  readonly directory: string;
  /** Its mounts here, and each writable one as AI Office last had it. */
  mounts: { readonly root: string; readonly?: true; had: Tree }[];
  handle: SandboxHandle | undefined;
  /** Fetches of what changed, one after another. */
  turn: Promise<unknown>;
  dropped: boolean;
}

const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).slice(0, 2000);

const textIn = (header: StreamHeader, key: string): string => {
  const value = header[key];
  if (typeof value !== "string") {
    throw new Error(`AI Office did not say the ${key}.`);
  }
  return value;
};

export function createRunnerMachine(
  options: RunnerMachineOptions,
): RunnerMachine {
  const held = new Map<number, Held>();
  const report = (error: unknown): void => {
    options.onError?.(error);
  };
  const removed = { recursive: true, force: true, maxRetries: 5 };

  const drop = async (sandbox: Held): Promise<void> => {
    sandbox.dropped = true;
    held.delete(sandbox.lease);
    await sandbox.handle?.close().catch(report);
    await rm(sandbox.directory, removed).catch(report);
  };

  const create = async (
    lease: number,
    header: StreamHeader,
    stream: LinkStream,
  ): Promise<void> => {
    if (held.has(lease)) {
      throw new Error("That lease has a sandbox already.");
    }
    const tool = agentTools.find((name) => name === header["tool"]);
    const wanted = header["mounts"] as readonly {
      readonly sandboxPath: string;
      readonly readonly: boolean;
      readonly kind: "directory" | "file";
    }[];
    const worktree = Number(header["worktree"]);
    if (tool === undefined || wanted[worktree] === undefined) {
      throw new Error("This Runner does not know what to start.");
    }
    const sandbox: Held = {
      lease,
      directory: join(
        options.workDir,
        `lease-${String(lease)}-${randomUUID()}`,
      ),
      mounts: [],
      handle: undefined,
      turn: Promise.resolve(),
      dropped: false,
    };
    held.set(lease, sandbox);
    try {
      await makeWorkDir(options.workDir);
      await mkdir(sandbox.directory, { mode: 0o700 });
      const roots = wanted.map((_, index) =>
        join(sandbox.directory, String(index)),
      );
      const reader = recordReader(stream);
      for (;;) {
        const record = (await reader.next()) as
          Readonly<Record<string, unknown>> | undefined;
        if (record === undefined) {
          break;
        }
        const root = roots[Number(record["mount"])];
        if (root === undefined) {
          throw new Error("AI Office sent files for no mount.");
        }
        await takeEntry(root, record, reader);
      }
      const mounts = wanted.map(({ sandboxPath, readonly }, index) => ({
        hostPath: roots[index] ?? "",
        sandboxPath,
        readonly,
      }));
      for (const { hostPath, readonly } of mounts) {
        sandbox.mounts.push({
          root: hostPath,
          ...(readonly ? { readonly: true as const } : {}),
          had: readonly ? new Map() : await readTree(hostPath),
        });
      }
      const worktreePath = roots[worktree] ?? "";
      const environment = header["env"] as Record<string, string>;
      sandbox.handle = await bindMountParts(
        // What only this sandbox is given is among the mounts already.
        options.sandbox(environment, tool, []),
      ).create({
        worktreePath,
        hostRepoPath: worktreePath,
        mounts,
        env: environment,
      });
      if (sandbox.dropped) {
        throw new Error("The lease ended as its sandbox started.");
      }
      await writeRecord(stream, { worktreePath: sandbox.handle.worktreePath });
    } catch (error) {
      await drop(sandbox);
      throw error;
    }
  };

  /** Sends what changed in the writable mounts since it was last sent. */
  const sendChanges = (sandbox: Held, stream: LinkStream): Promise<void> => {
    const next = sandbox.turn
      .catch(() => undefined)
      .then(async () => {
        for (const [index, mount] of sandbox.mounts.entries()) {
          if (mount.readonly === true) {
            continue;
          }
          const tree = await readTree(mount.root, mount.had);
          await sendTree({
            stream,
            mount: index,
            root: mount.root,
            tree,
            before: mount.had,
          });
          mount.had = tree;
        }
      });
    sandbox.turn = next;
    return next;
  };

  const run = async (
    handle: SandboxHandle,
    header: StreamHeader,
    stream: LinkStream,
  ): Promise<void> => {
    let stdin: string | undefined;
    if (header["input"] === true) {
      const parts: Buffer[] = [];
      for await (const part of stream.iterator({
        destroyOnReturn: false,
      })) {
        parts.push(part as Buffer);
      }
      stdin = Buffer.concat(parts).toString();
    }
    // Lines go out in the order they came, and the result after them.
    let said: Promise<void> = Promise.resolve();
    const { cwd } = header;
    const result = await handle.exec(textIn(header, "command"), {
      ...(typeof cwd === "string" ? { cwd } : {}),
      ...(header["sudo"] === true ? { sudo: true } : {}),
      ...(stdin === undefined ? {} : { stdin }),
      ...(header["lines"] === true
        ? {
            onLine: (line: string) => {
              said = said.then(() => writeRecord(stream, { line }));
              said.catch(() => undefined);
            },
          }
        : {}),
    });
    await said;
    await writeRecord(stream, { ...result });
  };

  /** One file in or out, through a file of its own beside the mounts. */
  const copy = async (
    sandbox: Held,
    handle: SandboxHandle,
    header: StreamHeader,
    stream: LinkStream,
  ): Promise<void> => {
    const sandboxPath = textIn(header, "sandboxPath");
    const path = join(sandbox.directory, `copy-${randomUUID()}`);
    try {
      if (header.op === "copy_in") {
        const file = await open(path, "wx", 0o600);
        await pipeline(stream, file.createWriteStream(), { end: true });
        await handle.copyFileIn(path, sandboxPath);
        return;
      }
      await handle.copyFileOut(sandboxPath, path);
      const { size } = await stat(path);
      await writeRecord(stream, { size });
      for await (const chunk of createReadStream(path)) {
        await writeAll(stream, chunk as Buffer);
      }
    } finally {
      await rm(path, removed);
    }
  };

  const perform = async (
    header: StreamHeader,
    stream: LinkStream,
  ): Promise<void> => {
    const lease = Number(header["lease"]);
    if (!Number.isSafeInteger(lease)) {
      throw new Error("AI Office did not say which lease.");
    }
    if (header.op === "create") {
      await create(lease, header, stream);
      return;
    }
    const sandbox = held.get(lease);
    if (sandbox?.handle === undefined) {
      throw new Error("This Runner has no sandbox for that lease.");
    }
    switch (header.op) {
      case "exec":
        await run(sandbox.handle, header, stream);
        return;
      case "changes":
        await sendChanges(sandbox, stream);
        return;
      case "copy_in":
      case "copy_out":
        await copy(sandbox, sandbox.handle, header, stream);
        return;
      case "close":
        // Stopped first, so that nothing in it writes any more.
        await sandbox.handle.close().catch(report);
        try {
          await sendChanges(sandbox, stream);
        } finally {
          await drop(sandbox);
        }
        return;
      default:
        throw new Error("This Runner does not know how to do that.");
    }
  };

  return {
    handle(header, stream) {
      perform(header, stream)
        .then(() => writeRecord(stream, { done: true }))
        .catch((error: unknown) =>
          writeRecord(stream, { error: messageOf(error) }),
        )
        .then(
          () => {
            stream.end();
            // Whatever AI Office still sends is of no use.
            stream.resume();
          },
          () => undefined,
        );
    },
    leases: () => [...held.keys()],
    async drop(leases) {
      await Promise.all(
        leases.map(async (lease) => {
          const sandbox = held.get(lease);
          if (sandbox !== undefined) {
            await drop(sandbox);
          }
        }),
      );
    },
    async dropAll() {
      await Promise.all([...held.values()].map(drop));
    },
  };
}
