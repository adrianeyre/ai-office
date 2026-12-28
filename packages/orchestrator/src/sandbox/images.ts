import type { AgentTool } from "@ai-office/shared";

// The sandbox images, one per agent tool (PRD FR-16), as `pnpm
// sandbox:build` tags them. Each tag's version changes whenever its
// Dockerfile or docker/brief does, so a server never runs sandboxes from a stale build.

/** Claude Code's image, built from docker/sandbox-claude/Dockerfile. */
export const claudeSandboxImage = "ai-office/sandbox-claude:8";

/** Codex's image, built from docker/sandbox-codex/Dockerfile. */
export const codexSandboxImage = "ai-office/sandbox-codex:8";

/** opencode's image, built from docker/sandbox-opencode/Dockerfile. */
export const opencodeSandboxImage = "ai-office/sandbox-opencode:8";

/** Each agent tool's image. */
export const sandboxImages: Readonly<Record<AgentTool, string>> = {
  "Claude Code": claudeSandboxImage,
  Codex: codexSandboxImage,
  opencode: opencodeSandboxImage,
};
