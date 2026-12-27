import {
  rolloutActions,
  type NewNotice,
  type RolloutSuggestion,
} from "@ai-office/shared";

import { clip } from "../merge-watch/words.ts";
import type { RolloutRecord } from "./store.ts";

// What Staged Rollouts say (their PRD, FR-508 to FR-512, FR-516). A
// suggestion says what happened after the change, never that the flag
// caused it. A flag's name has only letters, digits and `. _ ~ -`.

export const notTheCause =
  "These are all of the product's errors: they do not show that this flag caused them.";

/** What the issue's text ends with, so a restart finds it again. */
export const removalMarker = (id: string): string =>
  `<!-- ai-office:flag-removal:${id} -->`;

export const suggestionNotice = (
  floor: { readonly id: string; readonly name: string },
  { flag, percent }: Pick<RolloutRecord, "flag" | "percent">,
  next: number | null,
  { verdict, text }: RolloutSuggestion,
): NewNotice => {
  const widen =
    next === null
      ? []
      : [
          {
            id: rolloutActions.widen,
            label: next === 100 ? "Widen to 100%" : `Widen to ${String(next)}%`,
          },
        ];
  const turnOff = { id: rolloutActions.turnOff, label: "Turn off" };
  const at = `${flag} at ${String(percent)}%`;
  const title = {
    turn_off: `turn ${flag} off? Errors rose since it went to ${String(percent)}%`,
    widen: `widen ${flag} to ${String(next ?? 100)}%?`,
    too_few: `AI Office cannot tell how ${at} is doing`,
    wait: at,
  }[verdict];
  return {
    kind: "action",
    title: clip(`${floor.name}: ${title}`, 200),
    floorId: floor.id,
    details: `${text}\n\n${notTheCause} The flag changes only when you choose it.`,
    actions: verdict === "turn_off" ? [turnOff, ...widen] : [...widen, turnOff],
  };
};

export const removalBody = ({
  id,
  flag,
  issue,
}: Pick<RolloutRecord, "id" | "flag" | "issue">): string =>
  [
    `The flag \`${flag}\` is on for everybody in production, so the code no longer needs to ask for it.`,
    "",
    "- Keep the code that runs with the flag on, and take out the code that runs with it off, with its tests.",
    `- Take every mention of \`${flag}\` out of the code.`,
    "- Once that is live, archive the flag in Unleash. AI Office does not.",
    "",
    ...(issue === null ? [] : [`It was put in for #${String(issue)}.`, ""]),
    "If the flag has been turned off again since, close this. To have an Agent do it, label it `ai-office`.",
    "",
    removalMarker(id),
  ].join("\n");

/** What the coder is told of the flag its work goes behind (FR-508). */
export const flagLines = (flag: string): string[] => [
  "",
  "## The flag this work goes behind",
  "",
  `The Owner releases this change a few people at a time, with the Unleash flag \`${flag}\`.`,
  "",
  `- Put everything the change does for people behind \`${flag}\`, by that exact name. With it off, the product works just as before.`,
  "- Ask for the flag the way the repository already does. If it uses no Unleash SDK yet, add the official one for its language, with the address and token read from the environment.",
  "- When Unleash cannot be asked, take the flag as off.",
  "- Test both: with the flag on, and with it off.",
  "- You are given no address and no token of Unleash, and need none. Never change the flag.",
];
