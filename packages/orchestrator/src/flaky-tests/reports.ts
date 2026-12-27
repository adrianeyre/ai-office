import { readZip } from "./zip.ts";

// A test runner's own report (Flaky Test Quarantine PRD, FR-511, FR-512):
// JUnit XML, and the JSON of Vitest, Jest and Playwright. Which tests
// passed, failed, or failed and then passed when retried, each named by its
// file and its full name. Whatever CI ran wrote it, so it is untrusted
// text: it is read as data, no entity is defined by it, and what fails in
// it without a test's name to it is never lost.

export interface TestReport {
  /** Each test's name, with how it ended. A name may be there twice. */
  readonly tests: readonly {
    readonly name: string;
    readonly result: "passed" | "failed" | "flaky";
  }[];
  /**
   * Something failed that is no test: a file that did not load, or a count
   * that names no test. No Quarantine covers it (FR-517).
   */
  readonly otherFailures: boolean;
}

export const maxTestName = 1000;

/** The checkout's own path on a GitHub Actions runner, on any system. */
const checkout =
  /^(?:\/home\/runner\/work\/[^/]+\/[^/]+\/|\/Users\/runner\/work\/[^/]+\/[^/]+\/|\/__w\/[^/]+\/[^/]+\/|[A-Z]:\/a\/[^/]+\/[^/]+\/)/;

const fileOf = (path: string): string =>
  path.replaceAll("\\", "/").replace(checkout, "").replace(/^\.\//, "");

/** A test's name: its parts that say something, each once, on one line. */
const nameOf = (parts: readonly string[]): string =>
  parts
    .map((part) => part.replaceAll(/\s+/g, " ").trim())
    .filter((part, at, all) => part !== "" && part !== all[at - 1])
    .join(" > ")
    .slice(0, maxTestName);

type Json = Readonly<Record<string, unknown>>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const listOf = (value: unknown): Json[] =>
  Array.isArray(value) ? value.filter(isObject) : [];
const textOf = (value: unknown): string =>
  typeof value === "string" ? value : "";

/** Vitest's and Jest's JSON, which share a shape. */
function vitestReport(report: Json): TestReport {
  const tests: { name: string; result: "passed" | "failed" }[] = [];
  let otherFailures = false;
  for (const file of listOf(report["testResults"])) {
    const path = fileOf(textOf(file["name"]));
    let failed = 0;
    for (const test of listOf(file["assertionResults"])) {
      const status = test["status"];
      if (status !== "passed" && status !== "failed") {
        continue;
      }
      failed += status === "failed" ? 1 : 0;
      const ancestors = Array.isArray(test["ancestorTitles"])
        ? test["ancestorTitles"].map(textOf)
        : [];
      tests.push({
        name: nameOf([path, ...ancestors, textOf(test["title"])]),
        result: status,
      });
    }
    // It did not load, or something outside its tests threw.
    otherFailures ||= file["status"] === "failed" && failed === 0;
  }
  const failed = tests.filter(({ result }) => result === "failed").length;
  return {
    tests,
    otherFailures:
      otherFailures ||
      (typeof report["numFailedTests"] === "number" &&
        report["numFailedTests"] > failed) ||
      (report["success"] === false && failed === 0),
  };
}

/** Playwright's JSON: suites within suites, each spec run in projects. */
function playwrightReport(report: Json): TestReport {
  const tests: { name: string; result: "passed" | "failed" | "flaky" }[] = [];
  const walk = (suite: Json, titles: readonly string[], file: string): void => {
    const own = textOf(suite["file"]) || file;
    const title = textOf(suite["title"]);
    const within = title === "" || title === own ? titles : [...titles, title];
    for (const spec of listOf(suite["specs"])) {
      for (const test of listOf(spec["tests"])) {
        const status = test["status"];
        if (
          status !== "expected" &&
          status !== "unexpected" &&
          status !== "flaky"
        ) {
          continue;
        }
        tests.push({
          name: nameOf([
            fileOf(textOf(spec["file"]) || own),
            // A test is another one in another browser.
            textOf(test["projectName"]),
            ...within,
            textOf(spec["title"]),
          ]),
          result:
            status === "expected"
              ? "passed"
              : status === "flaky"
                ? "flaky"
                : "failed",
        });
      }
    }
    for (const inner of listOf(suite["suites"])) {
      walk(inner, within, own);
    }
  };
  for (const suite of listOf(report["suites"])) {
    walk(suite, [], "");
  }
  return { tests, otherFailures: listOf(report["errors"]).length > 0 };
}

const entities: Readonly<Record<string, string>> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};
/** The five entities XML has, and characters by number; no other. */
const unescaped = (text: string): string =>
  text.replaceAll(
    /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]+));/gi,
    (all, hex?: string, decimal?: string, name?: string) => {
      if (name !== undefined) {
        return entities[name] ?? all;
      }
      const code =
        hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
      return code > 0 && code <= 0x10_ff_ff ? String.fromCodePoint(code) : all;
    },
  );

interface Tag {
  readonly name: string;
  readonly closing: boolean;
  readonly empty: boolean;
  readonly attributes: Readonly<Record<string, string>>;
}

/** What a tag starting at `at` ends with, and what it is: text, or a tag. */
const quoted = [
  // Whatever tags they quote, these are none.
  ["<!--", "-->"],
  ["<![CDATA[", "]]>"],
  ["<?", "?>"],
  ["<!", ">"],
] as const;

/**
 * Each tag of an XML document in turn, reading every character once,
 * however it is written. Undefined, at the end, when it stops in the middle
 * of one.
 */
