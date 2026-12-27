import type { EventBus } from "@ai-office/events";
import type { GitHubApp } from "@ai-office/github";
import {
  inDecisionOrder,
  jointBatchActions,
  mergeActions,
  mergeWatchActions,
  plainLine,
  spendCapActions,
  tokenCapActions,
  type LargerScreen,
  type OpenDecision,
  type OpenDecisionDetail,
} from "@ai-office/shared";

import { openAiAccountsAction } from "../ai-accounts/no-account-left.ts";
import { reauthenticateAction } from "../ai-accounts/reauthentication.ts";
import { batchOfNotice } from "../batches/batches.ts";
import type { BatchRecord, BatchStore, PlanRecord } from "../batches/store.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { openInRound } from "../grilling/session.ts";
import type { GrillingStore } from "../grilling/store.ts";
import type { TriageStore } from "../manager/triage-store.ts";
import {
  changedLines,
  generatedRules,
  markedGenerated,
  ownerOnlyPathChanged,
} from "../merge/owner-only-paths.ts";
import { noticeBody } from "../notices/body.ts";
import type { Notices } from "../notices/notices.ts";
import type { NoticeRecord } from "../notices/store.ts";

// Open Decisions (Manager Screen PRD, FR-481 to FR-483; Phone PRD, FR-506
// to FR-511): what waits for the Owner on a Floor, each once. Its open
// action Notices, Plans awaiting approval, a Grilling round awaiting
// answers, and issues at `needs-human` that no Notice asks about. Each has
// an address of its own, and says when it stops other work: a Plan holds its
// whole Batch, a cap, an AI Account or a broken branch holds the Floor, and
// an issue holds those that wait for it. Reading one decides nothing.
//
// Everything is plain code, from AI Office's own records and the issues'
// labels. Titles somebody else wrote are one plain line of text, and never
// become a button.

/** Notice actions that say other work has stopped until one is taken. */
const stopsWork: ReadonlySet<string> = new Set([
  ...Object.values(tokenCapActions),
  ...Object.values(spendCapActions),
  ...Object.values(mergeWatchActions),
  ...Object.values(jointBatchActions),
  openAiAccountsAction,
  reauthenticateAction,
]);

export interface OpenDecisionsOptions {
  readonly floors: Pick<FloorStore, "get" | "list">;
  readonly notices: Pick<Notices, "open">;
  readonly batches: Pick<BatchStore, "open" | "latestPlan">;
  readonly grilling: Pick<GrillingStore, "active">;
  readonly triage: Pick<TriageStore, "get">;
  /** Reads which issues are at `needs-human`, and pull requests' files. */
  readonly github?: GitHubApp;
  /** Drops what is remembered of a Floor's issues as they change. */
  readonly events: Pick<EventBus, "subscribe" | "history">;
  readonly now?: () => Date;
  readonly onError?: (error: unknown) => void;
}

export interface OpenDecisions {
  /** A Floor's, those that stop other work first, then the oldest. */
  list(floorId: string): Promise<OpenDecision[]>;
  /** Every Floor's in use, in the same order. */
  all(): Promise<OpenDecision[]>;
  /** One alone, with what merging it from a phone would miss. */
  detail(floorId: string, id: string): Promise<OpenDecisionDetail>;
  /** Why merging `pullRequest` needs a larger screen; null when it does not. */
  largerScreen(
    floor: FloorRecord,
    pullRequest: number,
  ): Promise<LargerScreen | null>;
  stop(): void;
}

/** How long a Floor's `needs-human` issues are remembered. */
const rememberedMs = 20_000;

interface HandedIssue {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly since: string;
}

