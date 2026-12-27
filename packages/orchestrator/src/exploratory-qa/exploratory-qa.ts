import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import type { EventBus } from "@ai-office/events";
import type { RepositoryClient } from "@ai-office/github";
import {
  createRedactor,
  exploratoryErrorCodes,
  type Redactor,
} from "@ai-office/shared";

import { modelOf } from "../agents/agents.ts";
import type { AgentStore } from "../agents/store.ts";
import type { DefaultModels } from "../ai-providers/ai-providers.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import {
  ModelCallError,
  type ModelClient,
  type ModelReply,
} from "../models/client.ts";
import type { Notices } from "../notices/notices.ts";
import type { PreviewContainer, PreviewHost } from "../previews/container.ts";
import {
  cloneHead,
  startHead,
  untilAnswers,
  type HeadRunOptions,
} from "../previews/head.ts";
import type { ReviewLoopStore } from "../review/store.ts";
import { makeWorkDir } from "../sandbox/work-dir.ts";
import { containerBrowser, type DriverOptions } from "./browser.ts";
import {
  explore,
  ExploreError,
  maxAnswerTokens,
  roughTokens,
  type EndedOutcome,
  type Explored,
  type ExplorerBrowser,
} from "./explore.ts";
import { explorerSystem } from "./prompt.ts";
import type { ExplorationStore } from "./store.ts";
import { findingIssue, findingMarker, findingsNotice } from "./words.ts";

// Exploratory QA (its PRD, FR-549 to FR-558; ADR 0036). Once QA passes a
// pull request on a Floor whose Owner turned this on, its head is run in a
// container of its own, as a Preview is, and the QA Agent uses it. One at a
// time in the Office, once for each head. Nothing waits for it, and what it
// does or finds moves no label, holds no merge and changes no branch: each
// finding waits for the Owner, who alone files it as an issue.

/** Why the Owner's decision was refused. */
export class ExploratoryQaError extends Error {
  readonly code: (typeof exploratoryErrorCodes)[keyof typeof exploratoryErrorCodes];

  constructor(code: ExploratoryQaError["code"], message: string) {
    super(message);
    this.name = "ExploratoryQaError";
    this.code = code;
  }
}

/** Makes the browser an app is used in; a stand-in's, for tests. */
export type OpenExplorerBrowser = (options: {
  readonly container: PreviewContainer;
  readonly restart: () => Promise<PreviewContainer>;
  readonly driver: DriverOptions;
}) => ExplorerBrowser;

export interface ExploratoryQaOptions extends HeadRunOptions {
  readonly store: ExplorationStore;
  readonly floors: Pick<FloorStore, "get">;
  readonly agents: Pick<AgentStore, "list">;
  readonly reviews: Pick<ReviewLoopStore, "qaReports">;
  readonly events: EventBus;
  readonly notices: Pick<Notices, "raise">;
  readonly models: Pick<ModelClient, "complete">;
  readonly defaultModels?: () => Promise<DefaultModels>;
  /** Where apps are run; without it, nothing is explored. */
  readonly host?: PreviewHost | undefined;
  /** Whether an Agent is paused at a Token Cap (FR-553). */
  readonly capped: (agentId: string) => boolean;
  /** Whether the Owner stopped the Floor's work. */
  readonly stopped?: (floorId: string) => boolean;
  /** AI Office's own address. */
  readonly officeUrl: string;
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  readonly openBrowser?: OpenExplorerBrowser;
  /** Aborts once the time limit has passed. */
  readonly timeLimit?: (minutes: number) => AbortSignal;
  readonly startTimeoutMs?: number;
  readonly probeMs?: number;
  /** How long before a failed model call is made again. */
  readonly retryMs?: number;
  readonly onError?: (error: unknown, floorId?: string) => void;
}

export interface ExploratoryQa {
  /** Ends what a restart cut short, and follows QA from now on. */
  start(): Promise<void>;
  /** Stops exploring, leaving nothing running. */
  stop(): Promise<void>;
  /** Resolves once nothing is being explored or waits to be. */
  idle(): Promise<void>;
  /** The Owner makes a finding an issue (FR-557). */
  accept(floorId: string, findingId: string): Promise<void>;
  /** The Owner closes a finding. */
  dismiss(floorId: string, findingId: string): Promise<void>;
}

