import type { EventBus } from "@ai-office/events";
import type { GitHubApp } from "@ai-office/github";
import {
  createRedactor,
  jointBatchActions,
  jointBatchErrorCodes,
  jointCheckAnswerSchema,
  jointPlanAnswerSchema,
  maxBatchGoalLength,
  maxJointNoteLength,
  type JointBatch,
  type JointBatchChange,
  type JointBatchErrorCode,
  type JointCheck,
  type JointIssue,
  type JointPlanDraft,
  type JointRead,
  type Redactor,
} from "@ai-office/shared";

import { modelOf } from "../agents/agents.ts";
import type { AgentRecord, AgentStore } from "../agents/store.ts";
import type { DefaultModels } from "../ai-providers/ai-providers.ts";
import type { Batches, JointBatchGate } from "../batches/batches.ts";
import type { BatchStore } from "../batches/store.ts";
import type { MergedWork, WhyThisWorkOf } from "../batches/why.ts";
import { issueRecord, issueRecordTypes } from "../batches/wrap-up.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { managerGitHub, type ManagerChatIssues } from "../manager/authority.ts";
import type { ChatRepositoryFiles } from "../manager/repository-files.ts";
import type { MergeWatch } from "../merge-watch/merge-watch.ts";
import type { ModelClient, ModelMessage } from "../models/client.ts";
import {
  NoticeOutdatedError,
  type NoticeActionHandler,
  type Notices,
} from "../notices/notices.ts";
import { positionOf } from "../pipeline/pipeline.ts";
import { parseAnswer, type ParsedAnswer } from "../review/verdict.ts";
import { createRounds } from "../rounds.ts";
import {
  checkedJointPlan,
  heldBack,
  jointFloorsOf,
  type JointFloors,
} from "./plan.ts";
import {
  concernsMessage,
  jointCheckRequest,
  jointCheckSystem,
  jointPlanRequest,
  jointPlanSystem,
  jointRetryMessage,
  readEnoughMessage,
} from "./prompt.ts";
import { jointReader } from "./reader.ts";
import type {
  JointBatchChanges,
  JointBatchRecord,
  JointBatchStore,
  JointIssueRecord,
  JointPlanItem,
  JointPlanRecord,
  NewJointPlan,
} from "./store.ts";
import {
  clip,
  heldBackNotice,
  jointDroppedNote,
  jointIssueBody,
  jointIssueNote,
  planMessage,
  planNotice,
} from "./words.ts";

// Joint Batches (their PRD, FR-323 to FR-336; ADR 0028): one Goal worked
// across several Floors, typed as "/goal across web-shop: …" in the Manager
// chat of the Floor that leads.
//
// - The Floors are read from the Owner's words by plain code, and fixed
//   there. The leading Manager reads their repositories, and no others,
//   and plans across them; each other Floor's Manager checks its own part
//   with its own Model and Gateway Key.
// - The Plan always waits for the Owner. Once approved, each Floor's issues
//   are filed on its repository and become an ordinary Batch there, worked
//   by that Floor's rules throughout.
// - What this module then adds is when an issue may start (`mayStart`):
//   once what it depends on, on any Floor, has merged into a branch that
//   Merge Watch sees green. Its Agents are told what that changed.
// - An issue that fails holds back only what depends on it. One Notice
//   offers to replan the rest or stop. Nothing merged is reverted.
//
// How each issue stands is read from GitHub every minute, and at once after
// a merge, a move to the Owner or a branch turning green. Everything is kept
// as it happens, so approving and filing carry on after a restart.

/** Why the Owner's choice was refused. */
export class JointBatchError extends Error {
  readonly code: JointBatchErrorCode;

  constructor(code: JointBatchErrorCode, message: string) {
    super(message);
    this.name = "JointBatchError";
    this.code = code;
  }
}

/** Says something in the leading Floor's Manager chat. */
type Say = (kind: "plan" | "progress" | "error", text: string) => Promise<void>;

export interface JointBatchesOptions {
  readonly store: JointBatchStore;
  readonly floors: Pick<FloorStore, "get" | "list">;
  readonly agents: Pick<AgentStore, "list">;
  readonly github: GitHubApp;
  readonly files: Pick<ChatRepositoryFiles, "read">;
  /** Each Manager's calls, with its own Gateway Key. */
  readonly models: ModelClient;
  readonly defaultModels?: () => Promise<DefaultModels>;
  /** The Agents paused at a Token Cap: a paused Manager cannot be asked. */
  readonly pausedAgents?: () => readonly string[];
  /** The Manager's one path for filing issues (ADR 0004). */
  readonly issues: Pick<ManagerChatIssues, "file">;
  readonly batches: Pick<Batches, "create" | "endJointPart" | "trigger">;
  readonly batchStore: Pick<
    BatchStore,
    "get" | "list" | "latestPlan" | "started"
  >;
  readonly mergeWatch: Pick<MergeWatch, "since">;
  readonly notices: Notices;
  readonly events: EventBus;
  /** Says something in a Floor's Manager chat, answering `replyTo`. */
  readonly chat?: (
    floorId: string,
    text: string,
    replyTo: number | null,
  ) => Promise<unknown>;
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  /** How often each is looked at; a minute otherwise. */
  readonly intervalMs?: number;
  readonly onError?: (error: unknown) => void;
}

export interface JointBatches extends JointBatchGate {
  /** The Floors the Owner's words name; or why the Goal is refused. */
  prepare(
    lead: FloorRecord,
    asked: { readonly names: readonly string[]; readonly goal: string },
  ): Promise<JointFloors>;
  /**
   * Plans a Goal across `floors`, the leading one first, saying how it goes
   * in the chat. Resolves once the Plan waits for the Owner, or cannot be
   * made: nothing is filed either way.
   */
  propose(input: {
    readonly floors: readonly FloorRecord[];
    readonly goal: string;
    readonly messageId: number | null;
    readonly say: Say;
    readonly signal: AbortSignal;
  }): Promise<void>;
  /** The Floor's, those it leads and those it is part of, newest first. */
  list(floorId: string): Promise<JointBatch[]>;
  /** Approves the Plan's latest version: its issues are filed and start. */
  approve(floorId: string, id: number, version: number): Promise<void>;
  /** Sends the Plan back with a note: the Manager plans again. */
  requestChanges(
    floorId: string,
    id: number,
    request: { readonly version: number; readonly note: string },
  ): Promise<void>;
  /** Discards the Plan: work of a version approved before carries on. */
  discard(floorId: string, id: number, version: number): Promise<void>;
  /** Plans what has not started again (FR-333). */
  replan(floorId: string, id: number): Promise<void>;
  /** Stops it: what merged stays (FR-334). */
  stopJoint(floorId: string, id: number): Promise<void>;
  /** The merged pull requests an issue depends on, for its Agents (FR-331). */
  mergedWork(floorId: string, issue: number): Promise<readonly MergedWork[]>;
  /** The issues of each Joint Batch on the Floor, made together. */
  groups(floorId: string): Promise<readonly (readonly number[])[]>;
  /** Looks at each one now. */
  check(): Promise<void>;
  start(): Promise<void>;
  trigger(): Promise<void>;
  stop(): Promise<void>;
  /** Resolves once the planning and filing under way have finished. */
  settled(): Promise<void>;
}

