import { spawn } from "node:child_process";

import { gitEnvironment, runGit } from "../git/command.ts";

// What the Code Map reads of a commit (ADR 0035): its objects, straight
// from a bare clone. No file is checked out, so no link is followed, and
// nothing the repository names is run (`gitEnvironment`).

export interface TreeFile {
  readonly path: string;
  /** Git's hash of its content. */
  readonly blob: string;
  readonly size: number;
}

/** The regular files of `commit`: no links and no submodules. */
export async function treeOf(
  clone: string,
  commit: string,
  signal: AbortSignal,
): Promise<TreeFile[]> {
  const listed = await runGit(
    "list the commit's files",
    ["ls-tree", "-r", "-z", "-l", "--full-tree", commit],
    { cwd: clone, signal },
  );
  return listed.split("\0").flatMap((entry) => {
    const [, mode = "", blob = "", size = "", path = ""] =
      /^(\d+) blob ([0-9a-f]+) +(\d+)\t([\s\S]+)$/.exec(entry) ?? [];
    return mode.startsWith("100") ? [{ path, blob, size: Number(size) }] : [];
  });
}

/** Each of `blobs`' text, in order, read as it is asked for. */
export async function* blobTexts(
  clone: string,
  blobs: readonly string[],
  signal: AbortSignal,
): AsyncGenerator<{ readonly blob: string; readonly text: string }> {
  if (blobs.length === 0) {
    return;
  }
  const env = await gitEnvironment("read the commit's files", {
    cwd: clone,
    signal,
  });
  const child = spawn("git", ["cat-file", "--batch"], {
    cwd: clone,
    env,
    signal,
    stdio: ["pipe", "pipe", "ignore"],
  });
  // Stopped, or gone: reading its output ends, and says so below.
  let failed: Error | undefined;
  child.on("error", (error) => {
    failed = error;
  });
  child.stdin.on("error", () => undefined);
  child.stdin.end(blobs.map((blob) => `${blob}\n`).join(""));
  try {
    let next = 0;
    let parts: Buffer[] = [];
    let length = 0;
    /** What is still to come of the blob being read, its header read. */
    let size: number | undefined;
    for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
      parts.push(chunk);
      length += chunk.length;
      for (;;) {
        if (size === undefined) {
          const held = Buffer.concat(parts);
          const end = held.indexOf(10);
          if (end === -1) {
            parts = [held];
            break;
          }
          const header = held.subarray(0, end).toString("latin1");
          const given = /^[0-9a-f]+ blob (\d+)$/.exec(header)?.[1];
          if (given === undefined) {
            throw new Error("Git could not read one of the commit's files");
          }
          size = Number(given);
          parts = [held.subarray(end + 1)];
          length = held.length - end - 1;
        }
        // Its content, then a newline of Git's own.
        if (length < size + 1) {
          break;
        }
        const held = Buffer.concat(parts);
        const text = held.subarray(0, size).toString("utf8");
        parts = [held.subarray(size + 1)];
        length = held.length - size - 1;
        size = undefined;
        yield { blob: blobs[next] ?? "", text };
        next += 1;
      }
    }
    signal.throwIfAborted();
    if (next < blobs.length) {
      throw failed ?? new Error("Git stopped before it read every file");
    }
  } finally {
    child.kill("SIGKILL");
  }
}
