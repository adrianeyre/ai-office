import type { SandboxRun } from "../sandbox/runner.ts";

// Handing over work under way (Issues page PRD, FR-810): the Owner gives an
// issue that one Agent is working on to another. The first Agent's session
// is stopped, what it did is committed and pushed, and only then is the
// Owner's choice kept: the work goes back in the queue, and the second
// Agent goes on from there on the same branch. When the work cannot be
// saved nothing changes: the choice is not kept, the first Agent carries on
// in the same clone, and the Owner is told why. It is no Fresh Start, no
// round of review and no stall, so it counts toward none of their caps.
//
// A flow offers its work for this while its Agent's session runs, and at no
// other time: work being pushed, or that several Models are trying at once,
// is refused in plain words.

/** Why work was not handed over; nothing has changed. */
export class HandOverError extends Error {
  readonly reason: "not_now" | "not_saved";

  constructor(
    reason: "not_now" | "not_saved",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "HandOverError";
    this.reason = reason;
  }
}

/** One session's side of it, as the sandbox runner has it. */
export interface HandOverWatch {
  /** Resolves when the Owner asks; never, if they do not. */
  readonly due: Promise<void>;
  /** Stops watching: the session has ended. */
  close(): void;
}

/** What a sandbox task is given, so its work can be handed over. */
export interface SandboxHandOver {
  watch(): HandOverWatch;
  /**
   * Hands the stopped session's work over: `save` commits what was not and
   * answers the run as it stands. True once it is pushed and the choice is
   * kept; false when it could not be, and the Agent is to carry on.
   */
  take(save: () => Promise<SandboxRun>): Promise<boolean>;
}

export interface HandOvers {
  /**
   * Offers running work (by its id in the work queue) for handing over;
   * `push` puts the run's commits on GitHub. `close` once the flow goes on
   * from its session: whoever still waits is refused.
   */
  offer(
    workId: number,
    push: (run: SandboxRun) => Promise<void>,
  ): SandboxHandOver & { close(): void };
  /**
   * Has the work's Agent stopped and its work saved, then `keep` the
   * Owner's choice. It throws a `HandOverError` when nothing changed.
   */
  request(workId: number, keep: () => Promise<void>): Promise<void>;
}

interface Asked {
  readonly keep: () => Promise<void>;
  readonly done: () => void;
  readonly refuse: (error: HandOverError) => void;
}

const reasonOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error))
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, 300);

const notNow = () =>
  new HandOverError(
    "not_now",
    "Its Agent is not at a point where its work can be handed over: it is just starting, or is handing its work on. Nothing has changed. Try again in a minute.",
  );

export function createHandOvers(): HandOvers {
  const offered = new Map<
    number,
    { ask: (asked: Asked) => void; asked: Asked | undefined }
  >();
  return {
    offer(workId, push) {
      let due: () => void = () => undefined;
      const entry: { ask: (asked: Asked) => void; asked: Asked | undefined } = {
        asked: undefined,
        ask(asked) {
          entry.asked = asked;
          due();
        },
      };
      offered.set(workId, entry);
      return {
        watch() {
          const asked = new Promise<void>((resolve) => {
            due = resolve;
          });
          // Asked for between two sessions: due at once.
          if (entry.asked !== undefined) {
            due();
          }
          return {
            due: asked,
            close() {
              due = () => undefined;
            },
          };
        },
        async take(save) {
          const { asked } = entry;
          if (asked === undefined) {
            return false;
          }
          try {
            await push(await save());
            await asked.keep();
          } catch (error) {
            entry.asked = undefined;
            asked.refuse(
              new HandOverError(
                "not_saved",
                `What was done could not be saved, so nothing has changed: ${reasonOf(error)}`,
                { cause: error },
              ),
            );
            return false;
          }
          entry.asked = undefined;
          asked.done();
          return true;
        },
        close() {
          if (offered.get(workId) === entry) {
            offered.delete(workId);
          }
          entry.asked?.refuse(notNow());
          entry.asked = undefined;
        },
      };
    },
    request(workId, keep) {
      const entry = offered.get(workId);
      if (entry === undefined || entry.asked !== undefined) {
        return Promise.reject(notNow());
      }
      return new Promise((done, refuse) => {
        entry.ask({ keep, done, refuse });
      });
    },
  };
}
