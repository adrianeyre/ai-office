import { explorerPageSchema, type ExplorerPage } from "@ai-office/shared";

import type {
  PreviewContainer,
  PreviewProgram,
} from "../previews/container.ts";
import {
  sandboxBrowser,
  type BrowserPlace,
} from "../regression-budgets/scripts.ts";
import type { ExplorerBrowser } from "./explore.ts";
import type { ExplorerStep } from "./steps.ts";

// The browser Exploratory QA uses (its PRD, FR-572 to FR-575): it runs in
// the app's own container, beside it, driven by a program that takes one
// step a line and answers with the page after it. It opens the app's own
// address and no other: every other name resolves to nothing, and every
// other request is refused. The app's code runs beside it, so each answer
// is parsed as untrusted.

/** Takes a step a line on its standard input. */
const script = String.raw`
const { createInterface } = require("node:readline");
const input = JSON.parse(process.argv[1]);
const origin = "http://localhost:" + input.port;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clip = (text, length) => String(text ?? "").slice(0, length);
class Late extends Error {}
const within = (ms, work) => {
  let timer;
  return Promise.race([
    work,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Late()), ms); }),
  ]).finally(() => clearTimeout(timer));
};
const pathOf = (url) => {
  try {
    const { origin: from, pathname, search } = new URL(url);
    return from === origin ? pathname + search : undefined;
  } catch { return undefined; }
};

let browser, page, faults = [], refused = new Set(), pending = new Set(), crashed = false, good = "/";
const fault = (kind, detail) => {
  if (faults.length < 20) faults.push({ kind, detail: clip(detail, 500) });
};
const where = () => pathOf(page.url())?.split("?")[0] ?? good;

const watch = (opened) => {
  page = opened;
  opened.setDefaultTimeout(input.stepMs);
  opened.on("close", () => {
    if (page === opened) page = opened.context().pages().at(-1) ?? opened;
  });
  opened.on("crash", () => { crashed = true; fault("crash", "at " + where()); });
  opened.on("pageerror", (error) =>
    fault("page_error", String(error?.message ?? error).split("\n")[0] || "an error without a message"));
  // As somebody in a hurry does: whatever it asks, yes.
  opened.on("dialog", (dialog) => { dialog.accept().catch(() => {}); });
};

const session = async () => {
  const old = browser;
  browser = undefined;
  if (old) await within(5000, old.close()).catch(() => {});
  faults = []; refused = new Set(); pending = new Set(); crashed = false; good = "/";
  const { chromium } = require(input.browser.module);
  browser = await chromium.launch({
    executablePath: input.browser.executable,
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost",
    ],
  });
  const context = await browser.newContext({
    acceptDownloads: false,
    reducedMotion: "reduce",
    serviceWorkers: "block",
    viewport: { width: 1280, height: 800 },
  });
  await context.route("**/*", (route) => {
    const request = route.request();
    const url = request.url();
    if (pathOf(url) !== undefined || /^(?:data|blob):/.test(url)) return route.continue().catch(() => {});
    refuse(url);
    // Left as it was, rather than on an error page.
    return route.abort(request.isNavigationRequest() ? "aborted" : "blockedbyclient").catch(() => {});
  });
  const main = (request) => {
    try { return request.isNavigationRequest() && request.frame().parentFrame() === null; }
    catch { return false; }
  };
  context.on("request", (request) => {
    if (main(request) && pathOf(request.url()) !== undefined) pending.add(request);
  });
  context.on("response", (response) => {
    const request = response.request();
    pending.delete(request);
    const path = pathOf(response.url());
    if (path !== undefined && response.status() >= 500) {
      fault("server_error", response.status() + " " + request.method() + " " + path.split("?")[0]);
    }
  });
  context.on("requestfailed", (request) => {
    pending.delete(request);
    if (!main(request)) return;
    const path = pathOf(request.url());
    const why = request.failure()?.errorText ?? "";
    if (path === undefined) refuse(request.url());
    else if (!/ABORTED|BLOCKED/.test(why)) {
      fault("no_answer", request.method() + " " + path.split("?")[0] + ": " + why);
    }
  });
  context.on("page", watch);
  await context.newPage();
};
const refuse = (url) => {
  if (refused.size >= 20) return;
  try { refused.add(clip(new URL(url).origin, 300)); } catch {}
};

// What a person can use on the page, and how it is found again.
const inPage = ${"`"}(() => {
  const clip = (text, length) => String(text ?? "").replace(/\\s+/g, " ").trim().slice(0, length);
  const seen = (element) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const roleOf = (element) => {
    const given = element.getAttribute("role");
    if (given) return clip(given, 40);
    const tag = element.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "button" || tag === "summary") return "button";
    if (tag === "select") return "list";
    if (tag === "textarea") return "field";
    if (tag === "input") {
      const type = element.type;
      return ["submit", "button", "reset", "image"].includes(type) ? "button"
        : ["checkbox", "radio"].includes(type) ? type
        : type === "text" ? "field" : clip(type, 20) + " field";
    }
    return element.isContentEditable ? "field" : "element";
  };
  // A label may be around its field: without the field's own words.
  const labelOf = (element) => {
    const label = element.labels?.[0]?.cloneNode(true);
    label?.querySelectorAll("input,select,textarea,button").forEach((each) => each.remove());
    return clip(label?.textContent, 100);
  };
  const nameOf = (element) => clip(
    element.getAttribute("aria-label") ||
    labelOf(element) ||
    (element.tagName === "SELECT" ? "" : element.innerText) ||
    element.placeholder ||
    element.title ||
    (element.tagName === "INPUT" && ["submit", "button", "reset"].includes(element.type) ? element.value : "") ||
    element.querySelector("img[alt]")?.alt ||
    element.getAttribute("name") || "", 100);
  const found = [...document.querySelectorAll(
    "a[href],button,input:not([type=hidden]):not([type=file]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=option],[onclick],[contenteditable=true]",
  )].filter((element) => seen(element) && !element.disabled);
  const counts = new Map();
  return found.map((element) => {
    const role = roleOf(element);
    const name = nameOf(element);
    const key = role + "\\n" + name;
    const nth = counts.get(key) ?? 0;
    counts.set(key, nth + 1);
    const value = element.type === "password" ? "" :
      element.type === "checkbox" || element.type === "radio" ? (element.checked ? "checked" : "") :
      element.tagName === "SELECT" ? clip((element.selectedOptions[0]?.label ?? "") + " (of: " + [...element.options].map(({ label }) => label).join(", ") + ")", 100) :
      ["INPUT", "TEXTAREA"].includes(element.tagName) && !["submit", "button", "reset"].includes(element.type) ? clip(element.value, 100) : "";
    return { element, role, name, nth, value };
  });
})()${"`"};

