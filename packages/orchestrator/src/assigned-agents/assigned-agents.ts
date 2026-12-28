import type { EventBus } from "@ai-office/events";
import { isGitHubError, type GitHubApp } from "@ai-office/github";
import {
  assignedAgentActions,
  issueErrorCodes,
  issuesPath,
  plainLine,
  type AgentChoices,
  type IssueErrorCode,
  type PipelineStage,
} from "@ai-office/shared";

import type { AgentRecord, AgentStore } from "../agents/store.ts";
import type { BatchRecord, BatchStore, PlanRecord } from "../batches/store.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { roleOfWork } from "../manager/dispatch.ts";
import type { TriageStore } from "../manager/triage-store.ts";
import { NoticeOutdatedError, type Notices } from "../notices/notices.ts";
import type { NoticeRecord } from "../notices/store.ts";
import { positionOf } from "../pipeline/pipeline.ts";
import { isOutsideIssue } from "../request-inbox/request-inbox.ts";
import type { RoleStore } from "../roles/store.ts";
import { createRounds } from "../rounds.ts";
import { HandOverError, type HandOvers } from "../work/hand-over.ts";
import type { WorkItem, WorkQueueStore } from "../work/store.ts";
import type { WorkTurns } from "../work/turns.ts";
import { assignedStageAt, type AssignedLookup } from "./lookup.ts";
import type { AssignedAgentStore, AssignedStage } from "./store.ts";

// The Agent the Owner chooses for an issue, its Assigned Agent (Issues page
// PRD, FR-804 to FR-813). Choosing records the choice, and the work queue
// does the rest: the work is that Agent's and waits for it. Work under way
// is handed over (`work/hand-over.ts`): saved first, and the choice is kept
// only once it is. While work waits for an Agent that is paused, at a Token
// Cap, leaving or gone, one action Notice asks the Owner what to do.
//
// Only the Owner chooses, through a route that needs their session: nothing
// an Agent, the Manager or an issue says leads here. A choice never starts
// an issue somebody else opened, never names a reviewer, and lets no work
// past a cap, Work Hours, a limit or a review (FR-812): it only says whose
// the work is.

/** Why an Agent was not chosen; `code` is one of `issueErrorCodes`. */
export class AssignedAgentError extends Error {
  readonly code: IssueErrorCode;

  constructor(code: IssueErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AssignedAgentError";
    this.code = code;
  }
}

/** Changes a Plan's coder for one issue (`batches/batches.ts`). */
export interface PlanCoders {
  /**
   * Gives one issue of a Plan that awaits approval to `agentId`, or back to
   * the Manager's rules (null), as the Plan's next version; the Plan still
   * waits (FR-809).
   */
  giveIssue(
    floorId: string,
    batchId: number,
    issue: number,
    agentId: string | null,
  ): Promise<void>;
}

export interface AssignedAgents {
  /** Who may be chosen for an issue, and what the choice is for. */
  choices(floorId: string, issue: number): Promise<Omit<AgentChoices, "mark">>;
  /** Chooses an Agent; `handOver` when the Owner agreed to stop its work. */
  choose(
    floorId: string,
    issue: number,
    agentId: string,
    how?: { readonly handOver?: boolean },
  ): Promise<void>;
  /** Lets the Manager choose again; work already running goes on (FR-811). */
  undo(floorId: string, issue: number): Promise<void>;
  /**
   * The coder the Owner names as they start issues (FR-808): why they
   * cannot be, or who they are, with what the Owner should know.
   */
  coder(
    floorId: string,
    agentId: string,
    issues: readonly number[],
  ): Promise<
    | { readonly agent: AgentRecord; readonly warnings: readonly string[] }
    | { readonly refused: string }
  >;
  /** Keeps that choice for one of the issues, as its Batch is made. */
  keepForStart(
    floorId: string,
    issue: number,
    agent: Pick<AgentRecord, "id" | "role">,
    roles: readonly string[],
  ): Promise<void>;
  /** Raises and closes the Notices that an Assigned Agent is away (FR-807). */
  check(): Promise<void>;
  start(): void;
  stop(): Promise<void>;
}

