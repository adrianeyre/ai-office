import type { SkillSourceChecks } from "@ai-office/shared";

import { createRounds } from "../rounds.ts";
import type { SkillLibrary } from "./skills.ts";

// The daily look at the source of each Skill imported from Git (Skill
// history PRD, FR-319). It rounds every hour and reads only the sources
// not checked for a day, so a restart does not read them all again. It
// records what they hold, and changes no Skill.

const hourMs = 60 * 60 * 1000;
const dayMs = 24 * hourMs;

export interface SkillSourceChecker {
  start(): void;
  /** Stops, cutting short any source being read. */
  stop(): Promise<void>;
}

export function createSkillSourceChecker(options: {
  readonly library: Pick<SkillLibrary, "checkSources">;
  /** Told of each round that read a source. */
  readonly onChecked?: (checks: SkillSourceChecks) => void;
  readonly onError: (error: unknown) => void;
  readonly now?: () => Date;
  /** How long between rounds: an hour, unless a test asks. */
  readonly intervalMs?: number;
}): SkillSourceChecker {
  const now = options.now ?? (() => new Date());
  const stopping = new AbortController();
  const rounds = createRounds({
    async run() {
      try {
        const checks = await options.library.checkSources({
          before: new Date(now().getTime() - dayMs),
          signal: stopping.signal,
        });
        if (checks.checked > 0) {
          options.onChecked?.(checks);
        }
      } catch (error) {
        options.onError(error);
      }
    },
    intervalMs: () => Promise.resolve(options.intervalMs ?? hourMs),
  });
  return {
    start: () => {
      rounds.start({ now: true });
    },
    async stop() {
      stopping.abort();
      await rounds.stop();
    },
  };
}