const look = "(() => { const elements = " + inPage + ";" + ${"`"}
  const body = document.body;
  const shows = body !== null && (
    body.innerText.trim() !== "" ||
    [...body.querySelectorAll("img,svg,canvas,video,input,button,iframe,[role=img]")].some((element) => element.getBoundingClientRect().width > 0));
  return {
    title: document.title.slice(0, 300),
    text: (body?.innerText ?? "").slice(0, 10000),
    elements: elements.slice(0, 80).map(({ role, name, nth, value }) => ({ role, name, nth, value })),
    blank: !shows && document.contentType === "text/html",
  };
})()${"`"};

/** Looks at the page; again when it was moving on. */
const read = async () => {
  for (let time = 0; ; time += 1) {
    try {
      return await within(input.hangMs, page.evaluate(look));
    } catch (error) {
      if (error instanceof Late || crashed || time === 3) throw error;
      await page.waitForLoadState("domcontentloaded", { timeout: input.stepMs }).catch(() => {});
      await sleep(200);
    }
  }
};

const elementOf = async ({ role, name, nth }) => {
  const handle = await within(input.hangMs, page.evaluateHandle(
    "((wanted) => " + inPage + ".find((each) => each.role === wanted.role && each.name === wanted.name && each.nth === wanted.nth)?.element ?? null)(" +
      JSON.stringify({ role, name, nth }) + ")",
  ));
  return handle.asElement();
};

/** Does it; false when its element is not there or cannot be used. */
const perform = async (step) => {
  if (step.do === "open" || step.do === "back" || step.do === "reload") {
    const options = { waitUntil: "commit", timeout: input.loadMs };
    // What went wrong is told by the request itself.
    await (step.do === "open" ? page.goto(origin + step.path, options)
      : step.do === "back" ? page.goBack(options)
      : page.reload(options)).catch(() => {});
    return true;
  }
  if (step.do === "press") {
    await within(input.stepMs, page.keyboard.press(step.key)).catch(() => {});
    return true;
  }
  const element = await elementOf(step.target);
  if (element === null) return false;
  try {
    if (step.do === "click") await element.click();
    else if (step.do === "double_click") await element.dblclick();
    else if (await element.evaluate((each) => each.tagName === "SELECT")) {
      await element.selectOption({ label: step.text }).catch(() => element.selectOption(step.text));
    } else {
      await element.click();
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.press("Delete");
      if (step.text.length <= 100) await page.keyboard.type(step.text);
      else await page.keyboard.insertText(step.text);
    }
    return true;
  } catch {
    // The click itself may have left the page past use, or moved it on.
    return crashed || faults.length > 0 || pending.size > 0;
  }
};

