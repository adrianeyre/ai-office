import { parentPort } from "node:worker_threads";

import type { Dialect, FileFacts } from "./facts.ts";
import { parseFile } from "./parse.ts";

// The thread the Code Map parses in (ADR 0036): a file at a time, each
// answered before the next is sent, so that a file which never finishes is
// known and its thread stopped (`parser.ts`).

export interface ParseRequest {
  readonly text: string;
  readonly dialect: Dialect;
}
export type ParseAnswer =
  | { readonly facts: FileFacts }
  | { readonly deep: boolean; readonly detail: string };

parentPort?.on("message", ({ text, dialect }: ParseRequest) => {
  let answer: ParseAnswer;
  try {
    answer = { facts: parseFile(text, dialect) };
  } catch (error) {
    answer = {
      deep: error instanceof RangeError,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
  parentPort?.postMessage(answer);
});
