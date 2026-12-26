import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  sandboxQaScreenshotsDirectory,
  sandboxScreenshotsDirectory,
} from "@ai-office/shared";

import type { SandboxMount } from "./skills.ts";

// Screenshots in and out of sandboxes (Seeing the change PRD, FR-253,
// FR-254): an Agent that takes them saves them in a folder of its own beside
// the clone (never in it, so they cannot be committed), the one mount
// besides the clone it may write to; and a designer has QA's, read-only.

/** The mount the Agent saves its screenshots in. */
export const screenshotsMount = (hostPath: string): SandboxMount => ({
  hostPath,
  sandboxPath: sandboxScreenshotsDirectory,
  readonly: false,
});

/** The mount that gives a designer the screenshots written to `hostPath`. */
export const qaScreenshotsMount = (hostPath: string): SandboxMount => ({
  hostPath,
  sandboxPath: sandboxQaScreenshotsDirectory,
  readonly: true,
});

/** Writes each screenshot to `into`, read-only. */
export async function writeScreenshots(
  into: string,
  files: readonly { readonly file: string; readonly content: Buffer }[],
): Promise<void> {
  await mkdir(into, { recursive: true });
  for (const { file, content } of files) {
    const target = join(into, file);
    await writeFile(target, content, { flag: "wx" });
    await chmod(target, 0o444);
  }
}