export function createOpenDecisions(
  options: OpenDecisionsOptions,
): OpenDecisions {
  const { floors, notices, batches, grilling, triage, github } = options;
  const now = options.now ?? (() => new Date());
  const remembered = new Map<
    string,
    { readonly at: number; readonly issues: Promise<HandedIssue[]> }
  >();
  const unsubscribe = options.events.subscribe(
    ({ event }) => {
      if (event.type === "issue.label_changed") {
        remembered.delete(event.floorId);
      }
    },
    { types: ["issue.label_changed"] },
  );

  /** The Floor's open issues at `needs-human`; none when GitHub cannot say. */
  const handedToOwner = (floor: FloorRecord): Promise<HandedIssue[]> => {
    const at = now().getTime();
    const kept = remembered.get(floor.id);
    if (kept !== undefined && at - kept.at < rememberedMs) {
      return kept.issues;
    }
    const issues =
      github === undefined
        ? Promise.resolve([])
        : github
            .repository(floor.repository)
            .listIssues({ labels: ["needs-human"] })
            .then((listed) =>
              listed.map((issue) => ({
                number: issue.number,
                title: plainLine(issue.title),
                url: issue.htmlUrl,
                since:
                  issue.updatedAt ?? issue.createdAt ?? now().toISOString(),
              })),
            )
            .catch((error: unknown) => {
              options.onError?.(error);
              remembered.delete(floor.id);
              return [];
            });
    remembered.set(floor.id, { at, issues });
    return issues;
  };

  /** Whether other issues of an open Batch wait for this one. */
  const holdsOthers = (
    issue: number,
    open: readonly {
      readonly batch: BatchRecord;
      readonly plan: PlanRecord | undefined;
    }[],
  ): boolean =>
    open.some(
      ({ batch, plan }) =>
        batch.status === "in_progress" &&
        plan !== undefined &&
        plan.items.some((item) => item.issue === issue) &&
        (batch.onePullRequest
          ? plan.items.length > 1
          : plan.items.some(({ dependsOn }) => dependsOn.includes(issue))),
    );

  const ofFloor = async (floor: FloorRecord): Promise<OpenDecision[]> => {
    const [asking, open, session, handed] = await Promise.all([
      notices.open({ floorId: floor.id }),
      batches.open(floor.id).then((all) =>
        Promise.all(
          all.map(async (batch) => ({
            batch,
            plan: await batches.latestPlan(batch.id),
          })),
        ),
      ),
      grilling.active(floor.id),
      handedToOwner(floor),
    ]);
    const base = {
      floorId: floor.id,
      floorName: floor.name,
      notice: null,
      plan: null,
      round: null,
      issue: null,
    };
    const atOwner = new Set(handed.map(({ number }) => number));
    const decisions: OpenDecision[] = [];

    const waitingPlans = open.filter(
      ({ batch }) => batch.status === "awaiting_approval",
    );
    for (const { batch, plan } of waitingPlans) {
      if (plan === undefined) {
        continue;
      }
      const issues = plan.items.map(({ issue }) => issue);
      decisions.push({
        ...base,
        id: `plan:${String(batch.id)}`,
        line: `A Plan for ${String(issues.length)} ${issues.length === 1 ? "issue" : "issues"} waits for you to approve it.`,
        blocking: true,
        since: plan.createdAt.toISOString(),
        plan: {
          batchId: batch.id,
          version: plan.version,
          issues,
          summary: plan.summary,
          onePullRequest: batch.onePullRequest,
        },
      });
    }

    const covered = new Set<number>();
    const issueOf = async (
      number: number,
      url: string,
      notice?: NoticeRecord,
    ): Promise<OpenDecision["issue"]> => {
      const record = await triage.get(floor.id, number);
      const asked =
        record?.status === "waiting" &&
        (notice === undefined || record.noticeId === notice.id);
      const toMerge =
        notice?.actions.some(
          ({ id }) => id === mergeActions.approveAndMerge,
        ) === true;
      return {
        number,
        url,
        answer: asked
          ? "questions"
          : toMerge || atOwner.has(number)
            ? "send_back"
            : null,
        questions: asked ? [...(record.questions ?? [])] : [],
      };
    };
    // The newest Notice about one pull request, or one issue handed over,
    // stands for the rest: each thing that waits is there once.
    const seen = new Set<string>();
    for (const notice of asking) {
      if (notice.kind !== "action" || batchOfNotice(notice) !== undefined) {
        continue;
      }
      const subject = `${notice.actions.map(({ id }) => id).join()}|${String(notice.issue?.number ?? "")}|${String(notice.pullRequest?.number ?? "")}`;
      if (
        (notice.issue !== null || notice.pullRequest !== null) &&
        seen.has(subject)
      ) {
        continue;
      }
      seen.add(subject);
      if (notice.issue !== null) {
        covered.add(notice.issue.number);
      }
      decisions.push({
        ...base,
        id: `notice:${notice.id}`,
        line: plainLine(notice.title),
        blocking:
          notice.actions.some(({ id }) => stopsWork.has(id)) ||
          (notice.issue !== null && holdsOthers(notice.issue.number, open)),
        since: notice.createdAt.toISOString(),
        notice: noticeBody(notice),
        issue:
          notice.issue === null
            ? null
            : await issueOf(notice.issue.number, notice.issue.url, notice),
      });
    }

    if (session !== undefined) {
      const questions = openInRound(session).length;
      if (questions > 0 || session.awaitingConfirmation) {
        decisions.push({
          ...base,
          id: `round:${String(session.id)}`,
          line:
            questions > 0
              ? `${String(questions)} ${questions === 1 ? "question waits" : "questions wait"} for your answer${session.topic === "" ? "" : `, about: ${plainLine(session.topic, 100)}`}`
              : `Your answers are in: confirm them${session.topic === "" ? "" : `, about: ${plainLine(session.topic, 100)}`}`,
          blocking: false,
          since: session.updatedAt.toISOString(),
          round: {
            sessionId: session.id,
            round: session.round,
            openQuestions: questions,
          },
        });
      }
    }

    for (const issue of handed) {
      if (covered.has(issue.number)) {
        continue;
      }
      const [handedAt] = await options.events.history({
        filter: {
          floorId: floor.id,
          issue: issue.number,
          types: ["issue.label_changed"],
        },
        limit: 1,
      });
      decisions.push({
        ...base,
        id: `issue:${String(issue.number)}`,
        line: `#${String(issue.number)} ${issue.title} is blocked and waits for you.`,
        blocking: holdsOthers(issue.number, open),
        since: (handedAt?.occurredAt ?? new Date(issue.since)).toISOString(),
        issue: await issueOf(issue.number, issue.url),
      });
    }
    return inDecisionOrder(decisions);
  };

  const list = async (floorId: string): Promise<OpenDecision[]> => {
    const floor = await floors.get(floorId);
    return floor === undefined || floor.archivedAt !== null
      ? []
      : ofFloor(floor);
  };

  /** What a pull request changes, and why it needs a larger screen. */
  const changesOf = async (
    floor: FloorRecord,
    number: number,
  ): Promise<Pick<OpenDecisionDetail, "changes" | "largerScreen">> => {
    try {
      if (github === undefined) {
        throw new Error("No GitHub App is set up.");
      }
      const client = github.repository(floor.repository);
      const [pullRequest, files] = await Promise.all([
        client.getPullRequest(number),
        client.listPullRequestFiles(number),
      ]);
      const rules =
        floor.changedLinesLimit === null
          ? []
          : generatedRules(
              (await client
                .getFileContent(".gitattributes", pullRequest.base)
                .catch(() => undefined)) ?? "",
            );
      const lines = changedLines(files, (path) => markedGenerated(rules, path));
      const changed = ownerOnlyPathChanged(files, floor.ownerOnlyPaths);
      const reasons = [
        ...(floor.changedLinesLimit !== null && lines > floor.changedLinesLimit
          ? [
              `it changes ${lines.toLocaleString("en-GB")} lines, over this Floor's limit of ${floor.changedLinesLimit.toLocaleString("en-GB")}`,
            ]
          : []),
        ...(changed === undefined
          ? []
          : [
              `it changes ${plainLine(changed.path, 120)}, an Owner-only Path of this Floor`,
            ]),
      ];
      return {
        largerScreen:
          reasons.length === 0
            ? null
            : {
                reason: `Merging this needs a larger screen, to read the changes: ${reasons.join(", and ")}.`,
              },
        changes: {
          title: plainLine(pullRequest.title),
          files: files.length,
          additions: files.reduce(
            (sum, file) => sum + (file.additions ?? 0),
            0,
          ),
          deletions: files.reduce(
            (sum, file) => sum + (file.deletions ?? 0),
            0,
          ),
        },
      };
    } catch (error) {
      options.onError?.(error);
      return {
        largerScreen: {
          reason:
            "Merging this needs a larger screen: its changed files could not be read, so AI Office cannot say how risky it is.",
        },
        changes: null,
      };
    }
  };

  return {
    list,
    async all() {
      const each = await Promise.all(
        (await floors.list())
          .filter(({ archivedAt }) => archivedAt === null)
          .map(ofFloor),
      );
      return inDecisionOrder(each.flat());
    },
    async detail(floorId, id) {
      const decision =
        (await list(floorId)).find((each) => each.id === id) ?? null;
      const floor = await floors.get(floorId);
      const pullRequest = decision?.notice?.pullRequest;
      const merges =
        decision?.notice?.actions.some(
          ({ id: action }) => action === mergeActions.approveAndMerge,
        ) === true;
      return {
        decision,
        ...(floor === undefined || pullRequest == null || !merges
          ? { largerScreen: null, changes: null }
          : await changesOf(floor, pullRequest.number)),
      };
    },
    largerScreen: async (floor, pullRequest) =>
      (await changesOf(floor, pullRequest)).largerScreen,
    stop() {
      unsubscribe();
    },
  };
}