export interface AssignedAgentsOptions {
  readonly store: AssignedAgentStore;
  readonly lookup: AssignedLookup;
  readonly floors: Pick<FloorStore, "get" | "list">;
  readonly agents: Pick<AgentStore, "list">;
  readonly github: GitHubApp;
  readonly work: Pick<WorkQueueStore, "active">;
  /** Looks for work to start. */
  readonly wake: () => void;
  readonly batches: Pick<BatchStore, "open" | "latestPlan">;
  readonly plans: PlanCoders;
  readonly triage: Pick<TriageStore, "get" | "put">;
  readonly turns: Pick<WorkTurns, "get" | "give">;
  readonly handOvers: Pick<HandOvers, "request">;
  readonly roles: Pick<RoleStore, "get">;
  readonly notices: Notices;
  readonly events: Pick<EventBus, "publish" | "subscribe" | "history">;
  /** The Owner's login on GitHub. */
  readonly ownerLogin: () => Promise<string>;
  /** Issues adopted in the Request Inbox: the Owner's. */
  readonly adopted: (floorId: string) => Promise<ReadonlySet<number>>;
  /** The Agents paused at a Token Cap or a Spend Cap. */
  readonly pausedAgents?: () => readonly string[];
  readonly now?: () => Date;
  readonly intervalMs?: number;
  readonly onError?: (error: unknown) => void;
}

/** Where an issue is, for choosing its Agent. */
interface Where {
  readonly floor: FloorRecord;
  readonly issue: number;
  readonly url: string;
  /** The Stage the choice is for. */
  readonly stage: AssignedStage;
  /** Its label; null while it is not in the pipeline. */
  readonly at: PipelineStage | null;
  /** The open Batch it is in, and its Plan. */
  readonly batch: BatchRecord | undefined;
  readonly plan: PlanRecord | undefined;
  /** The work of that Stage running on it now. */
  readonly running: WorkItem | undefined;
}

const number = (issue: number): string => `#${String(issue)}`;

const stageAgents: Readonly<Record<AssignedStage, string>> = {
  work: "coder",
  qa: "QA Agent",
  docs: "docs Agent",
};