/** The most times a Manager is answered with what it reads. */
const maxRounds = 12;
/** The most answers that cannot be used, before a Manager is given up on. */
const maxUnusable = 3;
const maxAnswerTokens = 16_384;
/** How many of a Floor's Joint Batches its whiteboard has. */
const listSize = 20;
/** How many merged pull requests are kept, read once each. */
const maxKeptWork = 100;
/** The most characters of one merged pull request's diff that are kept. */
const maxKeptDiff = 60_000;

const reasonOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error))
    .replaceAll(/\s+/g, " ")
    .trim();

/** How the problem of one whose issues could not all be filed starts. */
const filingFailed =
  "Its issues could not all be filed yet, and AI Office tries again every minute:";

/** Why a Plan could not be made, in words for the Owner. */
class NotPlanned extends Error {}

export function createJointBatches(options: JointBatchesOptions): JointBatches {
  const { store, notices, events, mergeWatch } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  // The Managers read, comment and label with it; they merge nothing.
  const github = managerGitHub(options.github);
  const report = (error: unknown): void => {
    options.onError?.(error);
  };

  /** One change to a Joint Batch at a time. */
  const locks = new Map<number, Promise<unknown>>();
  const alone = <Value>(
    id: number,
    work: () => Promise<Value>,
  ): Promise<Value> => {
    const next = (locks.get(id) ?? Promise.resolve()).then(work, work);
    const settled: Promise<unknown> = next
      .catch(() => undefined)
      .then(() => {
        if (locks.get(id) === settled) {
          locks.delete(id);
        }
      });
    locks.set(id, settled);
    return next;
  };

  /** Planning and filing under way, which `stop` waits for. */
  const underWay = new Set<Promise<void>>();
  const inBackground = (work: () => Promise<void>): void => {
    const done: Promise<void> = work()
      .catch(report)
      .finally(() => {
        underWay.delete(done);
      });
    underWay.add(done);
  };
  /** Each planning run, to end it when the Owner stops the Joint Batch. */
  const planning = new Map<number, AbortController>();
  /** Those being stopped: nothing of theirs starts meanwhile. */
  const stopping = new Set<number>();

  const publish = async (
    joint: JointBatchRecord,
    change: JointBatchChange,
    planVersion?: number,
  ): Promise<void> => {
    for (const floorId of joint.floorIds) {
      await events.publish({
        type: "joint_batch.changed",
        version: 1,
        floorId,
        jointBatchId: joint.id,
        leadFloorId: joint.leadFloorId,
        change,
        ...(planVersion === undefined ? {} : { planVersion }),
      });
    }
  };

  const update = async (
    joint: JointBatchRecord,
    changes: JointBatchChanges,
  ): Promise<JointBatchRecord> => {
    await store.update(joint.id, changes);
    return { ...joint, ...changes };
  };

  /** Takes its Notice down, whether or not the Owner has. */
  const dismissNotice = async (
    joint: JointBatchRecord,
  ): Promise<JointBatchRecord> => {
    if (joint.noticeId === null) {
      return joint;
    }
    // Dismissed or acted on already: there is nothing to take down.
    await notices.dismiss(joint.noticeId).catch(() => undefined);
    return update(joint, { noticeId: null });
  };

  const say = async (joint: JointBatchRecord, text: string): Promise<void> => {
    await options
      .chat?.(joint.leadFloorId, text, joint.chatMessageId)
      .catch(report);
  };

  /** The Joint Batch the Floor leads: only its whiteboard has the choices. */
  const ledBy = async (
    floorId: string,
    id: number,
  ): Promise<JointBatchRecord> => {
    const joint = await store.get(id);
    if (joint?.leadFloorId !== floorId) {
      throw new JointBatchError(
        jointBatchErrorCodes.notFound,
        "The Floor leads no such Joint Batch.",
      );
    }
    return joint;
  };

  /** Its Floors, in order; throws when one is archived. */
  const floorsOf = async (
    joint: Pick<JointBatchRecord, "floorIds">,
  ): Promise<FloorRecord[]> => {
    const floors: FloorRecord[] = [];
    for (const floorId of joint.floorIds) {
      const floor = await options.floors.get(floorId);
      if (floor === undefined || floor.archivedAt !== null) {
        throw new NotPlanned(`the Floor ${floor?.name ?? floorId} is archived`);
      }
      floors.push(floor);
    }
    return floors;
  };

  /** A Floor's Manager and its Model; throws when it cannot be asked. */
  const managerOf = async (
    floor: FloorRecord,
  ): Promise<{ manager: AgentRecord; model: string }> => {
    const manager = (await options.agents.list(floor.id)).find(
      ({ role }) => role === "manager",
    );
    if (manager === undefined) {
      throw new NotPlanned(`${floor.name} has no Manager`);
    }
    const model = modelOf(manager, await options.defaultModels?.());
    const why = !manager.enabled
      ? "is paused"
      : (options.pausedAgents?.() ?? []).includes(manager.id)
        ? "is paused at a Token Cap"
        : model === undefined
          ? "has no Model"
          : undefined;
    if (why !== undefined || model === undefined) {
      throw new NotPlanned(
        `${manager.name}, ${floor.name}'s Manager, ${why ?? ""}`,
      );
    }
    return { manager, model };
  };

  /**
   * Asks a Manager until it answers with something usable, answering what
   * it asks to read of `floors`. The messages carry on from one answer to a
   * later question.
   */
  const ask = async <Answer extends { readonly decision: string }, Value>(
    asked: {
      readonly manager: AgentRecord;
      readonly model: string;
      readonly system: string;
      readonly messages: ModelMessage[];
      readonly floors: readonly FloorRecord[];
      readonly signal: AbortSignal;
    },
    parse: (
      text: string,
    ) => ParsedAnswer<
      Answer | { decision: "read"; reads: readonly JointRead[] }
    >,
    use: (answer: Answer) => ParsedAnswer<Value>,
  ): Promise<Value> => {
    const { manager, messages, signal } = asked;
    const read = jointReader({ github, files: options.files, redactor }, [
      ...asked.floors,
    ]);
    let rounds = 0;
    let unusable = 0;
    for (;;) {
      signal.throwIfAborted();
      const { text } = await options.models.complete(
        {
          agentId: manager.id,
          model: asked.model,
          system: asked.system,
          messages,
          maxTokens: maxAnswerTokens,
        },
        signal,
      );
      messages.push({ role: "assistant", content: text });
      const parsed = parse(text);
      let problem: string;
      if (parsed.ok && parsed.value.decision === "read") {
        if (rounds < maxRounds) {
          rounds += 1;
          const { reads } = parsed.value as { reads: readonly JointRead[] };
          messages.push({ role: "user", content: await read(reads) });
          continue;
        }
        problem = readEnoughMessage;
      } else {
        const used = parsed.ok ? use(parsed.value as Answer) : parsed;
        if (used.ok) {
          return used.value;
        }
        problem = jointRetryMessage(used.problem);
      }
      unusable += 1;
      if (unusable >= maxUnusable) {
        throw new NotPlanned(
          `${manager.name} gave no answer AI Office can use`,
        );
      }
      messages.push({ role: "user", content: problem });
    }
  };

  /** Every item of its versions, each as its latest version has it. */
  const itemsOf = (
    plans: readonly JointPlanRecord[],
  ): Map<number, JointPlanItem> =>
    new Map(
      plans.flatMap(({ items }) => items.map((item) => [item.key, item])),
    );

  const redactedItem = (item: JointPlanItem): JointPlanItem => ({
    ...item,
    title: redactor.redactText(item.title),
    body: redactor.redactText(item.body),
    acceptanceCriteria: item.acceptanceCriteria.map((criterion) =>
      redactor.redactText(criterion),
    ),
    files: item.files.map((file) => redactor.redactText(file)),
  });

  /** The combined Plan, once every Floor's Manager has checked its part. */
  const draftPlan = async (
    joint: JointBatchRecord,
    note: string | null,
    signal: AbortSignal,
  ): Promise<NewJointPlan> => {
    const floors = await floorsOf(joint);
    const [lead, ...others] = floors;
    if (lead === undefined) {
      throw new NotPlanned("it names no Floor");
    }
    const floorName = (floorId: string): string =>
      floors.find(({ id }) => id === floorId)?.name ?? floorId;
    const leader = await managerOf(lead);
    // Asked before anything is planned: with one who cannot be, no Plan can
    // reach the Owner (FR-327).
    const checkers = new Map<string, { manager: AgentRecord; model: string }>();
    for (const floor of others) {
      checkers.set(floor.id, await managerOf(floor));
    }

    const plans = await store.plans(joint.id);
    const items = itemsOf(plans);
    const known = (await store.issues(joint.id)).flatMap((filed) => {
      const item = items.get(filed.key);
      return item === undefined || filed.state === "dropped"
        ? []
        : [{ item, filed }];
    });
    const basis = {
      floors,
      unstarted: known
        .filter(({ filed }) => filed.state === "waiting")
        .map(({ item }) => item),
      started: known
        .filter(({ filed }) => filed.state !== "waiting")
        .map(({ filed }) => filed.key),
      nextKey: Math.max(0, ...items.keys()) + 1,
    };
    const latest = plans.at(-1);
    const conversation = {
      ...leader,
      system: jointPlanSystem({ manager: leader.manager, floors }),
      messages: [
        {
          role: "user" as const,
          content: jointPlanRequest({
            goal: joint.goal,
            floorName,
            ...(note === null || latest === undefined
              ? {}
              : { sentBack: { items: latest.items, note } }),
            ...(known.length === 0 ? {} : { known }),
          }),
        },
      ] as ModelMessage[],
      floors,
      signal,
    };
    type Drafted = { draft: JointPlanDraft; items: readonly JointPlanItem[] };
    const askPlan = (): Promise<Drafted> =>
      ask<JointPlanDraft, Drafted>(
        conversation,
        (text) => parseAnswer(text, jointPlanAnswerSchema),
        (draft) => {
          const checked = checkedJointPlan(draft, basis);
          return checked.ok
            ? {
                ok: true,
                value: { draft, items: checked.value.map(redactedItem) },
              }
            : checked;
        },
      );
    const checkPart = async (
      floor: FloorRecord,
      planned: Drafted,
    ): Promise<JointCheck> => {
      const checker = checkers.get(floor.id) ?? (await managerOf(floor));
      try {
        const concerns = await ask<
          { decision: "check"; concerns: string[] },
          readonly string[]
        >(
          {
            ...checker,
            system: jointCheckSystem({
              manager: checker.manager,
              floor,
              lead: { manager: leader.manager.name, floor: lead },
            }),
            messages: [
              {
                role: "user",
                content: jointCheckRequest({
                  goal: joint.goal,
                  floor,
                  items: planned.items,
                  floorName,
                }),
              },
            ],
            // Its own repository, and no other.
            floors: [floor],
            signal,
          },
          (text) => parseAnswer(text, jointCheckAnswerSchema),
          (answer) => ({ ok: true, value: answer.concerns }),
        );
        return {
          floorId: floor.id,
          agentId: checker.manager.id,
          manager: checker.manager.name,
          concerns: concerns.map((concern) => redactor.redactText(concern)),
        };
      } catch (error) {
        signal.throwIfAborted();
        throw new NotPlanned(
          `${checker.manager.name}, ${floor.name}'s Manager, could not check its part: ${reasonOf(error)}`,
        );
      }
    };
    const hasPart = (planned: Drafted) => (floor: FloorRecord) =>
      planned.items.some(({ floorId }) => floorId === floor.id);

    let planned: Drafted;
    try {
      planned = await askPlan();
    } catch (error) {
      signal.throwIfAborted();
      throw error instanceof NotPlanned
        ? error
        : new NotPlanned(
            `${leader.manager.name} could not be asked: ${reasonOf(error)}`,
          );
    }
    const drafted = planned;
    const checks = await Promise.all(
      others.filter(hasPart(drafted)).map((floor) => checkPart(floor, drafted)),
    );
    if (checks.some(({ concerns }) => concerns.length > 0)) {
      conversation.messages.push({
        role: "user",
        content: concernsMessage(checks, floorName),
      });
      try {
        planned = await askPlan();
      } catch (error) {
        signal.throwIfAborted();
        throw new NotPlanned(
          `${leader.manager.name} could not revise the Plan for the other Managers' concerns: ${reasonOf(error)}`,
        );
      }
      // A Floor the revision gave its first issue has its Manager's check.
      const revised = planned;
      checks.push(
        ...(await Promise.all(
          others
            .filter(hasPart(revised))
            .filter(({ id }) => !checks.some(({ floorId }) => floorId === id))
            .map((floor) => checkPart(floor, revised)),
        )),
      );
    }
    return {
      summary: redactor.redactText(planned.draft.summary),
      suggestion: redactor.redactText(planned.draft.suggestion ?? ""),
      note,
      items: planned.items,
      checks,
    };
  };

  /** Where one goes back to when a version comes to nothing. */
  const backFrom = (joint: JointBatchRecord): JointBatchRecord["status"] =>
    joint.approvedVersion === null ? "discarded" : "in_progress";

  /**
   * Plans the next version of a Joint Batch that is `planning`, and asks the
   * Owner to approve it; or says why it could not be planned.
   */
  const planNext = async (
    joint: JointBatchRecord,
    note: string | null,
    tell: Say,
    outer?: AbortSignal,
  ): Promise<void> => {
    const controller = new AbortController();
    planning.set(joint.id, controller);
    const signal =
      outer === undefined
        ? controller.signal
        : AbortSignal.any([controller.signal, outer]);
    let drafted: NewJointPlan | undefined;
    let problem = "";
    try {
      drafted = await draftPlan(joint, note, signal);
    } catch (error) {
      if (!(error instanceof NotPlanned) && !signal.aborted) {
        report(error);
      }
      problem = clip(
        redactor.redactText(
          signal.aborted ? "it was interrupted" : reasonOf(error),
        ),
        1000,
      );
    } finally {
      planning.delete(joint.id);
    }
    await alone(joint.id, async () => {
      const current = await store.get(joint.id);
      if (current?.status !== "planning") {
        // Stopped meanwhile.
        return;
      }
      if (drafted === undefined) {
        await notPlanned(current, problem);
        await tell(
          "error",
          `Joint Batch ${String(joint.id)} was not planned: ${problem}. Nothing was filed.${
            current.approvedVersion === null
              ? ""
              : " What is under way carries on as it was planned."
          }`,
        );
        return;
      }
      const plan = await store.addPlan(joint.id, drafted, now());
      const floors = await Promise.all(
        current.floorIds.map(
          async (id) => (await options.floors.get(id)) ?? { id, name: id },
        ),
      );
      const notice = await notices
        .raise(planNotice(current, plan, floors))
        .catch((error: unknown) => {
          // The whiteboard shows the Plan all the same.
          report(error);
          return undefined;
        });
      await update(current, {
        status: "awaiting_approval",
        problem: null,
        noticeId: notice?.id ?? null,
        noticeAbout: null,
      });
      await publish(current, "planned", plan.version);
      await tell(
        "plan",
        planMessage({
          joint: current,
          plan,
          floorName: (id) =>
            floors.find((floor) => floor.id === id)?.name ?? id,
        }),
      );
    });
  };

  /** Keeps why a version was not planned, and goes back to the one before. */
  const notPlanned = async (
    joint: JointBatchRecord,
    problem: string,
  ): Promise<void> => {
    const plans = await store.plans(joint.id);
    await update(joint, {
      status:
        joint.approvedVersion !== null
          ? "in_progress"
          : plans.length > 0
            ? // Sent back: the Plan before it still waits.
              "awaiting_approval"
            : "not_planned",
      problem,
      noticeAbout: null,
    });
    await publish(joint, "not_planned");
  };

  const sayInChat =
    (joint: JointBatchRecord): Say =>
    (_kind, text) =>
      say(joint, text);

  const nameOf = async (floorId: string): Promise<string> =>
    (await options.floors.get(floorId))?.name ?? floorId;

  /**
   * Has each Floor work its part of the approved version (FR-329, FR-333):
   * ends what an earlier version had not started, files the issues not filed
   * yet and hands each Floor its Batch. Each step is kept, so one that fails
   * is carried on with later. Only while the Joint Batch is held (`alone`).
   */
  const carryOut = async (joint: JointBatchRecord): Promise<void> => {
    const version = joint.approvedVersion;
    if (version === null || joint.status !== "in_progress") {
      return;
    }
    const plan = (await store.plans(joint.id)).find(
      (each) => each.version === version,
    );
    if (plan === undefined) {
      return;
    }
    const planned = new Map(plan.items.map((item) => [item.key, item]));
    const earlier = (await store.issues(joint.id)).filter(
      (filed) => filed.version < version && filed.state === "waiting",
    );
    for (const { floorId, batchId } of uniqueBatches(earlier)) {
      await options.batches.endJointPart(floorId, batchId, {
        reason: `version ${String(version)} of Joint Batch ${String(joint.id)}'s Plan replaced it before it started`,
        stopWork: false,
      });
    }
    for (const filed of earlier) {
      if (await hasStarted(filed)) {
        // It started as the Owner approved: it carries on in its Batch.
        await store.putIssue({ ...filed, version, state: "working" });
      } else if (planned.has(filed.key)) {
        await store.putIssue({ ...filed, version, batchId: null });
      } else {
        await store.putIssue({ ...filed, state: "dropped" });
        await noteDropped(
          joint,
          filed,
          `version ${String(version)} of its Plan leaves it out`,
        );
      }
    }

    const floors = new Map(
      (await floorsOf(joint)).map((floor) => [floor.id, floor]),
    );
    const lead = floors.get(joint.leadFloorId);
    const manager = lead === undefined ? undefined : await managerNameOf(lead);
    const filed = new Map(
      (await store.issues(joint.id)).map((issue) => [issue.key, issue]),
    );
    for (const item of plan.items) {
      const floor = floors.get(item.floorId);
      if (filed.has(item.key) || floor === undefined || lead === undefined) {
        continue;
      }
      const created = await options.issues.file(floor.repository, {
        title: clip(item.title, 200),
        body: jointIssueBody({
          manager: manager ?? "AI Office",
          lead,
          goal: joint.goal,
          item,
          blockedBy: item.dependsOn.flatMap((key) => {
            const on = filed.get(key);
            const repository =
              on === undefined ? undefined : floors.get(on.floorId)?.repository;
            return on === undefined || repository === undefined
              ? []
              : [
                  on.floorId === floor.id
                    ? `#${String(on.issue)}`
                    : `${repository}#${String(on.issue)}`,
                ];
          }),
        }),
        note: jointIssueNote(joint.id, version),
      });
      const issue: JointIssueRecord = {
        jointBatchId: joint.id,
        key: item.key,
        version,
        floorId: floor.id,
        issue: created.number,
        url: created.htmlUrl,
        batchId: null,
        state: "waiting",
        pullRequest: null,
        mergeSha: null,
      };
      await store.putIssue(issue);
      filed.set(item.key, issue);
    }

    for (const floor of floors.values()) {
      const part = plan.items.flatMap((item) => {
        const issue = filed.get(item.key);
        return issue?.floorId === floor.id &&
          issue.batchId === null &&
          issue.state === "waiting"
          ? [{ item, issue }]
          : [];
      });
      if (part.length === 0) {
        continue;
      }
      const inPart = new Map(
        part.map(({ item, issue }) => [item.key, issue.issue]),
      );
      const batchId =
        (await batchHolding(
          floor.id,
          part.map(({ issue }) => issue.issue),
        )) ??
        (
          await options.batches.create(floor.id, [], undefined, {
            joint: {
              jointBatchId: joint.id,
              goal: joint.goal,
              issues: part.map(({ item, issue }) => ({
                issue: issue.issue,
                files: item.files,
                dependsOn: item.dependsOn.flatMap(
                  (key) => inPart.get(key) ?? [],
                ),
              })),
            },
          })
        ).batch?.id;
      const held =
        batchId === undefined
          ? []
          : ((await options.batchStore.latestPlan(batchId))?.items ?? []);
      for (const { issue } of part) {
        await store.putIssue(
          held.some((item) => item.issue === issue.issue)
            ? { ...issue, batchId: batchId ?? null }
            : // Closed or taken elsewhere before its Batch could hold it.
              { ...issue, state: "failed" },
        );
      }
    }
  };

  const managerNameOf = async (
    floor: FloorRecord,
  ): Promise<string | undefined> =>
    (await options.agents.list(floor.id)).find(({ role }) => role === "manager")
      ?.name;

  const uniqueBatches = (
    issues: readonly JointIssueRecord[],
  ): { floorId: string; batchId: number }[] => [
    ...new Map(
      issues.flatMap(({ floorId, batchId }) =>
        batchId === null ? [] : [[batchId, { floorId, batchId }] as const],
      ),
    ).values(),
  ];

  const hasStarted = async (issue: JointIssueRecord): Promise<boolean> =>
    issue.batchId !== null &&
    (await options.batchStore.started(issue.batchId)).some(
      (each) => each.issue === issue.issue,
    );

  /** A Batch made for these issues before a restart, and not recorded. */
  const batchHolding = async (
    floorId: string,
    issues: readonly number[],
  ): Promise<number | undefined> => {
    for (const batch of await options.batchStore.list(floorId, listSize)) {
      const held =
        batch.status === "finished"
          ? []
          : ((await options.batchStore.latestPlan(batch.id))?.items ?? []);
      if (issues.every((issue) => held.some((item) => item.issue === issue))) {
        return batch.id;
      }
    }
    return undefined;
  };

  /** Says on GitHub that an issue filed is not worked after all. */
  const noteDropped = async (
    joint: JointBatchRecord,
    { floorId, issue }: JointIssueRecord,
    why: string,
  ): Promise<void> => {
    const floor = await options.floors.get(floorId);
    if (floor !== undefined) {
      await github
        .repository(floor.repository)
        .createComment(issue, jointDroppedNote(joint.id, why))
        .catch(report);
    }
  };

  /** How an issue stands on GitHub, and in its Batch, now. */
  const readIssue = async (
    joint: JointBatchRecord,
    floor: FloorRecord,
    kept: JointIssueRecord,
  ): Promise<JointIssueRecord> => {
    const repository = github.repository(floor.repository);
    const issue = await repository.getIssue(kept.issue);
    const record = issueRecord(
      await events.history({
        filter: {
          floorId: floor.id,
          issue: kept.issue,
          types: issueRecordTypes,
        },
        from: joint.createdAt,
      }),
    );
    const { pullRequest } = record;
    if (issue.state === "closed") {
      const pull =
        pullRequest === null
          ? undefined
          : await repository.getPullRequest(pullRequest.number);
      return pull?.merged === true
        ? {
            ...kept,
            state: "merged",
            pullRequest,
            mergeSha: pull.mergeSha ?? null,
          }
        : { ...kept, state: "failed", pullRequest };
    }
    if (await hasStarted(kept)) {
      return {
        ...kept,
        pullRequest,
        state:
          positionOf(kept.issue, issue.labels).stage === "needs-human"
            ? "failed"
            : "working",
      };
    }
    if (positionOf(kept.issue, issue.labels).stage === "needs-human") {
      return { ...kept, pullRequest, state: "failed" };
    }
    const plan =
      kept.batchId === null
        ? undefined
        : await options.batchStore.latestPlan(kept.batchId);
    // The Owner skipped it in the Manager chat.
    return plan !== undefined &&
      !plan.items.some((item) => item.issue === kept.issue)
      ? { ...kept, state: "dropped" }
      : { ...kept, pullRequest, state: "waiting" };
  };

  /** Reads how each of its issues stands; whether anything changed. */
  const refresh = async (joint: JointBatchRecord): Promise<boolean> => {
    let changed = false;
    for (const kept of await store.issues(joint.id)) {
      if (
        kept.state === "merged" ||
        kept.state === "dropped" ||
        kept.batchId === null
      ) {
        continue;
      }
      try {
        const floor = await options.floors.get(kept.floorId);
        // Work on archived Floors stops (FR-9).
        if (floor === undefined || floor.archivedAt !== null) {
          continue;
        }
        const read = await readIssue(joint, floor, kept);
        if (
          read.state !== kept.state ||
          read.pullRequest?.number !== kept.pullRequest?.number
        ) {
          await store.putIssue(read);
          changed ||= read.state !== kept.state;
        }
      } catch (error) {
        report(error);
      }
    }
    return changed;
  };

  /** Raises, renews or closes the Notice of what holds it back (FR-332). */
  const tellHeldBack = async (joint: JointBatchRecord): Promise<void> => {
    const version = joint.approvedVersion;
    if (version === null) {
      return;
    }
    const plan = (await store.plans(joint.id)).find(
      (each) => each.version === version,
    );
    const issues = await store.issues(joint.id);
    const held = heldBack(plan?.items ?? [], version, issues);
    const about =
      held.failed.length === 0
        ? null
        : held.failed.map(({ key }) => String(key)).join(",");
    if (about === joint.noticeAbout) {
      return;
    }
    const cleared = await dismissNotice(joint);
    if (about === null) {
      await update(cleared, { noticeAbout: null });
      await publish(joint, "recovered");
      return;
    }
    const names = new Map<string, string>();
    for (const floorId of joint.floorIds) {
      names.set(floorId, await nameOf(floorId));
    }
    const notice = await notices.raise(
      heldBackNotice({
        joint,
        held,
        items: plan?.items ?? [],
        issues,
        floorName: (id) => names.get(id) ?? id,
      }),
    );
    await update(cleared, { noticeId: notice.id, noticeAbout: about });
    await publish(joint, "failed");
  };

  /** Finishes it once every Batch that works it has. */
  const finishDone = async (joint: JointBatchRecord): Promise<boolean> => {
    const issues = await store.issues(joint.id);
    const plan = (await store.plans(joint.id)).find(
      ({ version }) => version === joint.approvedVersion,
    );
    const filed = new Set(issues.map(({ key }) => key));
    if (plan?.items.some(({ key }) => !filed.has(key)) !== false) {
      return false;
    }
    for (const issue of issues) {
      const batch =
        issue.batchId === null
          ? undefined
          : await options.batchStore.get(issue.batchId);
      if (
        issue.state === "waiting" ||
        issue.state === "working" ||
        (batch !== undefined && batch.status !== "finished")
      ) {
        return false;
      }
    }
    const done = await dismissNotice(joint);
    await update(done, { status: "finished", noticeAbout: null });
    await publish(joint, "finished");
    const merged = issues.filter(({ state }) => state === "merged").length;
    await say(
      joint,
      `Joint Batch ${String(joint.id)} finished: ${String(merged)} of ${String(issues.length)} issues merged. Each Floor's whiteboard has its Batch's Wrap-up.`,
    );
    return true;
  };

  /** One look at a Joint Batch; whether its Batches may have work to start. */
  const look = (id: number): Promise<boolean> =>
    alone(id, async () => {
      let joint = await store.get(id);
      if (
        joint === undefined ||
        joint.approvedVersion === null ||
        stopping.has(id)
      ) {
        return false;
      }
      let filed = true;
      if (joint.status === "in_progress") {
        let problem = joint.problem;
        try {
          await carryOut(joint);
          if (problem?.startsWith(filingFailed) === true) {
            problem = null;
          }
        } catch (error) {
          filed = false;
          problem = clip(
            redactor.redactText(`${filingFailed} ${reasonOf(error)}`),
            1000,
          );
          if (joint.problem !== problem) {
            report(error);
          }
        }
        if (joint.problem !== problem) {
          joint = await update(joint, { problem });
        }
      }
      const changed = await refresh(joint);
      if (
        joint.status === "in_progress" &&
        !(filed && (await finishDone(joint)))
      ) {
        await tellHeldBack(joint);
      }
      return changed;
    });

  const check = async (): Promise<void> => {
    let changed = false;
    for (const { id } of await store.active()) {
      try {
        changed = (await look(id)) || changed;
      } catch (error) {
        report(error);
      }
    }
    if (changed) {
      await options.batches.trigger();
    }
  };

  const mayStart = async (floorId: string, issue: number): Promise<boolean> => {
    const filed = await store.issueOf(floorId, issue);
    if (filed === undefined || filed.state === "dropped") {
      return true;
    }
    const joint = await store.get(filed.jointBatchId);
    if (joint === undefined || joint.status === "finished") {
      return true;
    }
    if (
      joint.status !== "in_progress" ||
      stopping.has(joint.id) ||
      filed.version !== joint.approvedVersion
    ) {
      return false;
    }
    const plan = (await store.plans(joint.id)).find(
      ({ version }) => version === joint.approvedVersion,
    );
    const item = plan?.items.find(({ key }) => key === filed.key);
    const issues = await store.issues(joint.id);
    for (const key of item?.dependsOn ?? []) {
      const on = issues.find((each) => each.key === key);
      if (on?.state !== "merged") {
        return false;
      }
      const since = await mergeWatch.since(on.floorId, on.mergeSha ?? "");
      if (since !== "green" && since !== "unwatched") {
        return false;
      }
    }
    return true;
  };

  /** Each merged pull request read, as it never changes again. */
  const work = new Map<string, MergedWork>();
  const workOf = async (
    floor: FloorRecord,
    pullRequest: { readonly number: number; readonly url: string },
  ): Promise<MergedWork> => {
    const key = `${floor.repository}#${String(pullRequest.number)}`;
    const kept = work.get(key);
    if (kept !== undefined) {
      return kept;
    }
    const client = github.repository(floor.repository);
    const [pull, files] = await Promise.all([
      client.getPullRequest(pullRequest.number),
      client.listPullRequestFiles(pullRequest.number),
    ]);
    const diff = files
      .map(
        ({ path, status, patch }) =>
          `--- ${path} (${status})\n${patch ?? "(No diff: a binary file, or one too large.)"}`,
      )
      .join("\n\n");
    const read: MergedWork = {
      repository: floor.repository,
      pullRequest: pullRequest.number,
      url: pullRequest.url,
      title: redactor.redactText(pull.title),
      description: redactor.redactText(pull.body),
      diff: redactor.redactText(diff).slice(0, maxKeptDiff),
    };
    if (work.size >= maxKeptWork) {
      work.delete(work.keys().next().value ?? "");
    }
    work.set(key, read);
    return read;
  };

  const mergedWork = async (
    floorId: string,
    issue: number,
  ): Promise<readonly MergedWork[]> => {
    const filed = await store.issueOf(floorId, issue);
    if (filed === undefined) {
      return [];
    }
    const item = itemsOf(
      (await store.plans(filed.jointBatchId)).filter(
        ({ version }) => version <= filed.version,
      ),
    ).get(filed.key);
    const issues = await store.issues(filed.jointBatchId);
    const found: MergedWork[] = [];
    for (const key of item?.dependsOn ?? []) {
      const on = issues.find((each) => each.key === key);
      const floor =
        on === undefined ? undefined : await options.floors.get(on.floorId);
      if (on?.pullRequest != null && floor !== undefined) {
        found.push(await workOf(floor, on.pullRequest));
      }
    }
    return found;
  };

  /** A Joint Batch as its Floors' whiteboards show it (FR-335). */
  const view = async (joint: JointBatchRecord): Promise<JointBatch> => {
    const plans = await store.plans(joint.id);
    // One replanned and not approved is shown only while it waits for the
    // Owner: what is worked is the version approved.
    const { approvedVersion } = joint;
    const shown =
      approvedVersion === null || joint.status === "awaiting_approval"
        ? plans.at(-1)
        : plans.find(({ version }) => version === approvedVersion);
    const items = itemsOf([
      ...plans.filter(({ version }) => version <= (approvedVersion ?? 0)),
      ...(shown === undefined ? [] : [shown]),
    ]);
    const filed = new Map(
      (await store.issues(joint.id)).map((issue) => [issue.key, issue]),
    );
    const keys = new Set([
      ...filed.keys(),
      ...(shown?.items ?? []).map(({ key }) => key),
    ]);
    const issues = [...keys].flatMap((key): JointIssue[] => {
      const item = items.get(key);
      const issue = filed.get(key);
      return item === undefined
        ? []
        : [
            {
              key,
              floorId: item.floorId,
              title: item.title,
              body: item.body,
              acceptanceCriteria: [...item.acceptanceCriteria],
              dependsOn: [...item.dependsOn],
              state: issue?.state ?? "planned",
              issue:
                issue === undefined
                  ? null
                  : { number: issue.issue, url: issue.url },
              batchId: issue?.batchId ?? null,
              pullRequest: issue?.pullRequest ?? null,
            },
          ];
    });
    return {
      id: joint.id,
      leadFloorId: joint.leadFloorId,
      floors: await Promise.all(
        joint.floorIds.map(async (id) => ({ id, name: await nameOf(id) })),
      ),
      goal: joint.goal,
      status: joint.status,
      version: shown?.version ?? null,
      approvedVersion: joint.approvedVersion,
      summary: shown?.summary ?? "",
      suggestion: shown?.suggestion ?? "",
      note: shown?.note ?? null,
      checks: (shown?.checks ?? []).map((each) => ({
        ...each,
        concerns: [...each.concerns],
      })),
      issues,
      problem: joint.problem,
      createdAt: joint.createdAt.toISOString(),
    };
  };

  /** The latest version, awaiting the Owner; or why it cannot be decided. */
  const awaiting = async (
    floorId: string,
    id: number,
    version: number,
  ): Promise<JointBatchRecord> => {
    const joint = await ledBy(floorId, id);
    if (joint.status !== "awaiting_approval") {
      throw new JointBatchError(
        jointBatchErrorCodes.notNow,
        `Joint Batch ${String(id)} has no Plan awaiting your approval.`,
      );
    }
    const latest = (await store.plans(id)).at(-1)?.version;
    if (latest !== version) {
      throw new JointBatchError(
        jointBatchErrorCodes.changed,
        `The Plan has changed: version ${String(latest)} is the latest, not ${String(version)}. Read it again first.`,
      );
    }
    return joint;
  };

  /** One with a version under way, or why it cannot be changed. */
  const inProgress = async (
    floorId: string,
    id: number,
  ): Promise<JointBatchRecord> => {
    const joint = await ledBy(floorId, id);
    if (joint.status !== "in_progress" || stopping.has(id)) {
      throw new JointBatchError(
        jointBatchErrorCodes.notNow,
        joint.status === "planning"
          ? `Joint Batch ${String(id)} is being planned.`
          : joint.status === "awaiting_approval"
            ? `Joint Batch ${String(id)} has a Plan awaiting your approval: decide on that first.`
            : `Joint Batch ${String(id)} is over.`,
      );
    }
    return joint;
  };

  const replan = async (floorId: string, id: number): Promise<void> => {
    const joint = await alone(id, async () => {
      const current = await inProgress(floorId, id);
      // As it stands now, so what has started is not planned again.
      await refresh(current);
      const cleared = await dismissNotice(current);
      const next = await update(cleared, {
        status: "planning",
        problem: null,
        noticeAbout: null,
      });
      await publish(next, "planning");
      return next;
    });
    inBackground(() => planNext(joint, null, sayInChat(joint)));
  };

  const stopJoint = async (floorId: string, id: number): Promise<void> => {
    const under = await ledBy(floorId, id);
    if (
      under.approvedVersion === null ||
      !["planning", "awaiting_approval", "in_progress"].includes(under.status)
    ) {
      throw new JointBatchError(
        jointBatchErrorCodes.notNow,
        `Joint Batch ${String(id)} has no work under way to stop.`,
      );
    }
    stopping.add(id);
    planning.get(id)?.abort();
    try {
      await alone(id, async () => {
        const joint = await ledBy(floorId, id);
        const issues = await store.issues(id);
        for (const { floorId: on, batchId } of uniqueBatches(issues)) {
          await options.batches.endJointPart(on, batchId, {
            reason: `you stopped Joint Batch ${String(id)}`,
            stopWork: true,
          });
        }
        for (const issue of issues) {
          if (
            issue.state === "waiting" &&
            (issue.batchId === null || !(await hasStarted(issue)))
          ) {
            await store.putIssue({ ...issue, state: "dropped" });
            await noteDropped(joint, issue, "the Owner stopped it");
          }
        }
        await refresh(joint);
        const cleared = await dismissNotice(joint);
        await update(cleared, {
          status: "stopped",
          problem: null,
          noticeAbout: null,
        });
        await publish(joint, "stopped");
        await say(
          joint,
          `Stopped Joint Batch ${String(id)}. What had not started never will, the work under way is handed to you (needs-human), and what merged stays.`,
        );
      });
    } finally {
      stopping.delete(id);
    }
  };

  /** Its Notice's choices, each done as the whiteboard's is. */
  const jointOfNotice = async (noticeId: string): Promise<JointBatchRecord> => {
    const joint = (await store.active()).find(
      (each) => each.noticeId === noticeId,
    );
    if (joint === undefined) {
      throw new NoticeOutdatedError("That Joint Batch has moved on.");
    }
    return joint;
  };
  const choice =
    (
      work: (floorId: string, id: number) => Promise<void>,
    ): NoticeActionHandler =>
    async (notice) => {
      const joint = await jointOfNotice(notice.id);
      // Closed by being acted on, not dismissed as well.
      await store.update(joint.id, { noticeId: null });
      try {
        await work(joint.leadFloorId, joint.id);
      } catch (error) {
        await store.update(joint.id, { noticeId: notice.id });
        throw error;
      }
    };
  const unregister = [
    notices.registerAction(jointBatchActions.open, async (notice) => {
      const joint = await jointOfNotice(notice.id);
      // Its link only opens the whiteboard; the Notice closes once the
      // Owner has decided there, or nothing holds the Joint Batch back.
      throw new Error(
        `Joint Batch ${String(joint.id)} still needs you: decide on the whiteboard.`,
      );
    }),
    notices.registerAction(jointBatchActions.replan, choice(replan)),
    notices.registerAction(jointBatchActions.stop, choice(stopJoint)),
  ];

  const rounds = createRounds({
    run: () => check().catch(report),
    intervalMs: () => Promise.resolve(options.intervalMs ?? 60_000),
  });
  let unsubscribe: (() => void) | undefined;

  return {
    mayStart,
    mergedWork,

    async holdsOpen(floorId, issues) {
      for (const issue of issues) {
        const filed = await store.issueOf(floorId, issue);
        const joint =
          filed === undefined ? undefined : await store.get(filed.jointBatchId);
        if (
          filed !== undefined &&
          joint !== undefined &&
          filed.version === joint.approvedVersion &&
          !stopping.has(joint.id) &&
          ["planning", "awaiting_approval", "in_progress"].includes(
            joint.status,
          )
        ) {
          return true;
        }
      }
      return false;
    },

    async prepare(lead, asked) {
      return jointFloorsOf(lead, asked, await options.floors.list());
    },

    async propose({ floors, goal, messageId, say: tell, signal }) {
      const joint = await store.create({
        floorIds: floors.map(({ id }) => id),
        goal: clip(redactor.redactText(goal).trim(), maxBatchGoalLength),
        chatMessageId: messageId,
        createdAt: now(),
      });
      await publish(joint, "planning");
      await tell(
        "progress",
        `Planning Joint Batch ${String(joint.id)} across ${floors.map(({ name }) => name).join(", ")}. I read each repository, then each other Floor's Manager checks its part. Nothing is filed until you approve the Plan.`,
      );
      await planNext(joint, null, tell, signal);
    },

    async list(floorId) {
      return Promise.all((await store.list(floorId, listSize)).map(view));
    },

    async approve(floorId, id, version) {
      await alone(id, async () => {
        const joint = await awaiting(floorId, id, version);
        try {
          await floorsOf(joint);
        } catch (error) {
          throw new JointBatchError(
            jointBatchErrorCodes.notNow,
            `It cannot be approved: ${reasonOf(error)}.`,
          );
        }
        const approved = await update(joint, {
          status: "in_progress",
          approvedVersion: version,
          problem: null,
          noticeAbout: null,
        });
        await dismissNotice(approved);
        await publish(joint, "approved", version);
      });
      // Filing the issues and each Floor's Kickoff take a while.
      inBackground(async () => {
        await look(id);
        await options.batches.trigger();
      });
    },

    async requestChanges(floorId, id, { version, note: written }) {
      const note = clip(
        redactor.redactText(written).trim(),
        maxJointNoteLength,
      );
      const joint = await alone(id, async () => {
        const current = await dismissNotice(
          await awaiting(floorId, id, version),
        );
        const next = await update(current, {
          status: "planning",
          problem: null,
        });
        await publish(next, "planning", version);
        return next;
      });
      inBackground(() => planNext(joint, note, sayInChat(joint)));
    },

    discard: (floorId, id, version) =>
      alone(id, async () => {
        const joint = await dismissNotice(await awaiting(floorId, id, version));
        await update(joint, { status: backFrom(joint), problem: null });
        await publish(joint, "discarded", version);
      }),

    replan,
    stopJoint,

    async groups(floorId) {
      return Promise.all(
        (await store.list(floorId, 100)).map(async ({ id }) =>
          (await store.issues(id))
            .filter((issue) => issue.floorId === floorId)
            .map(({ issue }) => issue),
        ),
      );
    },

    check,

    async start() {
      if (unsubscribe !== undefined) {
        return;
      }
      // Planning does not outlive a restart: the Owner is told.
      for (const joint of await store.active()) {
        if (joint.status === "planning" && !planning.has(joint.id)) {
          await alone(joint.id, () =>
            notPlanned(joint, "AI Office restarted while it was being planned"),
          ).catch(report);
        }
      }
      rounds.start({ now: true });
      unsubscribe = events.subscribe(
        ({ event }) => {
          if (event.type === "merge_watch.green") {
            // What waited for the branch may start.
            void options.batches.trigger().catch(report);
          } else {
            void rounds.trigger();
          }
        },
        {
          types: [
            "pull_request.merged",
            "issue.label_changed",
            "batch.finished",
            "merge_watch.green",
          ],
        },
      );
    },
    trigger: () => rounds.trigger(),
    async settled() {
      while (underWay.size > 0) {
        await Promise.all([...underWay]);
      }
    },
    async stop() {
      unsubscribe?.();
      unsubscribe = undefined;
      for (const remove of unregister) {
        remove();
      }
      for (const controller of planning.values()) {
        controller.abort();
      }
      await rounds.stop();
      while (underWay.size > 0) {
        await Promise.all([...underWay]);
      }
    },
  };
}

/**
 * Why each issue exists, with the merged work it builds on when it is part
 * of a Joint Batch (its PRD, FR-331), for every Stage's Agents.
 */
export const withMergedWork =
  (
    whyOf: WhyThisWorkOf,
    joint: Pick<JointBatches, "mergedWork">,
  ): WhyThisWorkOf =>
  async (floorId, issue) => {
    const why = await whyOf(floorId, issue);
    const merged = await joint.mergedWork(floorId, issue);
    return merged.length === 0
      ? why
      : {
          ...(why ?? { goal: null, others: [], note: "", annotation: "" }),
          merged,
        };
  };