const act = async ({ step, shot }) => {
  faults = []; refused = new Set();
  let missed = false, spent = false;
  let seen = { title: "", text: "", elements: [], blank: false };
  try {
    missed = !(await perform(step));
    // A page asked for has so long to come, and what it starts a little.
    const end = Date.now() + input.loadMs;
    await sleep(input.settleMs);
    while (pending.size > 0 && Date.now() < end && !crashed) await sleep(50);
    if (pending.size > 0) {
      const [request] = pending;
      fault("no_answer", request.method() + " " + (pathOf(request.url()) ?? "/").split("?")[0] + ": no answer in " + Math.round(input.loadMs / 1000) + " seconds");
      spent = true;
    }
    if (!spent && !crashed) {
      await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
      if (pathOf(page.url()) === undefined && page.url() !== "about:blank") {
        // An address it may not open left an error page: back to the app.
        await page.goto(origin + good, { timeout: input.loadMs }).catch(() => { spent = true; });
      }
      seen = await read();
      for (let wait = 0; seen.blank && wait < 6; wait += 1) {
        await sleep(500);
        seen = await read();
      }
      if (seen.blank && !missed && pathOf(page.url()) !== undefined) fault("blank", "at " + where());
      good = pathOf(page.url()) ?? good;
    }
  } catch (error) {
    if (!crashed) {
      if (error instanceof Late) fault("no_answer", "the page at " + where() + " hung");
    }
    spent = true;
  }
  spent ||= crashed;
  let picture;
  if (shot && !spent) {
    picture = await page.screenshot({ type: "jpeg", quality: 60, timeout: 10_000 }).catch(() => undefined);
  }
  return {
    path: clip(pathOf(page.url()) ?? good, 1000),
    title: seen.title,
    text: seen.text,
    elements: seen.elements,
    faults,
    refused: [...refused],
    // One that broke the page was done, whatever the click says.
    missed: missed && faults.length === 0,
    spent,
    ...(picture === undefined ? {} : { shot: picture.toString("base64") }),
  };
};