interface Asked {
  readonly floorId: string;
  readonly agentId: string;
  readonly issue: number;
  readonly pullRequest: number;
}

/** How often a model call is made before it is given up. */
const maxCalls = 3;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const tokensOf = (reply: ModelReply, prompt: string): number => {
  const { usage } = reply;
  const said =
    (usage?.inputTokens ?? 0) +
    (usage?.outputTokens ?? 0) +
    (usage?.cacheReadInputTokens ?? 0) +
    (usage?.cacheCreationInputTokens ?? 0);
  return said > 0 ? said : roughTokens(prompt) + roughTokens(reply.text);
};

/** Whether the Floor is set up for it (FR-549). */
const isOn = (floor: FloorRecord | undefined): floor is FloorRecord =>
  floor?.archivedAt === null &&
  floor.exploratoryQa &&
  floor.previewCommand.trim() !== "" &&
  floor.previewPort !== null;

export function createExploratoryQa(
  options: ExploratoryQaOptions,
): ExploratoryQa {
  const { store, floors, events, github, notices } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const timeLimit =
    options.timeLimit ?? ((minutes) => AbortSignal.timeout(minutes * 60_000));
  const openBrowser = options.openBrowser ?? containerBrowser;
  const startTimeoutMs = options.startTimeoutMs ?? 15 * 60_000;
  const probeMs = options.probeMs ?? 1000;
  const retryMs = options.retryMs ?? 5000;

  const waiting: Asked[] = [];
  let working: Promise<void> | undefined;
  let unsubscribe: (() => void) | undefined;
  let stopping = new AbortController();

  const pageUrl = (floorId: string, pullRequest: number): string =>
    new URL(
      `/floors/${encodeURIComponent(floorId)}/pull-requests/${String(pullRequest)}`,
      options.officeUrl,
    ).toString();

  /** Why the Agent may not go on, read again before each call. */
  const haltOf = async (
    asked: Asked,
  ): Promise<
    { readonly outcome: EndedOutcome; readonly reason: string } | undefined
  > => {
    const failed = (reason: string) => ({ outcome: "failed", reason }) as const;
    if (!isOn(await floors.get(asked.floorId))) {
      return failed("It was turned off.");
    }
    if (options.stopped?.(asked.floorId) === true) {
      return failed("The Floor's work was stopped.");
    }
    if (options.capped(asked.agentId)) {
      return {
        outcome: "token_limit",
        reason: "Its Agent is paused at a Token Cap.",
      };
    }
    const agent = (await options.agents.list(asked.floorId)).find(
      ({ id }) => id === asked.agentId,
    );
    return agent === undefined
      ? failed("Its Agent has left.")
      : agent.enabled
        ? undefined
        : failed("Its Agent is paused.");
  };

  /** Uses the app until it is done or stopped; what it found is kept. */
  const use = async (
    asked: Asked,
    floor: FloorRecord,
    head: { readonly sha: string; readonly branch: string },
    id: string,
    keep: (title: string) => void,
  ): Promise<Explored> => {
    const { host } = options;
    const port = floor.previewPort;
    const stop = stopping.signal;
    const agent = (await options.agents.list(floor.id)).find(
      (each) => each.id === asked.agentId,
    );
    const model =
      agent === undefined
        ? undefined
        : modelOf(agent, await options.defaultModels?.());
    const halted = await haltOf(asked);
    if (halted !== undefined) {
      return { ...halted, tokens: 0 };
    }
    if (
      host === undefined ||
      port === null ||
      agent === undefined ||
      model === undefined
    ) {
      return {
        outcome: "failed",
        reason:
          host === undefined
            ? "Previews need sandboxes, which are not set up."
            : "Its Agent has no Model.",
        tokens: 0,
      };
    }
    const workspace = join(options.workDir, id);
    let container: PreviewContainer | undefined;
    const run = async (signal: AbortSignal): Promise<PreviewContainer> => {
      await container?.remove();
      container = await startHead(
        { ...options, host },
        { id, floor, port, workspace, signal },
      );
      await untilAnswers(container, { port, signal, startTimeoutMs, probeMs });
      signal.throwIfAborted();
      return container;
    };
    try {
      await cloneHead(options, {
        floor,
        pullRequest: asked.pullRequest,
        branch: head.branch,
        headSha: head.sha,
        workspace,
        signal: stop,
      });
      const started = await run(stop);
      const signal = AbortSignal.any([
        stop,
        timeLimit(floor.exploratoryMinutes),
      ]);
      const system = explorerSystem(agent.name);
      return await explore({
        browser: openBrowser({
          container: started,
          restart: () => run(signal),
          driver: { port },
        }),
        ask: async (prompt, until) => {
          for (let call = 1; ; call += 1) {
            try {
              const content = redactor.redactText(prompt);
              const reply = await options.models.complete(
                {
                  agentId: agent.id,
                  model,
                  system,
                  messages: [{ role: "user", content }],
                  maxTokens: maxAnswerTokens,
                  issue: asked.issue,
                  pullRequest: asked.pullRequest,
                },
                until,
              );
              return {
                text: reply.text,
                tokens: tokensOf(reply, system + content),
              };
            } catch (error) {
              if (
                !(error instanceof ModelCallError) ||
                call === maxCalls ||
                options.capped(agent.id)
              ) {
                throw error;
              }
              await new Promise((resolve) => setTimeout(resolve, retryMs));
              until.throwIfAborted();
            }
          }
        },
        signal,
        tokenLimit: floor.exploratoryTokens,
        halt: () => haltOf(asked),
        onFinding: async (finding) => {
          const title = redactor.redactText(finding.title);
          await store.addFinding(id, {
            title,
            observed: redactor.redactText(finding.observed),
            steps: finding.steps.map((step) => redactor.redactText(step)),
            recording: finding.recording,
          });
          keep(title);
        },
      });
    } finally {
      await container?.remove().catch((error: unknown) => {
        options.onError?.(error, floor.id);
      });
      await rm(workspace, { recursive: true, force: true }).catch(
        (error: unknown) => {
          options.onError?.(error, floor.id);
        },
      );
    }
  };

  const exploreOne = async (asked: Asked): Promise<void> => {
    const floor = await floors.get(asked.floorId);
    if (!isOn(floor)) {
      return;
    }
    // The commit QA passed, with any tests it added.
    const headSha = (await options.reviews.qaReports(floor.id, asked.issue))
      .filter(
        ({ pullRequest, result }) =>
          pullRequest === asked.pullRequest && result === "pass",
      )
      .at(-1)?.headSha;
    if (headSha === undefined) {
      return;
    }
    const pullRequest = await github
      .repository(floor.repository)
      .getPullRequest(asked.pullRequest);
    const id = await store.begin({
      floorId: floor.id,
      issue: asked.issue,
      pullRequest: asked.pullRequest,
      headSha,
      startedAt: now(),
    });
    if (id === undefined) {
      return;
    }
    const about = {
      version: 1,
      floorId: floor.id,
      agentId: asked.agentId,
      issue: asked.issue,
      pullRequest: asked.pullRequest,
      headSha,
    } as const;
    await events.publish({ type: "exploration.started", ...about });
    const titles: string[] = [];
    let ended: Explored;
    try {
      ended = await use(
        asked,
        floor,
        { sha: headSha, branch: pullRequest.head.name },
        id,
        (title) => {
          titles.push(title);
        },
      );
    } catch (error) {
      if (!stopping.signal.aborted) {
        options.onError?.(error, floor.id);
      }
      ended = {
        outcome: "failed",
        reason: redactor.redactText(messageOf(error)).slice(0, 1000),
        tokens: error instanceof ExploreError ? error.tokens : 0,
      };
    }
    if (stopping.signal.aborted) {
      ended = {
        ...ended,
        outcome: "failed",
        reason: "AI Office stopped while it explored.",
      };
    }
    await store.end(id, { ...ended, endedAt: now() });
    await events.publish({
      type: "exploration.ended",
      ...about,
      outcome: ended.outcome,
      findings: titles.length,
      tokens: ended.tokens,
    });
    if (titles.length > 0) {
      await notices.raise(
        findingsNotice({
          floorId: floor.id,
          agentId: asked.agentId,
          pullRequest: {
            number: asked.pullRequest,
            url: pullRequest.htmlUrl,
          },
          titles,
          page: pageUrl(floor.id, asked.pullRequest),
        }),
      );
    }
  };

  /** One at a time in the Office (FR-550). */
  const work = (): void => {
    working ??= (async () => {
      for (;;) {
        const next = waiting.shift();
        if (next === undefined || stopping.signal.aborted) {
          break;
        }
        await exploreOne(next).catch((error: unknown) => {
          options.onError?.(error, next.floorId);
        });
      }
    })().finally(() => {
      working = undefined;
      if (waiting.length > 0 && !stopping.signal.aborted) {
        work();
      }
    });
  };

  /** The finding, with the exploration and the Floor it is of. */
  const findingOf = async (floorId: string, findingId: string) => {
    const exploration = await store.ofFinding(floorId, findingId);
    const finding = exploration?.findings.find(({ id }) => id === findingId);
    const floor = await floors.get(floorId);
    if (
      exploration === undefined ||
      finding === undefined ||
      floor === undefined
    ) {
      throw new ExploratoryQaError(
        exploratoryErrorCodes.notFound,
        "There is no such finding on this Floor.",
      );
    }
    return { exploration, finding, floor };
  };

  const decide = async (
    findingId: string,
    state: "accepted" | "dismissed",
  ): Promise<void> => {
    if (!(await store.decide(findingId, { state, at: now() }))) {
      throw new ExploratoryQaError(
        exploratoryErrorCodes.decided,
        "That finding was decided already.",
      );
    }
  };

  /** Its issue, if it was filed just before AI Office stopped. */
  const filedBefore = async (client: RepositoryClient, findingId: string) => {
    const marker = findingMarker(findingId);
    return (await client.listIssues({ state: "open" })).find(
      ({ byApp, body }) => byApp === true && body.includes(marker),
    );
  };

  return {
    async start() {
      stopping = new AbortController();
      await store.endInterrupted("AI Office stopped while it explored.", now());
      // What one before this left of the pull requests it ran.
      await makeWorkDir(options.workDir);
      for (const left of await readdir(options.workDir)) {
        await rm(join(options.workDir, left), { recursive: true, force: true });
      }
      unsubscribe ??= events.subscribe(
        ({ event }) => {
          if (event.type === "qa.reported" && event.result === "pass") {
            waiting.push({
              floorId: event.floorId,
              agentId: event.agentId,
              issue: event.issue,
              pullRequest: event.pullRequest,
            });
            work();
          }
        },
        { types: ["qa.reported"] },
      );
    },

    async stop() {
      unsubscribe?.();
      unsubscribe = undefined;
      waiting.length = 0;
      stopping.abort();
      await working;
    },

    async idle() {
      while (working !== undefined) {
        await working;
      }
    },

    async accept(floorId, findingId) {
      const { exploration, finding, floor } = await findingOf(
        floorId,
        findingId,
      );
      // Decided first, so asking twice files one issue.
      await decide(findingId, "accepted");
      let issue;
      try {
        const client = github.repository(floor.repository);
        const words = findingIssue({
          id: finding.id,
          title: finding.title,
          observed: finding.observed,
          steps: finding.steps,
          pullRequest: exploration.pullRequest,
          headSha: exploration.headSha,
          page: pageUrl(floor.id, exploration.pullRequest),
        });
        issue =
          (await filedBefore(client, findingId)) ??
          // Without the label that hands it over: that is the Owner's.
          (await client.createIssue({
            title: redactor.redactText(words.title),
            body: redactor.redactText(words.body),
            labels: [],
          }));
        await store.filed(findingId, {
          number: issue.number,
          url: issue.htmlUrl,
        });
      } catch (error) {
        await store.undecide(findingId);
        throw error;
      }
      await events.publish({
        type: "exploration.finding_decided",
        version: 1,
        floorId,
        pullRequest: exploration.pullRequest,
        title: finding.title,
        issue: issue.number,
      });
    },

    async dismiss(floorId, findingId) {
      const { exploration, finding } = await findingOf(floorId, findingId);
      await decide(findingId, "dismissed");
      await events.publish({
        type: "exploration.finding_decided",
        version: 1,
        floorId,
        pullRequest: exploration.pullRequest,
        title: finding.title,
      });
    },
  };
}
