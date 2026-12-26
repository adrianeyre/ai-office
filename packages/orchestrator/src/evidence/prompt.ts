import {
  evidenceWidths,
  maxEvidenceScreens,
  sandboxQaScreenshotsDirectory,
  sandboxScreenshotsDirectory,
} from "@ai-office/shared";

import { evidenceManifest } from "./collect.ts";

// What an Agent that takes screenshots is told (Seeing the change PRD,
// FR-250 to FR-253). They are for the Owner to see: they never decide
// whether the pull request passes.

const widths = evidenceWidths
  .map((width) => `${String(width)} px`)
  .join(" and ");

/**
 * The sandbox images' own browser and driver (`docker/sandbox-*`): Chromium
 * cannot make a sandbox of its own inside the container, which is one.
 */
const browser =
  'Chromium is installed, and Playwright to drive it: `const { chromium } = require("/opt/agent-tools/node_modules/playwright-core")`, then `chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox", "--disable-dev-shm-usage"] })`.';

/** The manifest's form, as the prompt shows it. */
const manifestForm: readonly string[] = [
  "{",
  '  "outcome": "captured",',
  '  "reason": "",',
  '  "images": [',
  '    { "screen": "Basket", "side": "before", "width": 1280, "file": "basket-before-1280.png" },',
  '    { "screen": "Basket", "side": "after", "width": 1280, "file": "basket-after-1280.png" }',
  "  ],",
  '  "problems": [{ "screen": "Checkout", "reason": "It needs a payment account." }]',
  "}",
];

const manifestLines: readonly string[] = [
  `Then write \`${sandboxScreenshotsDirectory}/${evidenceManifest}\`, naming every image:`,
  "",
  ...manifestForm.map((line) => `    ${line}`),
  "",
];

/** The commit the pull request's own changes came after. */
const baseIn = (since: string | null, defaultBranch: string): string =>
  since === null
    ? `\`$(git merge-base ${defaultBranch} HEAD)\``
    : `\`${since}\``;

/** QA's part: the screens the pull request changes, before and after. */
export function qaScreenshotLines(input: {
  readonly defaultBranch: string;
  /** Where the issue's own work begins on a shared branch, if it is one. */
  readonly since: string | null;
}): readonly string[] {
  const base = baseIn(input.since, input.defaultBranch);
  return [
    "",
    "## Screenshots for the Owner",
    "",
    "The Owner decides on this pull request from what you capture of the screens it changes. Do this last, once your checks are done and your tests are committed. It never decides your result: if it cannot be done, say why and report as you would have.",
    "",
    `1. From the diff since ${base}, list the screens whose look the pull request changes, or that it adds: at most ${String(maxEvidenceScreens)}, the most changed first.`,
    `2. If it changes none, take no screenshots: write the file below with \`"outcome": "no_screens"\` and no images.`,
    "3. Start the app as the repository's `verify` Skill says or, without one, as its README and scripts do. Capture the pull request's base in a second worktree outside the repository " +
      `(\`git worktree add --detach /tmp/base <commit>\`, with ${base} as the commit), and its head in this one, with the same data in both.`,
    `4. Capture each screen on the base ("before") and on the head ("after"), at ${widths} wide. A new screen has only an "after". ${browser}`,
    `5. Save the images as PNG, JPEG or WebP, under 4 MB each, directly in \`${sandboxScreenshotsDirectory}/\`. Never commit one, and show no credential or real person's data in one.`,
    "",
    ...manifestLines,
    `If the app does not start, or no screen can be reached, write \`"outcome": "failed"\`, no images, and the reason in one sentence, such as "the app didn't start: it needs a Redis server". If only some screens cannot be reached, name each in \`problems\`. Stop anything you started, and remove the second worktree (\`git worktree remove --force /tmp/base\`).`,
  ];
}

/** A screenshot of QA's the designer starts from. */
export interface GivenScreenshot {
  readonly file: string;
  readonly screen: string;
  readonly side: string;
  readonly width: number;
}

/** The designer's part: QA's screenshots, and adding its own (FR-253). */
export function designerScreenshotLines(input: {
  readonly defaultBranch: string;
  readonly since: string | null;
  readonly given: readonly GivenScreenshot[];
}): readonly string[] {
  return [
    "",
    "## The screenshots",
    "",
    ...(input.given.length === 0
      ? [
          "There are no screenshots of this pull request yet: take them as step 3 says.",
        ]
      : [
          `QA's screenshots of the screens this pull request changes are in \`${sandboxQaScreenshotsDirectory}/\`, read-only: "before" is its base and "after" its head when QA checked it. Start from them, and take only what they lack: a screen or state they miss, or one your own commits change.`,
          "",
          // Screens are named by an Agent: shown as data, a line each.
          ...input.given.map(
            ({ file, screen, side, width }) =>
              `- \`${file}\`: ${JSON.stringify(screen)}, ${side}, ${String(width)} px`,
          ),
        ]),
    "",
    `The Owner sees the screenshots you take beside QA's. Save them directly in \`${sandboxScreenshotsDirectory}/\`, never in the repository, at ${widths} wide: "before" on ${baseIn(input.since, input.defaultBranch)} and "after" on your last commit, with only an "after" for a new screen. Use QA's name for a screen you capture again. ${browser}`,
    "",
    ...manifestLines,
    `If you take none, write no file.`,
  ];
}