const say = (answer) => process.stdout.write(JSON.stringify(answer) + "\n");
(async () => {
  for await (const line of createInterface({ input: process.stdin })) {
    const asked = JSON.parse(line);
    try {
      if (asked.session) { await session(); say({ id: asked.id, ok: true }); }
      else say({ id: asked.id, ok: true, page: await act(asked) });
    } catch (error) {
      say({ id: asked.id, ok: false, reason: clip(error?.message ?? error, 500) });
    }
  }
  process.exit(0);
})();
`;

export interface DriverOptions {
  readonly port: number;
  readonly browser?: BrowserPlace;
  /** How long a page asked for has to answer; 30 seconds. */
  readonly loadMs?: number;
  /** How long a page may not answer before it is said to hang; 10 seconds. */
  readonly hangMs?: number;
  /** How long an element has to be ready; 5 seconds. */
  readonly stepMs?: number;
}

/** The program that drives the browser, for the container to run. */
export const driverCommand = (options: DriverOptions): readonly string[] => [
  "env",
  // Without any Node options of the repository's.
  "-u",
  "NODE_OPTIONS",
  "node",
  "--input-type=commonjs",
  "-e",
  script,
  JSON.stringify({
    port: options.port,
    browser: options.browser ?? sandboxBrowser,
    loadMs: options.loadMs ?? 30_000,
    hangMs: options.hangMs ?? 10_000,
    stepMs: options.stepMs ?? 5000,
    settleMs: 300,
  }),
];

/** The longest line believed: a page and its screenshot. */
const maxLine = 10_000_000;

/** The app ended, and the browser with it. */
class EndedError extends Error {
  constructor() {
    super("The browser ended.");
    this.name = "EndedError";
  }
}

interface Answer {
  readonly id?: unknown;
  readonly ok?: unknown;
  readonly page?: unknown;
  readonly reason?: unknown;
}

const reasonOf = ({ reason }: Answer): string =>
  typeof reason === "string" ? reason.slice(0, 500) : "";

/** Asks the program one thing at a time, a line each way. */
function talkTo(program: PreviewProgram) {
  let text = "";
  let id = 0;
  let waiting:
    | {
        readonly id: number;
        readonly resolve: (answer: Answer) => void;
        readonly reject: (error: Error) => void;
      }
    | undefined;
  let ended = false;
  const end = () => {
    ended = true;
    waiting?.reject(new EndedError());
    waiting = undefined;
  };
  program.output.setEncoding("utf8");
  program.output.on("data", (chunk: string) => {
    text += chunk;
    for (;;) {
      const at = text.indexOf("\n");
      if (at === -1) {
        break;
      }
      const line = text.slice(0, at);
      text = text.slice(at + 1);
      let answer: Answer;
      try {
        answer = (JSON.parse(line) ?? {}) as Answer;
      } catch {
        // Something else printed it.
        continue;
      }
      if (waiting !== undefined && answer.id === waiting.id) {
        const { resolve } = waiting;
        waiting = undefined;
        resolve(answer);
      }
    }
    if (text.length > maxLine) {
      program.stop();
      end();
    }
  });
  program.input.on("error", end);
  void program.ended.then(end);
  return {
    ask(what: object, signal: AbortSignal): Promise<Answer> {
      if (ended) {
        return Promise.reject(new EndedError());
      }
      signal.throwIfAborted();
      id += 1;
      const asked = id;
      return new Promise<Answer>((resolve, reject) => {
        const aborted = () => {
          waiting = undefined;
          reject(new Error("It was stopped."));
        };
        const done = () => {
          signal.removeEventListener("abort", aborted);
        };
        signal.addEventListener("abort", aborted);
        waiting = {
          id: asked,
          resolve: (answer) => {
            done();
            resolve(answer);
          },
          reject: (error) => {
            done();
            reject(error);
          },
        };
        program.input.write(`${JSON.stringify({ ...what, id: asked })}\n`);
      });
    },
    stop: () => {
      program.stop();
    },
  };
}

/**
 * The browser in an app's container. `restart` gives a new container once
 * the app has ended by itself, which is a fault of the step that ended it.
 */
export function containerBrowser(options: {
  readonly container: PreviewContainer;
  readonly restart: () => Promise<PreviewContainer>;
  readonly driver: DriverOptions;
}): ExplorerBrowser {
  const command = driverCommand(options.driver);
  let container = options.container;
  let exited = false;
  const follow = (followed: PreviewContainer) => {
    exited = false;
    void followed.exited.then(() => {
      if (container === followed) {
        exited = true;
      }
    });
    return talkTo(followed.run(command));
  };
  let program = follow(container);

  /** Whether the app itself has ended, given a moment to be told. */
  const appEnded = async (): Promise<boolean> => {
    for (let time = 0; time < 20 && !exited; time += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return exited;
  };

  const opened = async (signal: AbortSignal): Promise<void> => {
    const answer = await program.ask({ session: true }, signal);
    if (answer.ok !== true) {
      throw new Error(`The browser did not start: ${reasonOf(answer)}`);
    }
  };

  return {
    async session(signal) {
      if (exited) {
        container = await options.restart();
        program = follow(container);
      }
      try {
        await opened(signal);
      } catch (error) {
        if (!(error instanceof EndedError) || signal.aborted) {
          throw error;
        }
        if (await appEnded()) {
          container = await options.restart();
        }
        program = follow(container);
        await opened(signal);
      }
    },

    async act(step: ExplorerStep, { shot, signal }) {
      const gone = (detail: string): ExplorerPage => ({
        path: "/",
        title: "",
        text: "",
        elements: [],
        faults: [{ kind: "no_answer", detail }],
        refused: [],
        missed: false,
        spent: true,
      });
      let answer: Answer;
      try {
        answer = await program.ask({ step, shot }, signal);
      } catch (error) {
        if (error instanceof EndedError && (await appEnded())) {
          return gone("the app ended by itself");
        }
        throw error;
      }
      const page = explorerPageSchema.safeParse(answer.page);
      if (answer.ok !== true || !page.success) {
        throw new Error(
          `The browser gave no page: ${reasonOf(answer) || "its answer could not be read"}`,
        );
      }
      return page.data;
    },
  };
}
