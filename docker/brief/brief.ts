// `brief`, in every sandbox image (Brief Output PRD, FR-778 to FR-784; ADR
// 0045): runs a command once, as it is, and prints its Brief Output, with
// the whole of it in a file.
//
//   brief -c 'pnpm lint && pnpm test'    as `bash -c` runs it
//   brief pnpm test                      one command and its arguments
//
// Its exit code, or the signal that ends it, is the command's own. Whatever
// goes wrong in shortening, the output is printed as it is.
import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, writeSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";

import { shorten } from "./shorten.ts";

/** The most of an output that is kept: its start, and its very end. */
export const mostKept = 50 * 1024 * 1024;
const endKept = 1024 * 1024;

/**
 * Where the whole output goes: never $TMPDIR, which may be in the clone. A
 * new directory with a name nobody can guess, that only its user may open,
 * so nothing (a link, say) can be put there first.
 */
const directory = "/tmp/brief-";

/** How long the command has to end after a signal before its output is shown. */
const afterSignalMs = 1_000;
/** How long what a command left running may still hold its output open. */
const afterExitMs = 2_000;

const signals = ["SIGHUP", "SIGINT", "SIGQUIT", "SIGTERM"] as const;

/** Keeps the output, in memory and in its file. */
export function createKeeper(most = mostKept, end = endKept) {
  const start: Buffer[] = [];
  let startSize = 0;
  let last: Buffer = Buffer.alloc(0);
  let dropped = 0;
  let folder: string | undefined;
  let file: number | undefined;
  const lose = () => {
    // No file, or part of one: nothing is left out of what is printed.
    if (file !== undefined) {
      try {
        closeSync(file);
      } catch {
        // It is given up either way.
      }
      file = undefined;
    }
    remove();
  };
  const remove = () => {
    if (folder !== undefined) {
      try {
        rmSync(folder, { recursive: true, force: true });
      } catch {
        // It goes with the sandbox.
      }
      folder = undefined;
    }
  };
  const write = (chunk: Buffer) => {
    if (file === undefined) {
      return;
    }
    try {
      for (let at = 0; at < chunk.length;) {
        at += writeSync(file, chunk, at);
      }
    } catch {
      lose();
    }
  };
  try {
    folder = mkdtempSync(directory);
    file = openSync(join(folder, "output.txt"), "wx", 0o600);
  } catch {
    lose();
  }
  const cutNote = (): string =>
    `\n[brief: ${dropped.toLocaleString("en-GB")} bytes are left out here, and not kept: the output is over ${String(Math.round(most / 1024 / 1024))} MB]\n`;
  return {
    add(chunk: Buffer): void {
      const room = Math.max(0, most - end - startSize);
      const early = chunk.subarray(0, room);
      if (early.length > 0) {
        start.push(early);
        startSize += early.length;
        write(early);
      }
      const late = chunk.subarray(room);
      if (late.length > 0) {
        const both = Buffer.concat([last, late]);
        dropped += Math.max(0, both.length - end);
        last = both.subarray(Math.max(0, both.length - end));
      }
    },
    /** All that is kept; its file is then whole. */
    finish(): Buffer {
      const rest =
        dropped > 0 ? Buffer.concat([Buffer.from(cutNote()), last]) : last;
      write(rest);
      return Buffer.concat([...start, rest]);
    },
    /** The whole output's file; undefined when there is none. */
    path: (): string | undefined =>
      file === undefined || folder === undefined
        ? undefined
        : join(folder, "output.txt"),
    remove,
  };
}

export type Shorten = typeof shorten;

/** What is printed for an output: as it is, when it cannot be shortened. */
export function printed(
  output: Buffer,
  file: string | undefined,
  using: Shorten = shorten,
): { readonly text: Buffer | string; readonly shortened: boolean } {
  if (file !== undefined) {
    try {
      const brief = using(output.toString("utf8"), file);
      if (brief !== undefined && brief.length < output.length) {
        return { text: brief, shortened: true };
      }
    } catch {
      // As it is, then.
    }
  }
  return { text: output, shortened: false };
}

/** The command's environment: ours, with its own NODE_OPTIONS put back. */
function environment(): NodeJS.ProcessEnv {
  const { BRIEF_NODE_OPTIONS: options, ...env } = process.env;
  return options === undefined ? env : { ...env, NODE_OPTIONS: options };
}

function main(args: readonly string[]): void {
  const command =
    args[0] === "-c" && args.length === 2 ? ["bash", ...args] : args;
  if (command.length === 0 || command[0] === "-c") {
    console.error(
      "Usage: brief -c '<command>', or brief <command> [arguments]",
    );
    process.exitCode = 2;
    return;
  }
  const keeper = createKeeper();
  // The reader may go before it has read it all, as `head` does.
  process.stdout.on("error", () => undefined);
  let shown: Promise<void> | undefined;
  const show = (): Promise<void> =>
    (shown ??= new Promise((resolve) => {
      const output = keeper.finish();
      const { text, shortened } = printed(output, keeper.path());
      if (!shortened) {
        keeper.remove();
      }
      process.stdout.write(text, () => {
        resolve();
      });
    }));

  // Both streams on one pipe, so that their lines stay in order. The shell
  // becomes the command: it is the one process signalled.
  const child = spawn("/bin/sh", ["-c", 'exec "$@" 2>&1', "sh", ...command], {
    stdio: ["inherit", "pipe", "inherit"],
    env: environment(),
  });
  child.stdout.on("data", (chunk: Buffer) => {
    if (shown === undefined) {
      keeper.add(chunk);
    }
  });
  const forward = (signal: NodeJS.Signals) => {
    child.kill(signal);
    // Whoever stopped it may not wait for it to end.
    setTimeout(() => void show(), afterSignalMs).unref();
  };
  for (const signal of signals) {
    process.on(signal, forward);
  }
  let ending = false;
  const end = (code: number | null, signal: NodeJS.Signals | null) => {
    if (ending) {
      return;
    }
    ending = true;
    void show().then(() => {
      if (signal === null) {
        process.exit(code ?? 1);
      }
      for (const each of signals) {
        process.removeListener(each, forward);
      }
      process.kill(process.pid, signal);
      // Node outlives some signals: the code a shell would give, then.
      setTimeout(
        () => process.exit(128 + constants.signals[signal]),
        afterSignalMs,
      );
    });
  };
  child.on("error", (error) => {
    console.error(`brief: the command could not be started: ${error.message}`);
    process.exit(126);
  });
  child.on("exit", (code, signal) => {
    // What it left running may hold its output open for ever.
    setTimeout(() => {
      end(code, signal);
    }, afterExitMs);
  });
  // Once all of its output has come.
  child.on("close", end);
}

if (import.meta.main) {
  main(process.argv.slice(2));
}
