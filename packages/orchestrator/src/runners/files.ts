import { constants, type BigIntStats } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  readlink,
  realpath,
  rm,
  symlink,
  unlink,
  utimes,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Writable } from "node:stream";

import { writeAll, writeRecord, type RecordReader } from "./records.ts";

// A sandbox's mounts on a Runner (Remote sandbox runners PRD, FR-677): sent
// there whole before it starts, and what changed fetched back as each
// command ends and as it stops. So the clone on AI Office's own machine is
// as a sandbox there would have left it, and everything after (reading the
// commits, pushing them) is as it always was.
//
// What comes back was written by an Agent, on a machine that may be in
// other hands, so nothing about a path is taken on trust: each is made of
// plain names, and no part of it above the last may be a symbolic link.
// The Runner takes the same care reading, so that an Agent cannot have it
// send a file of the Runner's own.

/** The most that may change in one sandbox between two fetches. */
export const maxChangedBytes = 4 * 1024 * 1024 * 1024;

/** Something in a mount: never a device, a socket or a pipe. */
type Entry =
  | { readonly type: "directory"; readonly mode: number }
  | { readonly type: "link"; readonly target: string }
  | {
      readonly type: "file";
      readonly mode: number;
      readonly size: number;
      readonly mtimeMs: number;
      /** What tells a file that changed from one that did not. */
      readonly mark: string;
    };

/** A mount's entries by path, parents before what is in them. */
export type Tree = ReadonlyMap<string, Entry>;

const isMissing = (error: unknown): boolean =>
  ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

const entryOf = async (
  path: string,
  found: BigIntStats,
): Promise<Entry | undefined> => {
  const mode = Number(found.mode & 0o777n);
  if (found.isDirectory()) {
    return { type: "directory", mode };
  }
  if (found.isSymbolicLink()) {
    return { type: "link", target: await readlink(path) };
  }
  return found.isFile()
    ? {
        type: "file",
        mode,
        size: Number(found.size),
        mtimeMs: Number(found.mtimeNs) / 1e6,
        mark: [found.ino, found.size, found.mtimeNs, found.ctimeNs].join(":"),
      }
    : undefined;
};

/**
 * What is at `root`, a directory or one file (whose path is ""). Installed
 * packages (`node_modules`) that were not there `before` are left out: they
 * are no Agent's work, and are many.
 */
export async function readTree(root: string, before?: Tree): Promise<Tree> {
  const tree = new Map<string, Entry>();
  /** Reads one path into the tree; whether it is a directory. */
  const read = async (relative: string): Promise<boolean> => {
    const path = relative === "" ? root : join(root, relative);
    try {
      const entry = await entryOf(path, await lstat(path, { bigint: true }));
      if (entry !== undefined) {
        tree.set(relative, entry);
      }
      return entry?.type === "directory";
    } catch (error) {
      if (relative.includes("\uFFFD")) {
        throw new Error(`A file's name is not UTF-8: ${relative}`, {
          cause: error,
        });
      }
      if (isMissing(error)) {
        // Gone since it was listed.
        return false;
      }
      throw error;
    }
  };
  const directories = (await read("")) ? [""] : [];
  for (const directory of directories) {
    const names = await readdir(
      directory === "" ? root : join(root, directory),
    ).catch((error: unknown) => {
      if (isMissing(error)) {
        return [];
      }
      throw error;
    });
    const children = names
      .map((name) => (directory === "" ? name : `${directory}/${name}`))
      .filter(
        (child, index) =>
          names[index] !== "node_modules" ||
          before === undefined ||
          before.has(child),
      );
    const found = await Promise.all(children.map(read));
    // Walked as the list grows: what is in each comes after it.
    directories.push(...children.filter((_, index) => found[index]));
  }
  return tree;
}

const same = (a: Entry, b: Entry | undefined): boolean =>
  a.type === b?.type &&
  (a.type === "link"
    ? a.target === (b as typeof a).target
    : a.mode === (b as typeof a).mode &&
      (a.type !== "file" || a.mark === (b as typeof a).mark));

