import { createHash } from "node:crypto";

import type { GitHubApp, PullRequest } from "@ai-office/github";
import type { BudgetFinding, BudgetResult } from "@ai-office/shared";

import type { FloorRecord } from "../floors/store.ts";
import type { QualityStore } from "../quality/store.ts";
import type { ThrowawayCopies, ThrowawayCopy } from "../sandbox/throwaway.ts";
import {
  compareAccessibility,
  compareBundles,
  compareSpeed,
  notMeasured,
} from "./compare.ts";
import {
  bundleOf,
  bundleScript,
  pagesOf,
  pagesScript,
  scriptCommand,
  type BrowserPlace,
} from "./scripts.ts";

// Measuring the Regression Budgets (their PRD, FR-525 to FR-536): the pull
// request's head and the commit of the default branch it was made from are
// each built and served on a throwaway copy, and what plain code measures
// of the two is compared. Whatever cannot be measured says why and blocks
// nothing. A head measured against a commit with the same settings is never
// measured again, so it always gets the same verdict (FR-534).

export type BudgetFloor = Pick<
  FloorRecord,
  | "id"
  | "repository"
  | "setupCommand"
  | "previewCommand"
  | "previewPort"
  | "budgetBuildCommand"
  | "budgetBuildOutput"
  | "budgetPages"
  | "budgetBundlePercent"
  | "budgetBundleKb"
  | "budgetSpeedBlocks"
>;

export interface BudgetWork {
  readonly floor: BudgetFloor;
  readonly issue: number;
  readonly pullRequest: Pick<PullRequest, "number" | "base">;
  readonly branch: string;
  readonly headSha: string;
  readonly signal: AbortSignal;
}

export interface BudgetMeter {
  /** Never rejects but when stopped: what goes wrong is in the result. */
  measure(work: BudgetWork): Promise<BudgetResult>;
}

export interface BudgetMeterOptions {
  readonly github: GitHubApp;
  readonly copies: ThrowawayCopies;
  readonly store: Pick<QualityStore, "budgets" | "recordBudgets">;
  /** Where the browser is; the sandbox image's own by default. */
  readonly browser?: BrowserPlace;
  readonly now?: () => Date;
}

/** How long one side's setup and build have, and then its pages. */
export const budgetStepMinutes = 15;
const stepMs = budgetStepMinutes * 60_000;

type Side = "the default branch" | "the pull request";

const reasonOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error))
    .replaceAll(/[\s`]+/g, " ")
    .trim()
    .slice(0, 300);

/** What the settings make of a verdict, for its key (FR-534). */
export const settingsKey = (floor: BudgetFloor): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        floor.setupCommand,
        floor.previewCommand,
        floor.previewPort,
        floor.budgetBuildCommand,
        floor.budgetBuildOutput,
        floor.budgetPages,
        floor.budgetBundlePercent,
        floor.budgetBundleKb,
        floor.budgetSpeedBlocks,
      ]),
    )
    .digest("hex");

/** Why a step of one side did not work; undefined when it did. */
const failed = async (
  copy: ThrowawayCopy,
  command: string,
  what: string,
  side: Side,
  end: number,
): Promise<string | undefined> => {
  if (command.trim() === "") {
    return undefined;
  }
  const ran = await copy.run(command, {
    timeoutMs: Math.max(1000, end - Date.now()),
  });
  return ran.status === "timed_out"
    ? `the ${what} took longer than ${String(budgetStepMinutes)} minutes on ${side}`
    : ran.exitCode === 0
      ? undefined
      : `the ${what} fails on ${side}`;
};

const builds = (floor: BudgetFloor): boolean =>
  floor.budgetBuildCommand.trim() !== "" &&
  floor.budgetBuildOutput.trim() !== "";
const serves = (floor: BudgetFloor): boolean =>
  floor.previewCommand.trim() !== "" && floor.previewPort !== null;

const noBuild = "this Floor has no build command with the folder it builds to";
const noPage =
  "there is no web page to measure, as this Floor has no Start command and Port";

const none = (floor: BudgetFloor, reason: string): BudgetFinding[] => [
  notMeasured("bundle", builds(floor) ? reason : noBuild),
  notMeasured("accessibility", serves(floor) ? reason : noPage),
  notMeasured("speed", serves(floor) ? reason : noPage),
];
/** What was measured of both sides, or why it was not. */
const both = <Kind extends object>(
  before: Kind | string | undefined,
  after: Kind | string | undefined,
  missing: string,
):
  | { readonly before: Kind; readonly after: Kind }
  | { readonly reason: string } =>
  before === undefined || after === undefined
    ? { reason: missing }
    : typeof before === "string"
      ? { reason: before }
      : typeof after === "string"
        ? { reason: after }
        : { before, after };

export function createBudgetMeter(options: BudgetMeterOptions): BudgetMeter {
  const { store } = options;
  const now = options.now ?? (() => new Date());

  /** What is measured of a side; each in words when it cannot be. */
  const measureSide = async (
    work: BudgetWork,
    copy: ThrowawayCopy,
    side: Side,
  ) => {
    const { floor } = work;
    const end = Date.now() + stepMs;
    const setup = await failed(
      copy,
      floor.setupCommand,
      "setup command",
      side,
      end,
    );
    const build =
      setup ??
      (await failed(copy, floor.budgetBuildCommand, "build", side, end));
    const bundle = async () => {
      if (build !== undefined) {
        return build;
      }
      const ran = await copy.run(scriptCommand, {
        timeoutMs: 120_000,
        stdin: bundleScript(floor.budgetBuildOutput),
      });
      const found = ran.status === "ran" ? bundleOf(ran.output) : undefined;
      return found === undefined
        ? `the files of the build could not be read on ${side}`
        : !found.found
          ? `the build left no folder \`${floor.budgetBuildOutput}\` on ${side}`
          : found;
    };
    const pages = async () => {
      // A Start command may serve what is built, so it needs the build.
      if (build !== undefined) {
        return build;
      }
      const ran = await copy.run(scriptCommand, {
        timeoutMs: stepMs,
        stdin: pagesScript({
          command: floor.previewCommand,
          port: floor.previewPort ?? 0,
          pages: floor.budgetPages,
          ...(options.browser === undefined
            ? {}
            : { browser: options.browser }),
        }),
      });
      if (ran.status === "timed_out") {
        return `loading the pages took longer than ${String(budgetStepMinutes)} minutes on ${side}`;
      }
      const found = pagesOf(ran.output);
      return found === undefined
        ? `the pages could not be loaded on ${side}`
        : found.status === "not_started"
          ? `${reasonOf(found.reason)}, on ${side}`
          : found.pages;
    };
    return {
      bundle: builds(floor) ? await bundle() : undefined,
      pages: serves(floor) ? await pages() : undefined,
    };
  };

  const compare = async (
    work: BudgetWork,
    baseSha: string,
  ): Promise<{ findings: BudgetFinding[]; speedMeasured: boolean }> => {
    const { floor, signal } = work;
    const open: ThrowawayCopy[] = [];
    try {
      const copyOf = async (branch: string, sha: string) => {
        const copy = await options.copies.open({
          repository: floor.repository,
          branch,
          sha,
          purpose: "regression-budgets",
          signal,
        });
        open.push(copy);
        return copy;
      };
      // One after the other, so neither slows the other's pages down.
      const before = await measureSide(
        work,
        await copyOf(work.pullRequest.base, baseSha),
        "the default branch",
      );
      const after = await measureSide(
        work,
        await copyOf(work.branch, work.headSha),
        "the pull request",
      );
      const bundles = both(before.bundle, after.bundle, noBuild);
      const bundle =
        "reason" in bundles
          ? notMeasured("bundle", bundles.reason)
          : bundles.before.files.length + bundles.after.files.length === 0
            ? notMeasured(
                "bundle",
                "the build left no JavaScript, CSS or WebAssembly",
              )
            : compareBundles(bundles.before, bundles.after, {
                percent: floor.budgetBundlePercent,
                kb: floor.budgetBundleKb,
              });
      const pages = both(before.pages, after.pages, noPage);
      if ("reason" in pages) {
        return {
          findings: [
            bundle,
            notMeasured("accessibility", pages.reason),
            notMeasured("speed", pages.reason),
          ],
          speedMeasured: false,
        };
      }
      const speed = compareSpeed(
        pages.before,
        pages.after,
        floor.budgetSpeedBlocks,
      );
      return {
        findings: [
          bundle,
          compareAccessibility(pages.before, pages.after),
          speed.finding,
        ],
        speedMeasured: speed.measured,
      };
    } finally {
      await Promise.all(open.map((copy) => copy.close()));
    }
  };

  return {
    async measure(work) {
      const { floor, issue, pullRequest, headSha, signal } = work;
      let baseSha: string;
      try {
        const { mergeBase } = await options.github
          .repository(floor.repository)
          .compareBranches(pullRequest.base, headSha);
        baseSha = mergeBase.sha;
      } catch (error) {
        signal.throwIfAborted();
        // Nothing to keep it by: it is measured the next time.
        return {
          headSha,
          baseSha: headSha,
          findings: none(
            floor,
            `the commit it was made from could not be read: ${reasonOf(error)}`,
          ),
        };
      }
      const key = {
        floorId: floor.id,
        issue,
        headSha,
        baseSha,
        settings: settingsKey(floor),
      };
      const kept = await store.budgets(key);
      if (kept !== undefined) {
        return { headSha, baseSha, findings: kept.findings };
      }
      const { findings, speedMeasured } = await compare(work, baseSha).catch(
        (error: unknown) => {
          signal.throwIfAborted();
          return {
            findings: none(floor, reasonOf(error)),
            speedMeasured: false,
          };
        },
      );
      signal.throwIfAborted();
      await store.recordBudgets({
        ...key,
        pullRequest: pullRequest.number,
        findings,
        speedMeasured,
        createdAt: now(),
      });
      return { headSha, baseSha, findings };
    },
  };
}