export function createAssignedAgents(
  options: AssignedAgentsOptions,
): AssignedAgents {
  const { store, floors, agents, batches, notices, events } = options;
  const now = options.now ?? (() => new Date());
  const report = (error: unknown): void => options.onError?.(error);
  const capped = (): readonly string[] => options.pausedAgents?.() ?? [];

  const refuse = (message: string): AssignedAgentError =>
    new AssignedAgentError(issueErrorCodes.issueRefused, message);

  const floorOf = async (floorId: string): Promise<FloorRecord> => {
    const floor = await floors.get(floorId);
    if (floor?.archivedAt !== null) {
      throw new AssignedAgentError(
        issueErrorCodes.notFound,
        "There is no such Floor in use.",
      );
    }
    return floor;
  };

  /** The Floor's open Batch an issue is in, with its Plan. */
  const batchOf = async (
    floorId: string,
    issue: number,
  ): Promise<Pick<Where, "batch" | "plan">> => {
    for (const batch of await batches.open(floorId)) {
      const plan = await batches.latestPlan(batch.id);
      if (plan?.items.some((item) => item.issue === issue) === true) {
        return { batch, plan };
      }
    }
    return { batch: undefined, plan: undefined };
  };

  const whereIs = async (floorId: string, issue: number): Promise<Where> => {
    const floor = await floorOf(floorId);
    const current = await options.github
      .repository(floor.repository)
      .getIssue(issue)
      .catch((error: unknown) => {
        if (isGitHubError(error, 404)) {
          throw new AssignedAgentError(
            issueErrorCodes.notFound,
            `${number(issue)} is not on GitHub any more.`,
          );
        }
        throw error;
      });
    if (current.state === "closed") {
      throw refuse(`${number(issue)} is closed, so no Agent works it.`);
    }
    let at: PipelineStage | null;
    try {
      at = positionOf(issue, current.labels).stage;
    } catch (error) {
      throw refuse((error as Error).message);
    }
    if (
      !(await options.adopted(floorId)).has(issue) &&
      (await isOutsideIssue(
        options.github,
        floor,
        current,
        await options.ownerLogin(),
      ))
    ) {
      throw refuse(
        `Someone else opened ${number(issue)}. Adopt it in the Request Inbox first, and choose an Agent for the issue that makes.`,
      );
    }
    // At review, ready to merge or with the Owner, it is the coder it goes
    // back to that is chosen (FR-804).
    const stage = (at === null ? undefined : assignedStageAt(at)) ?? "work";
    const running = (await options.work.active()).find(
      (item) =>
        item.floorId === floorId &&
        item.issue === issue &&
        item.status === "running" &&
        roleOfWork(item) === undefined &&
        assignedStageAt(item.stage) === stage &&
        item.stage === at,
    );
    return {
      floor,
      issue,
      url: current.htmlUrl,
      stage,
      at,
      running,
      ...(await batchOf(floorId, issue)),
    };
  };

  /** Why an Agent cannot take work now, in words; null when it can. */
  const away = (agent: AgentRecord): string | null =>
    agent.leavingAt !== null
      ? "is leaving the Floor"
      : !agent.enabled
        ? "is paused"
        : capped().includes(agent.id)
          ? "is paused at a cap"
          : null;

  /**
   * The Agents of a Stage who may be asked for an issue: never a reviewer
   * or the Manager, and a Contractor in a one-off Role only in its Batch.
   */
  const ofStage = (
    team: readonly AgentRecord[],
    stage: AssignedStage,
    batchId: number | undefined,
  ): AgentRecord[] =>
    team.filter(
      (agent) =>
        agent.role !== "manager" &&
        agent.stage === stage &&
        (agent.contractor?.oneOffRole !== true ||
          (batchId !== undefined && agent.contractor.batchId === batchId)),
    );

  const roleName = async (id: string): Promise<string> =>
    (await options.roles.get(id))?.name ?? id;

  /** The work Role an issue's work goes to now; null when any may. */
  const workRoleOf = async (
    floorId: string,
    issue: number,
    plan: PlanRecord | undefined,
  ): Promise<string | null> => {
    const turns = await options.turns.get(floorId, issue);
    return (
      turns?.roles[turns.turn] ??
      (await options.triage.get(floorId, issue))?.role ??
      plan?.items.find((item) => item.issue === issue)?.roles?.[0] ??
      null
    );
  };

  const warningsFor = async (
    agent: AgentRecord,
    floorId: string,
    issue: number,
    stage: AssignedStage,
    plan: PlanRecord | undefined,
  ): Promise<string[]> => {
    const size = (await options.triage.get(floorId, issue))?.size ?? null;
    const role =
      stage === "work" ? await workRoleOf(floorId, issue, plan) : null;
    return [
      ...(size !== null && !agent.sizes.includes(size)
        ? [
            `${agent.name} does not usually take ${size} issues, and ${number(issue)} is ${size}.`,
          ]
        : []),
      ...(role !== null && role !== agent.role
        ? [
            `${number(issue)} is for the ${await roleName(role)}. ${agent.name} is a ${await roleName(agent.role)}, so it goes to that Role.`,
          ]
        : []),
    ];
  };

  /** Who is chosen now, for where the issue is. */
  const chosenAt = async (where: Where): Promise<string | null> => {
    const roles = where.plan?.items.find(
      (item) => item.issue === where.issue,
    )?.roles;
    return where.at === null
      ? options.lookup.forPlan(where.floor.id, where.issue, roles ?? [])
      : options.lookup.of({
          floorId: where.floor.id,
          issue: where.issue,
          stage:
            where.stage === "work"
              ? "needs-work"
              : where.stage === "qa"
                ? "needs-qa"
                : "needs-docs",
        });
  };

  const purposeOf = ({ issue, stage, at, batch }: Where): string => {
    const who = stageAgents[stage];
    if (at === "needs-review") {
      return `${number(issue)} is being reviewed. Choose the ${who} it goes back to if its reviewers ask for changes.`;
    }
    if (at === "ready-to-merge") {
      return `${number(issue)} is ready to merge. Choose the ${who} it goes back to if it needs more work.`;
    }
    if (at === "needs-human") {
      return `${number(issue)} waits for you. Choose the ${who} it goes to when you send it back.`;
    }
    if (at === null) {
      return batch === undefined
        ? `Choose the ${who} to start ${number(issue)}.`
        : `Choose the ${who} for ${number(issue)} in the Plan of Batch ${String(batch.id)}.`;
    }
    return `Choose the ${who} for ${number(issue)}.`;
  };

  const choices: AssignedAgents["choices"] = async (floorId, issue) => {
    const where = await whereIs(floorId, issue);
    const [team, active, chosen] = await Promise.all([
      agents.list(floorId),
      options.work.active(),
      chosenAt(where),
    ]);
    const worker = team.find(({ id }) => id === where.running?.agentId);
    return {
      purpose: purposeOf(where),
      startsIt: where.at === null && where.batch === undefined,
      working:
        worker === undefined ? null : { id: worker.id, name: worker.name },
      agents: await Promise.all(
        ofStage(team, where.stage, where.batch?.id).map(async (agent) => {
          const theirs = active.filter(({ agentId }) => agentId === agent.id);
          const why = away(agent);
          return {
            agent: {
              id: agent.id,
              name: agent.name,
              role: agent.role,
              avatar: agent.avatar,
            },
            roleName: await roleName(agent.role),
            free: why === null && theirs.length === 0,
            waiting: theirs.filter(({ status }) => status === "queued").length,
            chosen: agent.id === chosen,
            cannot: why === null ? null : `${agent.name} ${why}.`,
            warnings: await warningsFor(
              agent,
              floorId,
              issue,
              where.stage,
              where.plan,
            ),
          };
        }),
      ),
    };
  };

  /** The Agent, checked: on this Floor, in this Stage, and able to work. */
  const checked = async (
    floorId: string,
    stage: AssignedStage,
    batchId: number | undefined,
    agentId: string,
  ): Promise<AgentRecord> => {
    const team = await agents.list(floorId);
    const agent = ofStage(team, stage, batchId).find(
      ({ id }) => id === agentId,
    );
    const no = (message: string) =>
      new AssignedAgentError(issueErrorCodes.agentRefused, message);
    if (agent === undefined) {
      const other = team.find(({ id }) => id === agentId);
      throw no(
        other === undefined
          ? "That Agent is not on this Floor."
          : `${other.name} cannot be chosen: choose a ${stageAgents[stage]}.`,
      );
    }
    const why = away(agent);
    if (why !== null) {
      throw no(`${agent.name} ${why}, so choose someone else.`);
    }
    return agent;
  };

  /** Keeps a choice for the Role whose turn it stands in for, if any. */
  const put = (
    floorId: string,
    issue: number,
    stage: AssignedStage,
    agent: Pick<AgentRecord, "id" | "role">,
    roles: readonly string[],
  ): Promise<void> =>
    store.put({
      floorId,
      issue,
      stage,
      turnRole: stage === "work" && roles.length > 1 ? agent.role : "",
      agentId: agent.id,
      chosenAt: now(),
    });

  const published = (
    floorId: string,
    issue: number,
    stage: AssignedStage,
    agentId: string,
    fromAgentId: string | null,
    handedOver: boolean,
  ): Promise<unknown> =>
    events.publish({
      type: "issue.agent_chosen",
      version: 1,
      floorId,
      issue,
      agentId,
      stage,
      ...(fromAgentId === null || fromAgentId === agentId
        ? {}
        : { fromAgentId }),
      handedOver,
      by: "owner",
    });

  // One choice at a time, so that two for one issue cannot both be kept.
  let last: Promise<unknown> = Promise.resolve();
  const oneAtATime = <Result>(run: () => Promise<Result>): Promise<Result> => {
    const next = last.catch(() => undefined).then(run);
    last = next;
    return next;
  };

  /** Work the Owner chose an Agent for that waits while the Agent is away. */
  const waitingForSomeoneAway = async () => {
    const waits: {
      readonly item: WorkItem;
      readonly agentId: string;
      readonly name: string;
      readonly why: string;
    }[] = [];
    const teams = new Map<string, AgentRecord[]>();
    const inUse = new Set((await floors.list()).map(({ id }) => id));
    for (const item of await options.work.active()) {
      const chosen =
        item.status === "queued" && inUse.has(item.floorId)
          ? await options.lookup.of(item)
          : null;
      if (chosen === null) {
        continue;
      }
      const team = teams.get(item.floorId) ?? (await agents.list(item.floorId));
      teams.set(item.floorId, team);
      const agent = team.find(({ id }) => id === chosen);
      const why =
        agent === undefined
          ? "has gone"
          : agent.stage !== assignedStageAt(item.stage)
            ? "works at another Stage now"
            : away(agent);
      if (why !== null) {
        waits.push({
          item,
          agentId: chosen,
          name: agent?.name ?? (await nameOfGone(item.floorId, chosen)),
          why,
        });
      }
    }
    return waits;
  };

  /** What an Agent that has gone was called, as its events have it. */
  const nameOfGone = async (
    floorId: string,
    agentId: string,
  ): Promise<string> => {
    const [created] = await events.history({
      filter: { floorId, agentId, types: ["agent.created"] },
      limit: 1,
    });
    return created?.event.type === "agent.created"
      ? created.event.name
      : "the Agent you chose";
  };

  const isOurs = (notice: NoticeRecord): boolean =>
    notice.actions.some(
      ({ id }) => id === assignedAgentActions.letManagerChoose,
    );

  const checkNow = async (): Promise<void> => {
    const waits = await waitingForSomeoneAway();
    const open = (await notices.open()).filter(isOurs);
    const kept = new Set<string>();
    const keyOf = (floorId: string | null, issue?: number, agent?: string) =>
      JSON.stringify([floorId, issue, agent]);
    const wanted = new Map(
      waits.map((wait) => [
        keyOf(wait.item.floorId, wait.item.issue, wait.agentId),
        wait,
      ]),
    );
    for (const notice of open) {
      const key = keyOf(
        notice.floorId,
        notice.issue?.number,
        notice.agentId ?? undefined,
      );
      // They are back, the work went on, or someone else was chosen.
      if (!wanted.has(key) || kept.has(key)) {
        await notices.dismiss(notice.id).catch(report);
      } else {
        kept.add(key);
      }
    }
    for (const [key, { item, agentId, name, why }] of wanted) {
      if (kept.has(key)) {
        continue;
      }
      const floor = await floors.get(item.floorId);
      if (floor === undefined) {
        continue;
      }
      await notices.raise({
        kind: "action",
        title: plainLine(
          `${number(item.issue)} waits for ${name}, whom you chose, and ${name} ${why}.`,
          200,
        ),
        floorId: item.floorId,
        agentId,
        issue: {
          number: item.issue,
          url: `https://github.com/${floor.repository}/issues/${String(item.issue)}`,
        },
        actions: [
          {
            id: assignedAgentActions.giveToSomeoneElse,
            label: "Give to someone else",
            href: `${issuesPath({
              floorId: item.floorId,
              open: { floorId: item.floorId, issue: item.issue },
            })}&choose=1`,
          },
          {
            id: assignedAgentActions.letManagerChoose,
            label: "Let the Manager choose",
          },
        ],
      });
    }
  };

  // One look at a time: two at once would raise a Notice twice.
  let looking: Promise<unknown> = Promise.resolve();
  const check = (): Promise<void> => {
    const next = looking.catch(() => undefined).then(checkNow);
    looking = next;
    return next;
  };

  const choose: AssignedAgents["choose"] = async (
    floorId,
    issue,
    agentId,
    how = {},
  ) => {
    const where = await whereIs(floorId, issue);
    const { stage, running, batch, at } = where;
    const agent = await checked(floorId, stage, batch?.id, agentId);
    if (at === null && batch === undefined) {
      throw refuse(
        `${number(issue)} is not started. Start it with ${agent.name} from its summary.`,
      );
    }
    const before = await chosenAt(where);
    const handingOver =
      running !== undefined &&
      running.agentId !== null &&
      running.agentId !== agent.id;
    const keep = () =>
      oneAtATime(async () => {
        if (at === null && batch?.status === "awaiting_approval") {
          await options.plans.giveIssue(floorId, batch.id, issue, agent.id);
        }
        if (at !== null && stage === "work") {
          // One in another work Role takes it to that Role (FR-805).
          await options.turns.give(floorId, issue, agent.role);
          const triaged = await options.triage.get(floorId, issue);
          if (triaged?.status === "clear" && triaged.role !== agent.role) {
            await options.triage.put({ ...triaged, role: agent.role });
          }
        }
        const roles =
          at === null
            ? ((await batches.latestPlan(batch?.id ?? 0))?.items.find(
                (item) => item.issue === issue,
              )?.roles ?? [])
            : ((await options.turns.get(floorId, issue))?.roles ?? []);
        await put(floorId, issue, stage, agent, roles);
        await published(
          floorId,
          issue,
          stage,
          agent.id,
          handingOver ? running.agentId : before,
          handingOver,
        );
      });
    if (handingOver) {
      const name =
        (await agents.list(floorId)).find(({ id }) => id === running.agentId)
          ?.name ?? "Its Agent";
      if (how.handOver !== true) {
        throw new AssignedAgentError(
          issueErrorCodes.underWay,
          `${name} is working on ${number(issue)} now. Giving it to ${agent.name} stops ${name}, and uses tokens: ${agent.name} has to read itself in.`,
        );
      }
      try {
        await options.handOvers.request(running.id, keep);
      } catch (error) {
        throw error instanceof HandOverError
          ? new AssignedAgentError(
              error.reason === "not_saved"
                ? issueErrorCodes.notSaved
                : issueErrorCodes.issueRefused,
              error.message,
              { cause: error },
            )
          : error;
      }
    } else {
      await keep();
    }
    options.wake();
    await check().catch(report);
  };

  const undo: AssignedAgents["undo"] = async (floorId, issue) => {
    const where = await whereIs(floorId, issue);
    await oneAtATime(async () => {
      const removed = await store.remove(floorId, issue, where.stage);
      const [one] = removed;
      if (one === undefined) {
        return;
      }
      if (where.at === null && where.batch?.status === "awaiting_approval") {
        await options.plans.giveIssue(floorId, where.batch.id, issue, null);
      }
      await events.publish({
        type: "issue.agent_choice_removed",
        version: 1,
        floorId,
        issue,
        agentId: one.agentId,
        stage: where.stage,
        by: "owner",
      });
    });
    options.wake();
    await check().catch(report);
  };

  const subject = (notice: NoticeRecord) => {
    if (notice.floorId === null || notice.issue === null) {
      throw new Error("That Notice names no issue.");
    }
    return { floorId: notice.floorId, issue: notice.issue.number };
  };

  const unregister = [
    notices.registerAction(
      assignedAgentActions.letManagerChoose,
      async (notice) => {
        const { floorId, issue } = subject(notice);
        try {
          await undo(floorId, issue);
        } catch (error) {
          if (error instanceof AssignedAgentError) {
            throw new NoticeOutdatedError(error.message);
          }
          throw error;
        }
      },
    ),
    // Done on the issue's own page: this only sees that it was.
    notices.registerAction(
      assignedAgentActions.giveToSomeoneElse,
      async (notice) => {
        const { floorId, issue } = subject(notice);
        const waits = await waitingForSomeoneAway();
        if (
          waits.some(
            ({ item, agentId }) =>
              item.floorId === floorId &&
              item.issue === issue &&
              agentId === notice.agentId,
          )
        ) {
          throw new Error("Choose another Agent on the issue's page first.");
        }
      },
    ),
  ];

  const rounds = createRounds({
    run: () => check().catch(report),
    intervalMs: () => Promise.resolve(options.intervalMs ?? 30_000),
  });
  let unsubscribe: (() => void) | undefined;

  return {
    choices,
    choose,
    undo,
    async coder(floorId, agentId, issues) {
      try {
        const agent = await checked(floorId, "work", undefined, agentId);
        const warnings: string[] = [];
        for (const issue of issues) {
          warnings.push(
            ...(await warningsFor(agent, floorId, issue, "work", undefined)),
          );
        }
        return { agent, warnings };
      } catch (error) {
        if (error instanceof AssignedAgentError) {
          return { refused: error.message };
        }
        throw error;
      }
    },
    keepForStart: (floorId, issue, agent, roles) =>
      oneAtATime(async () => {
        await put(floorId, issue, "work", agent, roles);
        await published(floorId, issue, "work", agent.id, null, false);
      }),
    check,
    start() {
      if (unsubscribe !== undefined) {
        return;
      }
      rounds.start({ now: true });
      // An Agent paused, resumed, leaving or gone, or work queued for one:
      // the Owner is asked at once, not at the next round.
      unsubscribe = events.subscribe(() => void rounds.trigger(), {
        types: [
          "config.changed",
          "agent.removed",
          "agent.status_changed",
          "agent.queue_changed",
          "issue.assigned",
        ],
      });
    },
    async stop() {
      unsubscribe?.();
      unsubscribe = undefined;
      for (const remove of unregister) {
        remove();
      }
      await rounds.stop();
    },
  };
}
