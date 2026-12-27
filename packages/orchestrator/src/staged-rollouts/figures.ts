import type { RolloutSuggestion } from "@ai-office/shared";

import type {
  ErrorCount,
  ProductionWatchStore,
} from "../production-watch/store.ts";

// The figures behind a suggestion (Staged Rollouts PRD, FR-509 to FR-512),
// by plain code: how many errors Production Watch read since the flag was
// changed, against the same length of time before. No Model is asked. With
// too few of them, or with any part of that time not read, it says that it
// cannot tell, and never takes silence for good news.

/** With fewer in both lengths of time together, there are too few to tell. */
export const enoughErrors = 10;
/** Turning off is suggested from this many since, and twice as many. */
const manyErrors = 10;
const timesBefore = 2;
const hourMs = 60 * 60_000;
/** Readings are five minutes apart: more than this between two is a gap. */
const gapMs = 30 * 60_000;
/** Counts are kept for two of these. */
const longestMs = 30 * 24 * hourMs;

export interface FiguresInput {
  readonly store: Pick<ProductionWatchStore, "watch" | "counts">;
  readonly floorId: string;
  /** Whether Production Watch is on, with a token. */
  readonly watching: boolean;
  readonly stepAt: Date;
  /** How long the step lasts. */
  readonly hours: number;
  readonly now: Date;
}

/** `12 errors`, `1 error`. */
export const errorsText = (count: number): string =>
  `${count.toLocaleString("en-GB")} error${count === 1 ? "" : "s"}`;

/** `2 hours`, `35 minutes`, `3 days`. */
export const spanText = (hours: number): string => {
  const [value, unit] =
    hours >= 48
      ? [Math.round(hours / 24), "day"]
      : hours >= 1
        ? [Math.round(hours), "hour"]
        : [Math.max(Math.round(hours * 60), 1), "minute"];
  return `${String(value)} ${unit}${value === 1 ? "" : "s"}`;
};

const total = (
  counts: readonly ErrorCount[],
  what: "occurrences" | "newErrors",
): number => counts.reduce((sum, count) => sum + count[what], 0);

export async function rolloutFigures({
  store,
  floorId,
  watching,
  stepAt,
  hours,
  now,
}: FiguresInput): Promise<RolloutSuggestion> {
  const length = Math.min(
    Math.max(now.getTime() - stepAt.getTime(), 0),
    longestMs,
  );
  const start = new Date(stepAt.getTime() - length);
  const end = new Date(stepAt.getTime() + length);
  const beforeCounts = await store.counts(floorId, start, stepAt);
  const sinceCounts = await store.counts(floorId, stepAt, end);
  const before = total(beforeCounts, "occurrences");
  const since = total(sinceCounts, "occurrences");
  const newErrors = total(sinceCounts, "newErrors");
  const lasted = length / hourMs;
  const span = spanText(lasted);
  const seen = `${errorsText(before)} in the ${span} before the change, and ${since.toLocaleString("en-GB")} in the ${span} since${newErrors === 0 ? "" : `, ${newErrors.toLocaleString("en-GB")} of them seen for the first time`}.`;
  const figures = { before, since, newErrors, hours: lasted };

  /** Why the figures do not cover the whole of both, if they do not. */
  const uncovered = async (): Promise<string | undefined> => {
    if (!watching) {
      return "Production Watch is off, so no errors are read";
    }
    const watch = await store.watch(floorId);
    if (watch?.baselineAt == null || watch.readAt === null) {
      return "Production Watch has not read this Floor's errors yet";
    }
    if (watch.failures > 0 || now.getTime() - watch.readAt.getTime() > gapMs) {
      return "Production Watch cannot read this Floor's errors now";
    }
    if (watch.baselineAt > start) {
      return `Production Watch has not read errors for as long as the ${span} before the change`;
    }
    // A reading counts all since the one before it, so only a gap over one
    // of the three edges puts errors on its wrong side.
    const read = [
      watch.baselineAt,
      ...(
        await store.counts(floorId, new Date(start.getTime() - gapMs), end)
      ).map(({ at }) => at),
    ].map((at) => at.getTime());
    const missed = [start, stepAt].some((edge) => {
      const last = Math.max(...read.filter((at) => at <= edge.getTime()));
      const next = Math.min(...read.filter((at) => at > edge.getTime()));
      return length > gapMs && next - last > gapMs;
    });
    return missed
      ? "Production Watch did not read errors for some of that time"
      : undefined;
  };

  const gap = await uncovered();
  if (
    gap === undefined &&
    since >= manyErrors &&
    since >= before * timesBefore
  ) {
    return { ...figures, verdict: "turn_off", text: seen };
  }
  if (lasted < hours) {
    return {
      ...figures,
      verdict: "wait",
      text: gap === undefined ? seen : `${gap}. ${seen}`,
    };
  }
  if (gap !== undefined) {
    return {
      ...figures,
      verdict: "too_few",
      text: `AI Office cannot tell: ${gap}. It read ${seen}`,
    };
  }
  return before + since < enoughErrors
    ? {
        ...figures,
        verdict: "too_few",
        text: `AI Office cannot tell: there are too few errors to compare. ${seen}`,
      }
    : { ...figures, verdict: "widen", text: seen };
}