function* tagsOf(xml: string): Generator<Tag | undefined> {
  let at = xml.indexOf("<");
  while (at !== -1) {
    const start = at;
    const kind = quoted.find(([begins]) => xml.startsWith(begins, start));
    if (kind !== undefined) {
      const ends = xml.indexOf(kind[1], start + kind[0].length);
      if (ends === -1) {
        yield undefined;
        return;
      }
      at = xml.indexOf("<", ends + kind[1].length);
      continue;
    }
    let end = start + 1;
    while (end < xml.length && xml[end] !== ">") {
      const quote = xml[end];
      if (quote === '"' || quote === "'") {
        const closes = xml.indexOf(quote, end + 1);
        end = closes === -1 ? xml.length : closes;
      }
      end += 1;
    }
    if (end >= xml.length) {
      yield undefined;
      return;
    }
    const tag = xml.slice(start + 1, end);
    const [, closing = "", name = ""] =
      /^(\/?)([\w:.-]{0,100})/.exec(tag) ?? [];
    yield {
      name,
      closing: closing === "/",
      empty: tag.endsWith("/"),
      attributes: Object.fromEntries(
        [
          ...tag.matchAll(/\s([\w:.-]{1,100})\s*=\s*(?:"([^"]*)"|'([^']*)')/g),
        ].map(([, key = "", double, single]) => [
          key,
          unescaped(double ?? single ?? ""),
        ]),
      ),
    };
    at = xml.indexOf("<", end + 1);
  }
}

/** JUnit XML, as most runners write it. */
function junitReport(xml: string): TestReport | undefined {
  const tests: { name: string; result: "passed" | "failed" | "flaky" }[] = [];
  const files: string[] = [];
  let seen = false;
  let otherFailures = false;
  /** What the outermost suites count as failing. */
  let counted = 0;
  let test:
    | {
        readonly name: string;
        failed: boolean;
        retried: boolean;
        skipped: boolean;
      }
    | undefined;
  const end = () => {
    if (test !== undefined && !test.skipped) {
      tests.push({
        name: test.name,
        result: test.failed ? "failed" : test.retried ? "flaky" : "passed",
      });
    }
    test = undefined;
  };
  for (const tag of tagsOf(xml)) {
    if (tag === undefined) {
      // It was cut short: what it does not say may have failed.
      otherFailures = true;
      break;
    }
    const { name, closing, empty, attributes } = tag;
    switch (name) {
      case "testsuites":
        seen = true;
        break;
      case "testsuite":
        seen = true;
        if (closing) {
          files.pop();
          break;
        }
        if (files.length === 0) {
          counted +=
            (Number(attributes["failures"]) || 0) +
            (Number(attributes["errors"]) || 0);
        }
        if (!empty) {
          files.push(attributes["file"] ?? files.at(-1) ?? "");
        }
        break;
      case "testcase":
        if (closing) {
          end();
          break;
        }
        end();
        test = {
          name: nameOf([
            fileOf(attributes["file"] ?? files.at(-1) ?? ""),
            fileOf(attributes["classname"] ?? ""),
            attributes["name"] ?? "",
          ]),
          failed: false,
          retried: false,
          skipped: false,
        };
        if (empty) {
          end();
        }
        break;
      case "failure":
      case "error":
        if (test !== undefined) {
          test.failed = true;
        } else if (!closing) {
          // A suite's own, outside any of its tests.
          otherFailures = true;
        }
        break;
      case "skipped":
        if (test !== undefined) {
          test.skipped = true;
        }
        break;
      // It failed, and passed when it was run again (Surefire's words).
      case "flakyFailure":
      case "flakyError":
        if (test !== undefined) {
          test.retried = true;
        }
        break;
      default:
    }
  }
  const failed = tests.filter(({ result }) => result === "failed").length;
  return seen
    ? { tests, otherFailures: otherFailures || counted > failed }
    : undefined;
}

/** A file's report, if it is one of those read. */
export function parseReport(
  name: string,
  text: string,
): TestReport | undefined {
  if (/\.xml$/i.test(name)) {
    return junitReport(text);
  }
  if (!/\.json$/i.test(name)) {
    return undefined;
  }
  let report: unknown;
  try {
    report = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(report)) {
    return undefined;
  }
  return Array.isArray(report["testResults"])
    ? vitestReport(report)
    : Array.isArray(report["suites"]) && isObject(report["config"])
      ? playwrightReport(report)
      : undefined;
}

/** The most of one artifact read: files, and bytes of each. */
const maxFiles = 500;
const maxFileBytes = 20 * 1024 * 1024;
const maxTotalBytes = 100 * 1024 * 1024;

/** An artifact's reports as one; undefined when it has none. */
export function reportOf(archive: Uint8Array): TestReport | undefined {
  const reports: TestReport[] = [];
  let left = maxTotalBytes;
  const files = readZip(archive).filter(({ name }) =>
    /\.(?:xml|json)$/i.test(name),
  );
  if (files.length > maxFiles) {
    // Never some of them: what fails in the rest would be lost.
    throw new Error("It has too many files to be a test report.");
  }
  for (const entry of files) {
    const content = entry.read(Math.min(maxFileBytes, left));
    left -= content.length;
    const report = parseReport(entry.name, content.toString("utf8"));
    if (report !== undefined) {
      reports.push(report);
    }
  }
  return reports.length === 0
    ? undefined
    : {
        tests: reports.flatMap(({ tests }) => tests),
        otherFailures: reports.some(({ otherFailures }) => otherFailures),
      };
}
