import { spawn } from "node:child_process";

import type { createSandbox } from "@ai-hero/sandcastle";

import { gitIn } from "./git-backed-github.ts";
import type { ThrowawayCopiesOptions } from "./throwaway.ts";

// For tests: a throwaway copy's "sandbox" that is the host itself. Its
// commands run with `sh` in the copy, so what a test measures is real.

/** Every command run in any copy, and the options that make such copies. */
export function hostSandbox(): Pick<
  ThrowawayCopiesOptions,
  "sandbox" | "createSandbox"
> & { readonly commands: string[]; readonly environments: unknown[] } {
  const commands: string[] = [];
  const environments: unknown[] = [];
  return {
    commands,
    environments,
    // A bind-mount provider in name only: nothing runs in it.
    sandbox: (environment) => {
      environments.push(environment);
      return {
        tag: "bind-mount",
        name: "host",
        env: {},
        create: () => Promise.reject(new Error("unused")),
      } as never;
    },
    createSandbox: (async (options: { cwd: string; branch: string }) => {
      await gitIn(options.cwd, "checkout", "--quiet", "-b", options.branch);
      return {
        branch: options.branch,
        worktreePath: options.cwd,
        exec: (command: string, given: { stdin?: string } = {}) => {
          commands.push(command);
          return new Promise((resolve, reject) => {
            const child = spawn("sh", ["-c", command], { cwd: options.cwd });
            let stdout = "";
            let stderr = "";
            child.stdout.on("data", (text) => (stdout += String(text)));
            child.stderr.on("data", (text) => (stderr += String(text)));
            child.on("error", reject);
            child.on("close", (exitCode) => {
              resolve({ stdout, stderr, exitCode: exitCode ?? 1 });
            });
            child.stdin.on("error", () => undefined);
            child.stdin.end(given.stdin ?? "");
          });
        },
        close: () => Promise.resolve({}),
      };
    }) as unknown as typeof createSandbox,
  };
}
