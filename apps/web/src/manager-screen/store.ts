import {
  startingChoices,
  type IdeaResult,
  type NewProductKind,
  type StartingChoice,
  type StartSummary,
  type UpkeepTask,
} from "@ai-office/shared";
import { create } from "zustand";

// What the Owner has open and has written on each Floor's Manager Screen
// (its PRD, FR-498, FR-504): the open job, the answers in every guided form
// and the message being written. It is kept outside any component, so
// changing the view, or leaving the page and coming back, loses nothing;
// closing the page forgets it. The view itself (FR-503, FR-505) is remembered by
// this browser, and works for the page alone where nothing can be stored.

/** The three layouts of the screen (FR-503). */
export const screenViews = ["step", "chat", "side"] as const;
export type ScreenView = (typeof screenViews)[number];

export const screenViewLabels: Readonly<Record<ScreenView, string>> = {
  step: "Step by step",
  chat: "Chat",
  side: "Side by side",
};

export const screenViewKey = "ai-office:manager-screen-view";

const isView = (value: unknown): value is ScreenView =>
  screenViews.some((view) => view === value);

const storedView = (): ScreenView => {
  try {
    const stored = localStorage.getItem(screenViewKey);
    return isView(stored) ? stored : "step";
  } catch {
    // A private window, or storage turned off.
    return "step";
  }
};

export const useScreenView = create<{
  readonly view: ScreenView;
  readonly setView: (view: ScreenView) => void;
}>()((set) => ({
  view: storedView(),
  setView: (view) => {
    set({ view });
    try {
      localStorage.setItem(screenViewKey, view);
    } catch {
      // It holds for this page all the same.
    }
  },
}));

/** What fills the screen, in place of its home page. */
export type ScreenJob =
  | { readonly kind: "choice"; readonly choice: StartingChoice }
  /** The questions of the running Grilling Session. */
  | { readonly kind: "round" }
  | { readonly kind: "decision"; readonly id: string }
  | { readonly kind: "conversation" }
  /** The Model, the Status update, Stop everything and past sessions. */
  | { readonly kind: "tools" };

/** The tabs of Side by side on a phone. */
export const sideTabs = ["start", "now", "conversation"] as const;
export type SideTab = (typeof sideTabs)[number];

/** The answers in every guided form, as the Owner left them. */
export interface FormAnswers {
  readonly build: { readonly what: string; readonly onePullRequest: boolean };
  readonly existing: {
    readonly issues: readonly number[];
    readonly search: string;
    readonly onePullRequest: boolean;
    /** The Agent the Owner chose to work them; null lets the Manager. */
    readonly agentId: string | null;
  };
  readonly idea: {
    readonly idea: string;
    readonly result: IdeaResult;
    readonly large: boolean;
    readonly documents: readonly string[];
  };
  readonly bug: { readonly happens: string; readonly expected: string };
  readonly upkeep: { readonly task: UpkeepTask };
  readonly product: {
    readonly name: string;
    readonly idea: string;
    readonly kind: NewProductKind;
  };
}

const noAnswers: FormAnswers = {
  build: { what: "", onePullRequest: true },
  existing: { issues: [], search: "", onePullRequest: true, agentId: null },
  idea: { idea: "", result: "prd", large: false, documents: [] },
  bug: { happens: "", expected: "" },
  upkeep: { task: "test-audit" },
  product: { name: "", idea: "", kind: "web-app" },
};

/** A summary shown before **Start**, and the id its start has. */
export interface ReadySummary {
  readonly id: string;
  readonly summary: StartSummary;
}

export interface FloorScreen {
  /** The open job; null for the home page. */
  readonly job: ScreenJob | null;
  readonly answers: FormAnswers;
  /** The question each form is on, one at a time, by its choice. */
  readonly at: Readonly<Partial<Record<StartingChoice, number>>>;
  /** The summary each form has reached, by its choice. */
  readonly ready: Readonly<Partial<Record<StartingChoice, ReadySummary>>>;
  /** The form to show the summary of as soon as it opens (FR-808). */
  readonly summarise: StartingChoice | null;
  /** What each form last started, to try again after a failure. */
  readonly started: Partial<FormAnswers>;
  /** The New Product open, once its form has started one. */
  readonly product: string | null;
  /** The ended Grilling Session open to review, with its issues. */
  readonly session: number | null;
  /** The tab shown, side by side on a phone. */
  readonly tab: SideTab;
  /** The message being written to the Manager. */
  readonly text: string;
  /** What was just done, said where the Owner is taken next. */
  readonly said: string | null;
}

const emptyScreen: FloorScreen = {
  job: null,
  answers: noAnswers,
  at: {},
  ready: {},
  summarise: null,
  started: {},
  product: null,
  session: null,
  tab: "start",
  text: "",
  said: null,
};

