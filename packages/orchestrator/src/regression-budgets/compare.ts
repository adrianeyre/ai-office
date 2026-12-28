import {
  budgetKindNames,
  speedMs,
  speedPercent,
  type BudgetFinding,
  type BundleMeasure,
  type PageMeasure,
  type PageViolation,
} from "@ai-office/shared";

import { codeSpan } from "../test-strength/report.ts";

// What a pull request does to the Regression Budgets (their PRD, FR-549 to
// FR-554), from what was measured on each side: fixed rules, no Model. The
// paths, selectors and rules named are what the repository's own code
// printed, so they are quoted.

/** The two limits a bundle must both pass to block (FR-549). */
export interface BundleLimits {
  readonly percent: number;
  readonly kb: number;
}

/** The most causes one finding names. */
const maxCauses = 10;

const cut = (text: string, most: number): string =>
  text.length <= most ? text : `${text.slice(0, most - 1)}…`;

const oneLine = (text: string): string =>
  text.replaceAll(/[\s\p{Cc}]+/gu, " ").trim();

const quoted = (text: string, most = 200): string =>
  codeSpan(cut(oneLine(text), most));

/** Bytes in kB, of 1,000, with one decimal below 100. */
const kb = (bytes: number): string => {
  const many = bytes / 1000;
  return `${many < 100 ? String(Math.round(many * 10) / 10) : Math.round(many).toLocaleString("en-GB")} kB`;
};

const percentOf = (more: number, of: number): string =>
  `${String(Math.round((more / of) * 1000) / 10)}%`;

const and = (items: readonly string[]): string =>
  new Intl.ListFormat("en-GB").format(items);

export const notMeasured = (
  kind: BudgetFinding["kind"],
  reason: string,
): BudgetFinding => ({
  kind,
  verdict: "not_measured",
  text: cut(`${budgetKindNames[kind]} was not measured: ${reason}.`, 1000),
  causes: [],
});

/**
 * Whether part of a file's name is a hash of its content: eight or more
 * characters with a digit, or with both cases, which a word has neither of.
 */
const isHash = (part: string): boolean =>
  /\d/.test(part) || (/[a-z]/.test(part) && /[A-Z]/.test(part));

/**
 * A built file's path without the hash in its name (FR-550), so the same
 * file is found on both sides: `assets/index-B3kd9_Ls.js` is
 * `assets/index.js`.
 */
export function withoutHash(path: string): string {
  const slash = path.lastIndexOf("/") + 1;
  const name = path
    .slice(slash)
    // Vite's own: eight characters, which may be a dash or an underscore.
    .replace(/[-.]([\w-]{8})(?=\.[a-z.]+$)/, (all, hash: string) =>
      isHash(hash) ? "" : all,
    )
    .replaceAll(/[-._]([A-Za-z0-9]{8,64})(?=[-._])/g, (all, hash: string) =>
      isHash(hash) ? "" : all,
    );
  return `${path.slice(0, slash)}${name}`;
}

const sizes = (bundle: BundleMeasure): Map<string, number> => {
  const byName = new Map<string, number>();
  for (const { path, bytes } of bundle.files) {
    const name = withoutHash(path);
    byName.set(name, (byName.get(name) ?? 0) + bytes);
  }
  return byName;
};

const total = (bundle: BundleMeasure): number =>
  bundle.files.reduce((sum, { bytes }) => sum + bytes, 0);

/** Bundle size (FR-549, FR-550). */
export function compareBundles(
  before: BundleMeasure,
  after: BundleMeasure,
  limits: BundleLimits,
): BudgetFinding {
  const [was, is] = [total(before), total(after)];
  const grew = is - was;
  const finding = (
    verdict: BudgetFinding["verdict"],
    text: string,
    causes: readonly string[] = [],
  ): BudgetFinding => ({ kind: "bundle", verdict, text, causes: [...causes] });
  if (grew === 0) {
    return finding("within", `Bundle size is unchanged, at ${kb(is)} gzipped.`);
  }
  if (grew < 0) {
    return finding(
      "within",
      `Bundle size shrank by ${kb(-grew)} (${percentOf(-grew, was)}), to ${kb(is)} gzipped.`,
    );
  }
  const how = `Bundle size grew by ${kb(grew)}${was === 0 ? "" : ` (${percentOf(grew, was)})`}`;
  // Past both limits, or it is within them.
  if (grew * 100 <= was * limits.percent || grew <= limits.kb * 1000) {
    return finding("within", `${how}, to ${kb(is)} gzipped.`);
  }
  const old = sizes(before);
  const grown = [...sizes(after)]
    .map(([path, bytes]) => ({ path, bytes, was: old.get(path) }))
    .map((file) => ({ ...file, grew: file.bytes - (file.was ?? 0) }))
    .filter((file) => file.grew > 0)
    .sort((a, b) => b.grew - a.grew || a.path.localeCompare(b.path));
  return finding(
    "blocked",
    `${how}, past ${String(limits.percent)}% and ${String(limits.kb)} kB: from ${kb(was)} to ${kb(is)} gzipped.`,
    grown
      .slice(0, maxCauses)
      .map((file) =>
        file.was === undefined
          ? `${quoted(file.path)} is new: ${kb(file.bytes)}.`
          : `${quoted(file.path)} grew by ${kb(file.grew)}, from ${kb(file.was)} to ${kb(file.bytes)}.`,
      ),
  );
}

type Element = PageViolation["elements"][number];

/**
 * The elements that break a rule and did not before: each that did accounts
 * for one now, found by its selector, or by its own HTML should it have
 * moved.
 */
