import type { GitHubApp } from "@ai-office/github";
import {
  verificationIssueTitle,
  verificationSkillName,
  verifySkillName,
  verifySkillPath,
} from "@ai-office/shared";

import type { AgentRecord } from "../agents/store.ts";
import type { FloorRecord } from "../floors/store.ts";
import { managerGitHub } from "../manager/authority.ts";
import type {
  ChatRequests,
  LibraryWorkRole,
  Say,
} from "../manager/requests.ts";
import { builtInSkillInstructions } from "../skills/built-in.ts";

// `/verification-skill` (Proofs, Plan Checks and Sweeps PRD, FR-149 to
// FR-151): the Owner runs it in the Manager chat, and plain code files one
// issue, "Add a Verification Skill", and starts it as a Batch whose coder
// writes the repository's `verify` Skill at `.agents/skills/verify/
// SKILL.md`: how to set the product up, start and stop it, sign in (the
// environment variables to set, never their values), walk its main flows
// and tell that it worked. The coder runs each step in its sandbox and
// marks those that fail.
//
// - **It updates rather than adds** when the repository has the Skill
//   already: the issue says so, and the coder edits it.
// - **No secret is pushed**: the coder flow refuses to push a `verify`
//   Skill with a line that looks like a secret (`verifySkillSecrets`).
// - **Its pull request always comes to the Owner**: a pull request that
//   changes `.agents/skills/` is never merged automatically, whatever the
//   Floor's merge policy (`owner-only.ts`).

/** One run of `/verification-skill`, from the Manager chat. */
export interface VerificationSkillRun {
  readonly floor: FloorRecord;
  readonly manager: AgentRecord;
  /** The Owner's `/verification-skill`, as kept. */
  readonly message: { readonly id: number; readonly text: string };
  readonly say: Say;
  readonly signal: AbortSignal;
}

export interface VerificationSkillOptions {
  readonly requests: Pick<ChatRequests, "batch" | "workRoles">;
  /** Reads whether the repository has a `verify` Skill already. */
  readonly github?: GitHubApp;
}

/** The library work Role that writes it: the coder's, if the Floor has it. */
export const verificationRole = (
  roles: readonly (LibraryWorkRole & { readonly agents: number })[],
): LibraryWorkRole | undefined =>
  roles.find(({ id }) => id === "coder") ??
  roles.find(({ agents }) => agents > 0) ??
  roles[0];

/** The issue's text and its acceptance criteria (FR-149, FR-150). */
export function verificationIssue(exists: boolean): {
  readonly body: string;
  readonly acceptanceCriteria: string[];
} {
  const instructions = builtInSkillInstructions(verificationSkillName) ?? "";
  return {
    body: [
      exists
        ? `The repository has a \`${verifySkillName}\` Skill at \`${verifySkillPath}\` already: update it, keeping what still holds, rather than adding another.`
        : `Add the repository's \`${verifySkillName}\` Skill at \`${verifySkillPath}\`.`,
      "",
      "Follow these instructions to write it:",
      "",
      instructions.trim(),
    ].join("\n"),
    acceptanceCriteria: [
      `\`${verifySkillPath}\` ${exists ? "is updated" : "exists"}, with a name of \`${verifySkillName}\` and a description in its frontmatter.`,
      "It says how to set the product up, start it and stop it, sign in, walk its main flows and tell that each worked.",
      "It names the environment variables to set for signing in, and never their values.",
      "Each step was run in the sandbox, and any that failed is marked as failing, with why.",
    ],
  };
}

/** Runs `/verification-skill`: files its issue and starts its Batch. */
export function createVerificationSkill(
  options: VerificationSkillOptions,
): (input: VerificationSkillRun) => Promise<void> {
  /** Whether the repository has a `verify` Skill on its default branch. */
  const exists = async (floor: FloorRecord): Promise<boolean> => {
    if (options.github === undefined) {
      return false;
    }
    try {
      const content = await managerGitHub(options.github)
        .repository(floor.repository)
        .getFileContent(verifySkillPath, floor.defaultBranch);
      return content !== undefined;
    } catch {
      return false;
    }
  };

  return async (input) => {
    const { floor, manager, message, say, signal } = input;
    const role = verificationRole(
      await options.requests.workRoles(floor.id),
    );
    if (role === undefined) {
      await say(
        "error",
        `${manager.name} filed nothing and started nothing: the Floor has no work Role to write the ${verifySkillName} Skill.`,
      );
      return;
    }
    const updating = await exists(floor);
    const issue = verificationIssue(updating);
    await options.requests.batch({
      floor,
      manager,
      message,
      say,
      signal,
      chosen: true,
      decision: {
        decision: "batch",
        message: updating
          ? `The repository has a ${verifySkillName} Skill already, so a coder updates it, running each step in a sandbox. Its pull request comes to you to merge.`
          : `A coder writes the repository's ${verifySkillName} Skill, running each step in a sandbox. Its pull request comes to you to merge.`,
        roles: [],
        issues: [
          {
            title: verificationIssueTitle,
            body: issue.body,
            acceptanceCriteria: issue.acceptanceCriteria,
            role: role.name,
            dependsOn: [],
            files: [verifySkillPath],
          },
        ],
        resolved: [{ kind: "library", role }],
      },
    });
  };
}
