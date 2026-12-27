import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";

import {
  createBindMountSandboxProvider,
  type SandboxProvider,
} from "@ai-hero/sandcastle";

import { bindMountParts } from "./bind-mount.ts";

/**
 * A fake sandbox on a Runner, for tests. A container has its mounts where
 * AI Office says they are; a fake one is the machine itself, where those
 * paths are AI Office's own files. So its Git is pointed at the Runner's
 * copies, and what it commits is in AI Office's clone only once the Runner
 * has sent it back.
 */
export function copiedSandbox(provider: SandboxProvider): SandboxProvider {
  const inner = bindMountParts(provider);
  return createBindMountSandboxProvider({
    name: "copied",
    env: inner.env,
    create: async (given) => {
      const git = given.mounts.find(
        ({ sandboxPath }) => basename(sandboxPath) === ".git",
      )?.hostPath;
      const pointer = await readFile(join(given.worktreePath, ".git"), "utf8");
      if (git === undefined) {
        throw new Error("The clone's .git was not sent to the Runner.");
      }
      return inner.create({
        ...given,
        mounts: [],
        env: {
          ...given.env,
          GIT_DIR: join(git, "worktrees", basename(pointer.trim())),
          GIT_COMMON_DIR: git,
          GIT_WORK_TREE: given.worktreePath,
        },
      });
    },
  });
}
