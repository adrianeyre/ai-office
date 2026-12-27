import type { ExplorerPage } from "@ai-office/shared";

import type { ExplorerBrowser } from "./explore.ts";
import type { ExplorerStep } from "./steps.ts";

// For tests: an app and its browser, as a function from the steps taken in
// a session to the page after them. `e2e/tests/exploratory-qa.spec.ts`
// tries the real browser.

/** The smallest thing that starts as a JPEG does. */
export const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);

export type StandInApp = (
  steps: readonly ExplorerStep[],
  /** The session it is, from 1. */
  session: number,
) => Partial<ExplorerPage>;

export interface StandInBrowser extends ExplorerBrowser {
  /** Every session's steps. */
  readonly sessions: ExplorerStep[][];
}

export function standInBrowser(app: StandInApp): StandInBrowser {
  const sessions: ExplorerStep[][] = [];
  return {
    sessions,
    session() {
      sessions.push([]);
      return Promise.resolve();
    },
    act(step, { shot }) {
      const steps = sessions.at(-1) ?? [];
      steps.push(step);
      return Promise.resolve({
        path: "/",
        title: "Shop",
        text: "A shop",
        elements: [
          { role: "number field", name: "Quantity", nth: 0, value: "" },
          { role: "button", name: "Add", nth: 0, value: "" },
        ],
        faults: [],
        refused: [],
        missed: false,
        spent: false,
        ...app(steps, sessions.length),
        ...(shot ? { shot: tinyJpeg.toString("base64") } : {}),
      });
    },
  };
}

/** A shop that fails when a negative quantity is added (§5 scenario 1). */
export const brokenShop: StandInApp = (steps) => {
  const typed = steps.findLast((step) => step.do === "type")?.text;
  const last = steps.at(-1);
  return last?.do === "click" &&
    last.target.name === "Add" &&
    typed?.startsWith("-") === true
    ? { faults: [{ kind: "server_error", detail: "500 POST /cart" }] }
    : {};
};

/** The Model's answers that find it. */
export const minusOne = [
  '{"action": "type", "element": 1, "text": "-1"}',
  '{"action": "click", "element": 2}',
];

export const finish = '{"action": "finish"}';