/** Opens a file inside `root`, and nothing a link would lead to outside. */
async function openInside(root: string, relative: string) {
  const file = await open(
    relative === "" ? root : join(root, relative),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    if (process.platform === "linux") {
      const opened = await readlink(`/proc/self/fd/${String(file.fd)}`);
      const real = await realpath(root);
      if (opened !== (relative === "" ? real : join(real, relative))) {
        throw new Error(`${relative} was moved as it was read.`);
      }
    }
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

/** Where the records of one mount go, and how many bytes they may take. */
export interface SendTree {
  readonly stream: Writable;
  readonly mount: number;
  readonly root: string;
  readonly tree: Tree;
  /** Send only what differs from it, and what has gone since. */
  readonly before?: Tree;
  readonly maxBytes?: number;
}

/** Sends a mount, or what changed in it; how many bytes of files it sent. */
export async function sendTree(options: SendTree): Promise<number> {
  const { stream, mount, root, tree, before } = options;
  const limit = options.maxBytes ?? maxChangedBytes;
  const removed =
    before === undefined
      ? []
      : [...before.keys()].filter((path) => !tree.has(path)).reverse();
  for (let at = 0; at < removed.length; at += 1000) {
    await writeRecord(stream, { mount, removed: removed.slice(at, at + 1000) });
  }
  let sent = 0;
  for (const [path, entry] of tree) {
    if (before !== undefined && same(entry, before.get(path))) {
      continue;
    }
    if (entry.type !== "file") {
      await writeRecord(stream, { mount, path, ...entry });
      continue;
    }
    let file;
    try {
      file = await openInside(root, path);
    } catch (error) {
      if (isMissing(error)) {
        continue;
      }
      throw error;
    }
    try {
      // As long as it is now: it may have been written to since.
      const { size } = await file.stat();
      sent += size;
      if (sent > limit) {
        throw new Error(
          `More than ${String(Math.floor(limit / 1024 / 1024))} MB changed in the sandbox at once, which is more than a Runner sends back.`,
        );
      }
      const { mode, mtimeMs } = entry;
      await writeRecord(stream, {
        mount,
        path,
        type: "file",
        mode,
        size,
        mtimeMs,
      });
      let left = size;
      while (left > 0) {
        const { bytesRead, buffer } = await file.read(
          Buffer.alloc(Math.min(256 * 1024, left)),
        );
        if (bytesRead === 0) {
          throw new Error(`${path} was cut short as it was read.`);
        }
        left -= bytesRead;
        await writeAll(stream, buffer.subarray(0, bytesRead));
      }
    } finally {
      await file.close();
    }
  }
  return sent;
}

/** Why a path or an entry from the other end is not taken. */
export class UnsafeEntryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeEntryError";
  }
}

const numberIn = (value: unknown, most: number): number => {
  if (typeof value !== "number" || !(value >= 0) || value > most) {
    throw new UnsafeEntryError("An entry's figures make no sense.");
  }
  return value;
};

/**
 * Where `relative` is under `root`, once it is made of plain names and
 * every directory above it is one, never a link. Undefined when a part of
 * the way is not there.
 */
async function placeIn(
  root: string,
  relative: unknown,
): Promise<string | undefined> {
  if (typeof relative !== "string" || relative.includes("\0")) {
    throw new UnsafeEntryError("An entry has no path.");
  }
  if (relative === "") {
    return root;
  }
  const names = relative.split("/");
  if (names.some((name) => name === "" || name === "." || name === "..")) {
    throw new UnsafeEntryError(`A path leads elsewhere: ${relative}`);
  }
  let at = root;
  for (const name of names.slice(0, -1)) {
    at = join(at, name);
    const found = await lstat(at).catch((error: unknown) => {
      if (isMissing(error)) {
        return undefined;
      }
      throw error;
    });
    if (found === undefined) {
      return undefined;
    }
    if (!found.isDirectory()) {
      throw new UnsafeEntryError(`A path leads through a link: ${relative}`);
    }
  }
  return join(at, names.at(-1) ?? "");
}

/** Takes one record `sendTree` wrote into the mount at `root`. */
export async function takeEntry(
  root: string,
  record: Readonly<Record<string, unknown>>,
  reader: RecordReader,
): Promise<void> {
  const { removed, type } = record;
  if (Array.isArray(removed)) {
    for (const relative of removed) {
      const path = await placeIn(root, relative);
      if (path !== undefined && path !== root) {
        await rm(path, { recursive: true, force: true });
      }
    }
    return;
  }
  const path = await placeIn(root, record["path"]);
  if (path === undefined) {
    throw new UnsafeEntryError("An entry's directory was never sent.");
  }
  const found = await lstat(path).catch(() => undefined);
  if (type === "directory") {
    const mode = numberIn(record["mode"], 0o777);
    if (found !== undefined && !found.isDirectory()) {
      await unlink(path);
    }
    if (found?.isDirectory() !== true) {
      await mkdir(path, { recursive: path === root });
    }
    // Never so closed that what is in it cannot be written or removed.
    await chmod(path, mode | 0o700);
    return;
  }
  if (found?.isDirectory() === true) {
    if (path === root) {
      throw new UnsafeEntryError("A mount cannot turn into a file.");
    }
    await rm(path, { recursive: true, force: true });
  } else if (found !== undefined) {
    await unlink(path);
  }
  if (type === "link") {
    const { target } = record;
    if (typeof target !== "string" || path === root) {
      throw new UnsafeEntryError("A link says nothing of where it leads.");
    }
    await symlink(target, path);
    return;
  }
  if (type !== "file") {
    throw new UnsafeEntryError("An entry is of no known kind.");
  }
  const mode = numberIn(record["mode"], 0o777);
  const size = numberIn(record["size"], maxChangedBytes);
  const mtime = numberIn(record["mtimeMs"], 8.64e15) / 1000;
  if (path === root) {
    await mkdir(dirname(root), { recursive: true });
  }
  // `wx`: never through a link somebody left there meanwhile.
  const file = await open(path, "wx", 0o600);
  try {
    for await (const chunk of reader.content(size)) {
      await file.writeFile(chunk);
    }
    await file.chmod(mode);
  } finally {
    await file.close();
  }
  await utimes(path, mtime, mtime);
}
