import { Worker } from "node:worker_threads";

import type { Dialect, FileFacts } from "./facts.ts";
import type { ParseAnswer, ParseRequest } from "./worker.ts";

// Parses files for the Code Map in a thread of its own (ADR 0035). A
// repository's file may be written to never finish, or to use all the
// memory there is: its thread is stopped, and AI Office carries on.

/** The longest one file may take. */
export const fileTimeoutMs = 5_000;

/** Why a file could not be parsed: words of AI Office's own. */
export type ParseProblem =
  | "it nests too deep"
  | "it takes too much memory"
  | "it takes too long"
  | "its parser failed";

/** A file that could not be parsed. */
export class ParseError extends Error {
  /** Why, with nothing from the repository in it. */
  readonly problem: ParseProblem;
  constructor(problem: ParseProblem, message: string = problem) {
    super(message);
    this.name = "ParseError";
    this.problem = problem;
  }
}

export interface FileParser {
  /**
   * Parses one file; one at a time. Rejects with `ParseError` when it
   * cannot be, or with `signal`'s reason.
   */
  parse(
    text: string,
    dialect: Dialect,
    signal: AbortSignal,
  ): Promise<FileFacts>;
  /** Stops its thread. */
  close(): Promise<void>;
}

export function createFileParser(
  options: { readonly timeoutMs?: number } = {},
): FileParser {
  const timeoutMs = options.timeoutMs ?? fileTimeoutMs;
  let worker: Worker | undefined;
  const stop = async (): Promise<void> => {
    const stopping = worker;
    worker = undefined;
    await stopping?.terminate();
  };
  return {
    async parse(text, dialect, signal) {
      signal.throwIfAborted();
      const thread = (worker ??= new Worker(
        new URL("./worker.ts", import.meta.url),
        {
          // Nothing of the app's: no environment, no arguments, no flags.
          env: {},
          argv: [],
          execArgv: [],
          resourceLimits: { maxOldGenerationSizeMb: 1024, stackSizeMb: 16 },
        },
      ));
      let timer: ReturnType<typeof setTimeout> | undefined;
      let clear: () => void = () => undefined;
      try {
        const answer = await new Promise<ParseAnswer>((resolve, reject) => {
          const failed = (error: Error): void => {
            reject(
              (error as { code?: string }).code === "ERR_WORKER_OUT_OF_MEMORY"
                ? new ParseError("it takes too much memory")
                : new ParseError("its parser failed", error.message),
            );
          };
          const exited = (): void => {
            reject(new ParseError("its parser failed"));
          };
          const aborted = (): void => {
            reject(signal.reason as Error);
          };
          clear = () => {
            thread.off("message", resolve);
            thread.off("error", failed);
            thread.off("exit", exited);
            signal.removeEventListener("abort", aborted);
          };
          thread.on("message", resolve);
          thread.on("error", failed);
          thread.on("exit", exited);
          signal.addEventListener("abort", aborted, { once: true });
          timer = setTimeout(() => {
            reject(new ParseError("it takes too long"));
          }, timeoutMs);
          thread.postMessage({ text, dialect } satisfies ParseRequest);
        });
        if ("deep" in answer) {
          throw answer.deep
            ? new ParseError("it nests too deep")
            : new ParseError("its parser failed", answer.detail);
        }
        return answer.facts;
      } catch (error) {
        clear();
        // Whatever it was doing may never end. `error` with no listener
        // would be thrown: what a thread being stopped says is not news.
        thread.on("error", () => undefined);
        await stop();
        throw error;
      } finally {
        clearTimeout(timer);
        clear();
      }
    },
    close: stop,
  };
}