const newElements = (
  before: readonly Element[],
  after: readonly Element[],
): Element[] => {
  const known = [...before];
  const unmatched = (
    elements: readonly Element[],
    same: (a: Element, b: Element) => boolean,
  ): Element[] =>
    elements.filter((element) => {
      const at = known.findIndex((each) => same(each, element));
      if (at !== -1) {
        known.splice(at, 1);
      }
      return at === -1;
    });
  return unmatched(
    unmatched(
      unmatched(after, (a, b) => a.target === b.target && a.html === b.html),
      (a, b) => a.html === b.html,
    ),
    (a, b) => a.target === b.target,
  );
};

/** Whether the page is there to look at. */
const there = ({ status }: PageMeasure): boolean =>
  status !== null && status < 400;

const answered = ({ status }: PageMeasure): string =>
  status === null ? "did not load" : `answered ${String(status)}`;

/** Each page with both its sides. */
const paired = (
  before: readonly PageMeasure[],
  after: readonly PageMeasure[],
) =>
  after.map((page) => ({
    page,
    old: before.find(({ path }) => path === page.path),
  }));

/** Accessibility (FR-551). */
export function compareAccessibility(
  before: readonly PageMeasure[],
  after: readonly PageMeasure[],
): BudgetFinding {
  const skipped: string[] = [];
  const causes: string[] = [];
  let checked = 0;
  let found = 0;
  let known = 0;
  for (const { page, old } of paired(before, after)) {
    if (!there(page)) {
      skipped.push(`${quoted(page.path)} ${answered(page)}`);
      continue;
    }
    // One the default branch does not have starts with none; one that is
    // broken there cannot be told from it.
    if (old === undefined || (!there(old) && old.status !== 404)) {
      skipped.push(
        `${quoted(page.path)} ${old === undefined ? "was not loaded" : answered(old)} on the default branch`,
      );
      continue;
    }
    checked += 1;
    const had = there(old) ? old.violations : [];
    for (const { rule, impact, help, elements } of page.violations) {
      const fresh = newElements(
        had.find((each) => each.rule === rule)?.elements ?? [],
        elements,
      );
      found += fresh.length;
      known += elements.length - fresh.length;
      causes.push(
        ...fresh.map(
          ({ target }) =>
            `${quoted(page.path)}: ${quoted(rule, 60)} (${impact}), ${cut(oneLine(help), 80).replaceAll(/[`<>[\]*_@#|\\]/g, "")}, at ${quoted(target, 150)}.`,
        ),
      );
    }
  }
  const notes = [
    ...(known === 0
      ? []
      : [
          `The ${String(known)} the default branch already has ${known === 1 ? "is" : "are"} not counted.`,
        ]),
    ...(skipped.length === 0
      ? []
      : [`Not checked: ${skipped.slice(0, maxCauses).join("; ")}.`]),
  ];
  if (checked === 0) {
    return notMeasured("accessibility", skipped.join("; "));
  }
  const pages = `${String(checked)} ${checked === 1 ? "page" : "pages"}`;
  return {
    kind: "accessibility",
    verdict: found === 0 ? "within" : "blocked",
    text: cut(
      [
        found === 0
          ? `Accessibility: no new serious or critical violation on ${pages}.`
          : `Accessibility: ${String(found)} new serious or critical ${found === 1 ? "violation" : "violations"} on ${pages}.`,
        ...notes,
      ].join(" "),
      1000,
    ),
    causes: causes
      .slice(0, maxCauses)
      .concat(
        causes.length > maxCauses
          ? [`And ${String(causes.length - maxCauses)} more.`]
          : [],
      ),
  };
}

export const median = (values: readonly number[]): number | undefined => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle];
  const lower = sorted[sorted.length % 2 === 0 ? middle - 1 : middle];
  return upper === undefined || lower === undefined
    ? undefined
    : (upper + lower) / 2;
};

const ms = (time: number): string =>
  `${Math.round(time).toLocaleString("en-GB")} ms`;

/** Page speed (FR-552, FR-553), and whether any page could be compared. */
export function compareSpeed(
  before: readonly PageMeasure[],
  after: readonly PageMeasure[],
  blocks: boolean,
): { readonly finding: BudgetFinding; readonly measured: boolean } {
  const slower: string[] = [];
  const times: string[] = [];
  for (const { page, old } of paired(before, after)) {
    const was =
      old === undefined || !there(old) ? undefined : median(old.loads);
    const is = there(page) ? median(page.loads) : undefined;
    if (was === undefined || is === undefined) {
      continue;
    }
    times.push(`${quoted(page.path)} in ${ms(is)}, from ${ms(was)}`);
    const more = is - was;
    if (more > speedMs && more * 100 > was * speedPercent) {
      slower.push(
        `${quoted(page.path)} loads ${ms(more)}${was === 0 ? "" : ` (${percentOf(more, was)})`} slower: ${ms(is)}, from ${ms(was)}.`,
      );
    }
  }
  if (times.length === 0) {
    return {
      finding: notMeasured("speed", "no page loaded on both sides"),
      measured: false,
    };
  }
  const many = `${String(slower.length)} ${slower.length === 1 ? "page is" : "pages are"}`;
  return {
    finding: {
      kind: "speed",
      verdict: slower.length === 0 ? "within" : blocks ? "blocked" : "warning",
      text: cut(
        slower.length === 0
          ? `Page speed: ${and(times)}.`
          : `Page speed: ${many} slower by more than ${String(speedPercent)}% and ${String(speedMs)} ms${blocks ? "" : ", which only warns"}.`,
        1000,
      ),
      causes: slower,
    },
    measured: true,
  };
}
