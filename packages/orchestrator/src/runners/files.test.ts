import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  readTree,
  sendTree,
  takeEntry,
  UnsafeEntryError,
  type Tree,
} from "./files.ts";
import { recordReader } from "./records.ts";

let root = "";
let from = "";
let to = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "runner-files-"));
  from = join(root, "from");
  to = join(root, "to");
  await mkdir(from);
});

afterEach(() => rm(root, { recursive: true, force: true }));

/** Sends `from` to `to`, whole or what changed since `before`. */
async function send(before?: Tree): Promise<{ tree: Tree; bytes: number }> {
  const stream = new PassThrough();
  const tree = await readTree(from, before);
  const sending = sendTree({
    stream,
    mount: 0,
    root: from,
    tree,
    ...(before === undefined ? {} : { before }),
  }).finally(() => stream.end());
  const reader = recordReader(stream);
  for (;;) {
    const record = (await reader.next()) as Record<string, unknown> | undefined;
    if (record === undefined) {
      break;
    }
    await takeEntry(to, record, reader);
  }
  return { tree, bytes: await sending };
}

const take = (record: Record<string, unknown>, content = "") => {
  const stream = new PassThrough();
  stream.end(content);
  return takeEntry(to, record, recordReader(stream));
};

const file = (path: string, size = 0) => ({
  path,
  type: "file",
  mode: 0o644,
  size,
  mtimeMs: 0,
});

describe("a mount's files, sent to a Runner and back", () => {
  it("arrive as they were: folders, modes, links and what is in them", async () => {
    await mkdir(join(from, "src/deep"), { recursive: true });
    await writeFile(join(from, "src/deep/run.sh"), "#!/bin/sh\n");
    await chmod(join(from, "src/deep/run.sh"), 0o755);
    await writeFile(join(from, "large"), Buffer.alloc(700_000, 7));
    await symlink("src/deep", join(from, "link"));
    await send();
    expect(await readFile(join(to, "src/deep/run.sh"), "utf8")).toBe(
      "#!/bin/sh\n",
    );
    expect((await lstat(join(to, "src/deep/run.sh"))).mode & 0o777).toBe(0o755);
    expect(await readFile(join(to, "large"))).toEqual(Buffer.alloc(700_000, 7));
    expect(await readlink(join(to, "link"))).toBe("src/deep");
  });

  it("send only what changed the second time, what has gone and what turned into something else included", async () => {
    await writeFile(join(from, "same"), "0123456789");
    await writeFile(join(from, "changed"), "one");
    await writeFile(join(from, "gone"), "x");
    await mkdir(join(from, "folder"));
    await writeFile(join(from, "folder/in"), "x");
    const { tree } = await send();
    await writeFile(join(from, "changed"), "three");
    await rm(join(from, "gone"));
    await rm(join(from, "folder"), { recursive: true });
    await writeFile(join(from, "folder"), "now a file");
    // Installed packages are the sandbox's own.
    await mkdir(join(from, "node_modules/left-pad"), { recursive: true });
    const { bytes } = await send(tree);
    expect(bytes).toBe("three".length + "now a file".length);
    expect(await readFile(join(to, "changed"), "utf8")).toBe("three");
    expect(await readFile(join(to, "folder"), "utf8")).toBe("now a file");
    expect(await readFile(join(to, "same"), "utf8")).toBe("0123456789");
    await expect(lstat(join(to, "gone"))).rejects.toThrow("ENOENT");
    await expect(lstat(join(to, "node_modules"))).rejects.toThrow("ENOENT");
  });

  it("are refused when a path leads out of the mount", async () => {
    await mkdir(to);
    await writeFile(join(root, "secret"), "kept");
    for (const path of [
      "../secret",
      "/etc/passwd",
      "a/../../secret",
      "a//b",
      "./a",
      "a\0b",
      7,
    ]) {
      await expect(take({ ...file("x"), path }), String(path)).rejects.toThrow(
        UnsafeEntryError,
      );
      await expect(take({ removed: [path] }), String(path)).rejects.toThrow(
        UnsafeEntryError,
      );
    }
    expect(await readFile(join(root, "secret"), "utf8")).toBe("kept");
  });

  it("are refused when a path goes through a link, which is replaced and never followed", async () => {
    await mkdir(to);
    await mkdir(join(root, "outside"));
    await writeFile(join(root, "outside/file"), "kept");
    await symlink(join(root, "outside"), join(to, "way-out"));
    await symlink(join(root, "outside/file"), join(to, "to-file"));
    await expect(take(file("way-out/file", 3), "bad")).rejects.toThrow(
      "leads through a link",
    );
    await expect(take({ removed: ["way-out/file"] })).rejects.toThrow(
      "leads through a link",
    );
    await take(file("to-file", 3), "new");
    expect(await readFile(join(root, "outside/file"), "utf8")).toBe("kept");
    expect((await lstat(join(to, "to-file"))).isFile()).toBe(true);
  });

  it("are never read through a link the Agent put in their way", async () => {
    await writeFile(join(root, "secret"), "the machine's own");
    await writeFile(join(from, "file"), "work");
    const tree = await readTree(from);
    await rm(join(from, "file"));
    await symlink(join(root, "secret"), join(from, "file"));
    const stream = new PassThrough();
    stream.resume();
    await expect(
      sendTree({ stream, mount: 0, root: from, tree }),
    ).rejects.toThrow();
  });
});
