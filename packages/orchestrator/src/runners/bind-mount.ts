import type { SandboxProvider } from "@ai-hero/sandcastle";

import type { SandboxMount } from "../sandbox/skills.ts";

/** What Sandcastle asks a bind-mount provider to start a sandbox with. */
export interface CreateSandbox {
  readonly worktreePath: string;
  readonly hostRepoPath: string;
  readonly mounts: SandboxMount[];
  readonly env: Record<string, string>;
}

export interface ExecOptions {
  readonly onLine?: (line: string) => void;
  readonly cwd?: string;
  readonly sudo?: boolean;
  readonly stdin?: string;
}

/** A running sandbox, as Sandcastle uses one. */
export interface SandboxHandle {
  readonly worktreePath: string;
  exec(
    command: string,
    options?: ExecOptions,
  ): Promise<{
    readonly stdout: string;
    readonly stderr: string;
    readonly exitCode: number;
  }>;
  copyFileIn(hostPath: string, sandboxPath: string): Promise<void>;
  copyFileOut(sandboxPath: string, hostPath: string): Promise<void>;
  close(): Promise<void>;
}

/** What Sandcastle's bind-mount providers are at run time. */
export interface BindMountParts {
  readonly env: Record<string, string>;
  readonly sandboxHomedir?: string;
  create(options: CreateSandbox): Promise<SandboxHandle>;
}

/** Takes a bind-mount provider, such as `dockerProvider`'s, apart. */
export function bindMountParts(provider: SandboxProvider): BindMountParts {
  const inner = provider as unknown as BindMountParts & {
    readonly tag?: string;
    readonly name: string;
  };
  if (inner.tag !== "bind-mount") {
    throw new Error(
      `Runners start bind-mount sandboxes such as Docker's, not ${inner.name}.`,
    );
  }
  return inner;
}
