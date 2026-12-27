import { AsyncLocalStorage } from "node:async_hooks";

import { bySystem } from "./config-change.ts";
import type { ChangedBy } from "./schema.ts";

// Who is changing settings now (PRD FR-179), for the `by` of each
// `config.changed` event published meanwhile that does not name its own.
// The server sets it for each request from its session (the Owner
// password's label, or the API key's name). Anything else is `system`. A
// publisher that knows better names its `by` itself: the Manager pausing
// an Agent names `manager`, and an automatic change (which may run in a
// request's wake) names `system`.

/** Who it is, or how to find out: looked up only when a change is made. */
export type ChangedBySource =
  ChangedBy | (() => Promise<ChangedBy | undefined> | ChangedBy | undefined);

const storage = new AsyncLocalStorage<ChangedBySource>();

/** Runs `work` as changes made by `by`, including what it starts. */
export const changedBy = <Result>(
  by: ChangedBySource,
  work: () => Result,
): Result => storage.run(by, work);

/**
 * Who is changing settings now, read when called and looked up when
 * awaited: `system` outside any `changedBy`, or when the look-up fails.
 */
export function currentChangedBy(): () => Promise<ChangedBy> {
  const source = storage.getStore();
  return async () => {
    try {
      const by = typeof source === "function" ? await source() : source;
      return by ?? bySystem;
    } catch {
      return bySystem;
    }
  };
}

const putBacks = new AsyncLocalStorage<number>();

/**
 * Runs `work` as putting back the event `eventId` (Undo a settings change
 * PRD, FR-220): each `config.changed` it publishes names that event.
 */
export const puttingBack = <Result>(
  eventId: number,
  work: () => Result,
): Result => putBacks.run(eventId, work);

/** The event being put back now, read when called; undefined for none. */
export const currentPutBack = (): number | undefined => putBacks.getStore();