const useScreens = create<{
  readonly floors: Readonly<Record<string, FloorScreen>>;
}>()(() => ({ floors: {} }));

export const screenOf = (floorId: string): FloorScreen =>
  useScreens.getState().floors[floorId] ?? emptyScreen;

export const changeScreen = (
  floorId: string,
  change:
    Partial<FloorScreen> | ((screen: FloorScreen) => Partial<FloorScreen>),
): void => {
  useScreens.setState(({ floors }) => {
    const now = floors[floorId] ?? emptyScreen;
    return {
      floors: {
        ...floors,
        [floorId]: {
          ...now,
          ...(typeof change === "function" ? change(now) : change),
        },
      },
    };
  });
};

export const useFloorScreen = (floorId: string): FloorScreen =>
  useScreens((state) => state.floors[floorId]) ?? emptyScreen;

// Focus follows what the Owner opened (FR-499), and nothing else: changing
// the view, or a list read again, leaves it where it is. What opens
// something asks, and the heading of what is then shown takes it, once.
let focusAsked = false;

export const askFocus = (): void => {
  focusAsked = true;
};

export const takeFocus = (): boolean => {
  const asked = focusAsked;
  focusAsked = false;
  return asked;
};

/**
 * Opens a job, or the home page, saying what was just done there. Focus
 * moves to its heading.
 */
export const openJob = (
  floorId: string,
  job: ScreenJob | null,
  said: string | null = null,
): void => {
  askFocus();
  changeScreen(floorId, {
    job,
    said,
    tab: job?.kind === "conversation" ? "conversation" : "now",
  });
};

/** Changes some of one form's answers: its summary is then out of date. */
export const changeAnswers = <Choice extends keyof FormAnswers>(
  floorId: string,
  choice: Choice,
  part: Partial<FormAnswers[Choice]>,
): void => {
  changeScreen(floorId, ({ answers, ready }) => ({
    answers: { ...answers, [choice]: { ...answers[choice], ...part } },
    ready: { ...ready, [choice]: undefined },
  }));
};

/**
 * Puts a form back to how it starts, once it was sent or cancelled. What
 * was `sent` is kept, for **Try again** should it fail.
 */
export const clearForm = (
  floorId: string,
  choice: StartingChoice,
  { sent = false } = {},
): void => {
  changeScreen(floorId, ({ answers, at, ready, started }) => ({
    ...(choice === "progress"
      ? {}
      : {
          answers: { ...answers, [choice]: noAnswers[choice] },
          ...(sent
            ? { started: { ...started, [choice]: answers[choice] } }
            : {}),
        }),
    at: { ...at, [choice]: 0 },
    ready: { ...ready, [choice]: undefined },
  }));
};

/** What the screen's address may ask for (FR-478, FR-525). */
export interface ScreenSearch {
  readonly decision?: string | undefined;
  readonly start?: StartingChoice | undefined;
  readonly issues?: string | undefined;
  /** The Agent chosen to work those issues (Issues page PRD, FR-808). */
  readonly agent?: string | undefined;
  readonly session?: number | undefined;
}

/**
 * Opens what the address asks for; false when it asks for nothing. `again`
 * puts back what the form last started.
 */
export function openSearch(
  floorId: string,
  search: ScreenSearch,
  { again = false } = {},
): boolean {
  if (search.decision !== undefined) {
    openJob(floorId, { kind: "decision", id: search.decision });
    return true;
  }
  if (search.session !== undefined) {
    changeScreen(floorId, { session: search.session });
    return true;
  }
  const { start } = search;
  if (start === undefined) {
    return false;
  }
  if (again && start !== "progress") {
    const before = screenOf(floorId).started[start];
    if (before !== undefined) {
      changeAnswers(floorId, start, before);
    }
  }
  if (start === "existing" && search.issues !== undefined) {
    const issues = search.issues
      .split(",")
      .map(Number)
      .filter((issue) => Number.isSafeInteger(issue) && issue > 0);
    const agentId = search.agent ?? null;
    changeAnswers(floorId, "existing", { issues, search: "", agentId });
    // Whoever is chosen, the summary that names them opens at once.
    changeScreen(floorId, { summarise: agentId === null ? null : start });
  }
  openJob(floorId, { kind: "choice", choice: start });
  return true;
}

export const isStartingChoice = (value: unknown): value is StartingChoice =>
  startingChoices.some((choice) => choice === value);

/** Forgets everything, as closing the page does: for tests. */
export const resetManagerScreen = (): void => {
  useScreens.setState({ floors: {} });
  useScreenView.setState({ view: storedView() });
};
