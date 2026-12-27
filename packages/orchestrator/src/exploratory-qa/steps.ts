import type {
  ExplorerAnswer,
  ExplorerElement,
  ExplorerFault,
  ExplorerPage,
} from "@ai-office/shared";

// The steps Exploratory QA takes and the faults it finds, in words (its
// PRD, FR-573, FR-575). A page's own words come from the pull request, so
// they are always between quotes.

/** One step, as the browser performs it and repeats it. */
export type ExplorerStep =
  | { readonly do: "open"; readonly path: string }
  | {
      readonly do: "click" | "double_click";
      readonly target: ExplorerElement;
    }
  | {
      readonly do: "type";
      readonly target: ExplorerElement;
      readonly text: string;
    }
  | { readonly do: "press"; readonly key: string }
  | { readonly do: "back" | "reload" };

const clip = (text: string, length: number): string =>
  text.length <= length ? text : `${text.slice(0, length - 1)}…`;

const targetText = ({ role, name, nth }: ExplorerElement): string =>
  `the ${role} ${name === "" ? "without a name" : `“${name}”`}${nth === 0 ? "" : ` (number ${String(nth + 1)} with that name)`}`;

export function stepText(step: ExplorerStep): string {
  switch (step.do) {
    case "open":
      return clip(`Open ${step.path}`, 500);
    case "click":
      return `Click ${targetText(step.target)}`;
    case "double_click":
      return `Double-click ${targetText(step.target)}`;
    case "type":
      return step.text === ""
        ? `Empty ${targetText(step.target)}`
        : clip(
            `Type “${clip(step.text, 250)}”${step.text.length > 250 ? ` (${String(step.text.length)} characters)` : ""} in ${targetText(step.target)}`,
            500,
          );
    case "press":
      return `Press ${step.key}`;
    case "back":
      return "Go back";
    case "reload":
      return "Reload the page";
  }
}

/**
 * The step an answer asks for on this page; undefined when it names an
 * element that is not there. "finish" is no step.
 */
export function stepOf(
  answer: Exclude<ExplorerAnswer, { action: "finish" }>,
  page: ExplorerPage,
): ExplorerStep | undefined {
  switch (answer.action) {
    case "open":
      return { do: "open", path: answer.path };
    case "press":
      return { do: "press", key: answer.key };
    case "back":
    case "reload":
      return { do: answer.action };
    case "click":
    case "double_click":
    case "type": {
      const found = page.elements[answer.element - 1];
      if (found === undefined) {
        return undefined;
      }
      const target = { role: found.role, name: found.name, nth: found.nth };
      return answer.action === "type"
        ? { do: "type", target, text: answer.text }
        : { do: answer.action, target };
    }
  }
}

/** What tells one fault from another: not its numbers, which may differ. */
export const faultKey = ({ kind, detail }: ExplorerFault): string =>
  `${kind} ${detail
    .replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}|\d+/gi, (found) =>
      // A server error's status says which it is.
      kind === "server_error" && /^5\d\d$/.test(found) ? found : "#",
    )
    .trim()}`;

/** A fault's title, and what was seen, for the Owner. */
export function faultText(fault: ExplorerFault): {
  readonly title: string;
  readonly observed: string;
} {
  const detail = clip(fault.detail.replaceAll(/\s+/g, " ").trim(), 400);
  switch (fault.kind) {
    case "page_error":
      return {
        title: clip(`An error in the page: ${detail}`, 200),
        observed: `The page threw an error nothing caught: ${detail}`,
      };
    case "server_error":
      return {
        title: clip(`The server failed: ${detail}`, 200),
        observed: `The app answered with a server error: ${detail}`,
      };
    case "crash":
      return {
        title: clip(`The page crashed: ${detail}`, 200),
        observed: `The page crashed in the browser: ${detail}`,
      };
    case "no_answer":
      return {
        title: clip(`The app stopped answering: ${detail}`, 200),
        observed: `The app stopped answering: ${detail}`,
      };
    case "blank":
      return {
        title: clip(`The page was left blank: ${detail}`, 200),
        observed: `The page showed nothing at all: ${detail}`,
      };
  }
}
