import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, rm } from "node:fs/promises";
import type { Socket } from "node:net";
import { join } from "node:path";

import type { EventBus } from "@ai-office/events";
import type {
  GitHubApp,
  PullRequest,
  Repository,
  RepositoryClient,
} from "@ai-office/github";
import {
  createRedactor,
  previewErrorCodes,
  previewIdleMinutes,
  previewStopReasonText,
  type Preview,
  type PreviewLink,
  type PreviewSettings,
  type PreviewStatus,
  type PreviewStopReason,
  type PreviewUnavailableReason,
  type Redactor,
} from "@ai-office/shared";

import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { runGit } from "../git/command.ts";
import { cloneRepository } from "../sandbox/clone.ts";
import {
  refuseAiAccountCredentials,
  type AiAccountCredentialCheck,
  type FloorSecretValue,
} from "../sandbox/environment.ts";
import { makeWorkDir } from "../sandbox/work-dir.ts";
import type { PreviewContainer, PreviewHost } from "./container.ts";
import { effectivePreviewDomain, previewOrigin } from "./domain.ts";
import { previewEnvironment } from "./environment.ts";
import type { PreviewRecord, PreviewStore } from "./store.ts";

// Previews (Seeing the change PRD, FR-257 to FR-266; ADR 0025): the Owner
// runs a pull request's head, as it is then, in a container of its own, and
// uses it in their browser. Only the Owner's **Open preview** or
// **Restart** starts one: nothing here starts or restarts by itself. One
// stops after 30 minutes without a request, when its pull request closes,
// on **Stop**, and as AI Office stops, and leaves nothing behind.
//
// The way in is kept in memory alone, by hash: a link is good once, for a
// minute, for its own Preview, and is exchanged for a session there
// (FR-262). Both end with the Preview.

export class PreviewError extends Error {
  readonly code: (typeof previewErrorCodes)[keyof typeof previewErrorCodes];
  /** Why none can be opened at all, for the button to explain. */
  readonly unavailable: PreviewUnavailableReason | undefined;

  constructor(
    code: PreviewError["code"],
    message: string,
    unavailable?: PreviewUnavailableReason,
  ) {
    super(message);
    this.name = "PreviewError";
    this.code = code;
    this.unavailable = unavailable;
  }
}

/** Where on a Preview's own host its link is exchanged for a session. */
export const previewEntryPath = "/.ai-office/open";

/** How long a link may wait to be used. */
export const previewLinkSeconds = 60;

export interface PreviewsOptions {
  readonly store: PreviewStore;
  readonly floors: Pick<FloorStore, "get">;
  readonly github: GitHubApp;
  readonly events: EventBus;
  readonly settings: () => Promise<PreviewSettings>;
  /** AI Office's own address (PUBLIC_URL). */
  readonly officeUrl: string;
  /** The port the server answers on, on a local install. */
  readonly localPort?: number | undefined;
  /** Where Previews run; without it, there are none. */
  readonly host?: PreviewHost | undefined;
  /** The Floor's secrets, opened; only those ticked for Preview are used. */
  readonly floorSecrets?: (
    floorId: string,
  ) => Promise<readonly FloorSecretValue[]>;
  readonly isAiAccountCredential?: AiAccountCredentialCheck;
  /** Where clones are made: a directory of Previews' own. */
  readonly workDir: string;
  /** Where a repository is cloned from; GitHub unless given. */
  readonly cloneUrl?: (repository: Repository) => string;
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  /** How long one may take to answer. */
  readonly startTimeoutMs?: number;
  /** How often it is asked whether it answers yet. */
  readonly probeMs?: number;
  /** How often idle Previews and closed pull requests are looked for. */
  readonly checkMs?: number;
  /** How long what GitHub said of a pull request is believed. */
  readonly pullRequestMs?: number;
  readonly onError?: (error: unknown, what: string) => void;
}

export interface Previews {
  /** The domain in force; null while Previews are off. */
  domain(): string | null;
  status(floorId: string, pullRequest: number): Promise<PreviewStatus>;
  /** Starts one at the pull request's head, unless one is live. */
  start(floorId: string, pullRequest: number): Promise<PreviewStatus>;
  stop(floorId: string, pullRequest: number): Promise<PreviewStatus>;
  /** Stops the one there is, and starts one at the head now. */
  restart(floorId: string, pullRequest: number): Promise<PreviewStatus>;
  /** An address that opens it once, within a minute. */
  link(floorId: string, pullRequest: number): Promise<PreviewLink>;

  // The door: what the server asks as it serves a Preview's host.
  /** Whether a Preview of this id is live, for its certificate. */
  isLive(id: string): boolean;
  /** Spends a link's token: a new session's, or undefined if it is refused. */
  enter(id: string, token: string): Promise<string | undefined>;
  /**
   * A running Preview, for a request holding one of its sessions; the
   * request counts as use. Undefined for any other.
   */
  visit(
    id: string,
    sessions: readonly string[],
  ): { readonly port: number; connect(): Socket } | undefined;

  /** Clears what an earlier AI Office left, and starts watching. */
  begin(): Promise<void>;
  /** Stops every Preview, for AI Office stopping. */
  end(): Promise<void>;
}

interface Live {
  readonly id: string;
  readonly floor: FloorRecord;
  readonly pullRequest: number;
  readonly headSha: string;
  readonly port: number;
  readonly startedAt: Date;
  readonly workspace: string;
  readonly abort: AbortController;
  /** By hash, with when each link expires. */
  readonly links: Map<string, number>;
  readonly sessions: Set<string>;
  running: boolean;
  lastUsed: number;
  container?: PreviewContainer;
  /** Its start, which its end waits for. */
  starting?: Promise<void>;
  ending?: Promise<void>;
}

const hash = (value: string): string =>
  createHash("sha256").update(value).digest("base64url");

const newToken = (): string => randomBytes(32).toString("base64url");

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The most of a Preview's output shown and kept, from its end. */
const maxShownOutput = 16_000;

// Terminal control sequences, which a page would show as they are.
const controlSequences =
  // eslint-disable-next-line no-control-regex
  /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])|[\u0000-\u0008\u000b-\u001a\u001c-\u001f\u007f]/g;

export function createPreviews(options: PreviewsOptions): Previews {
  const { store, github, events } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const probeMs = options.probeMs ?? 1000;
  const startTimeoutMs = options.startTimeoutMs ?? 15 * 60 * 1000;
  const pullRequestMs = options.pullRequestMs ?? 10_000;
  const report = (error: unknown, what: string) =>
    options.onError?.(error, what);

  const lives = new Map<string, Live>();
  const liveOf = (floorId: string, pullRequest: number): Live | undefined =>
    [...lives.values()].find(
      (live) => live.floor.id === floorId && live.pullRequest === pullRequest,
    );

  let settings: PreviewSettings | undefined;
  let domain: string | null = null;
  const readSettings = async (): Promise<PreviewSettings> => {
    settings = await options.settings();
    domain = effectivePreviewDomain(settings, options.officeUrl);
    return settings;
  };

  // Starts, one at a time: two at once could both find room for one more.
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = turn.then(work, work);
    turn = next.catch(() => undefined);
    return next;
  };

  /** Its output as the Owner may see it: whole lines, redacted. */
  const shown = (output: string): string => {
    const plain = redactor.redactText(
      output
        .replaceAll("\r\n", "\n")
        .replaceAll(controlSequences, "")
        .replaceAll("\u001b", ""),
    );
    if (plain.length <= maxShownOutput) {
      return plain;
    }
    const end = plain.slice(-maxShownOutput);
    return end.slice(end.indexOf("\n") + 1);
  };
  const outputOf = (live: Live): string =>
    live.container === undefined ? "" : shown(live.container.output());

  // What GitHub last said of each pull request, for a few seconds.
  const pullRequests = new Map<
    string,
    { readonly at: number; readonly answer: Promise<PullRequest | undefined> }
  >();
  const readPullRequest = (
    floor: FloorRecord,
    number: number,
    fresh = false,
  ): Promise<PullRequest | undefined> => {
    const key = `${floor.id}\n${String(number)}`;
    const known = pullRequests.get(key);
    if (
      !fresh &&
      known !== undefined &&
      now().getTime() - known.at < pullRequestMs
    ) {
      return known.answer;
    }
    const answer = github.repository(floor.repository).getPullRequest(number);
    pullRequests.set(key, { at: now().getTime(), answer });
    answer.catch(() => {
      // Asked again next time.
      if (pullRequests.get(key)?.answer === answer) {
        pullRequests.delete(key);
      }
    });
    return answer;
  };
  const isOpen = (pullRequest: PullRequest): boolean =>
    pullRequest.state === "open" && !pullRequest.merged;

  // Commits between two never change, so each is counted once.
  const counted = new Map<string, number>();
  const commitsBehind = async (
    client: RepositoryClient,
    from: string,
    to: string,
  ): Promise<number | null> => {
    if (from === to) {
      return 0;
    }
    const key = `${client.fullName}\n${from}\n${to}`;
    const known = counted.get(key);
    if (known !== undefined) {
      return known;
    }
    try {
      const { aheadBy } = await client.compareBranches(from, to);
      counted.set(key, aheadBy);
      return aheadBy;
    } catch {
      return null;
    }
  };

  const floorOf = async (floorId: string): Promise<FloorRecord> => {
    const floor = await options.floors.get(floorId);
    if (floor === undefined) {
      throw new PreviewError(
        previewErrorCodes.pullRequestClosed,
        "There is no such pull request on this Floor.",
      );
    }
    return floor;
  };

  const unavailable = (floor: FloorRecord): PreviewUnavailableReason | null =>
    options.host === undefined
      ? "no_sandboxes"
      : domain === null
        ? "no_domain"
        : floor.previewCommand.trim() === "" || floor.previewPort === null
          ? "no_start_command"
          : null;

  const unavailableText: Readonly<Record<PreviewUnavailableReason, string>> = {
    no_sandboxes:
      "Previews need sandboxes, which are not set up: set SANDBOX_GATEWAY_URL.",
    no_domain:
      "Previews need a preview domain: set one in General Settings, under Previews.",
    no_start_command:
      "Previews need this Floor's Start command and Port: set them in Floor settings.",
  };

  const previewOf = async (
    floor: FloorRecord,
    record: PreviewRecord,
  ): Promise<Preview> => {
    const live = lives.get(record.id);
    const latest = await readPullRequest(floor, record.pullRequest).catch(
      (error: unknown) => {
        report(error, "The pull request was not read.");
        return undefined;
      },
    );
    const latestSha = latest?.head.sha ?? record.headSha;
    return {
      id: record.id,
      floorId: record.floorId,
      pullRequest: record.pullRequest,
      state: record.state,
      headSha: record.headSha,
      latestSha,
      behind:
        latest === undefined
          ? null
          : await commitsBehind(
              github.repository(floor.repository),
              record.headSha,
              latestSha,
            ),
      reason: record.reason,
      output: live === undefined ? record.output : outputOf(live),
      startedAt: record.startedAt.toISOString(),
      endedAt: record.endedAt?.toISOString() ?? null,
    };
  };

  const status = async (
    floorId: string,
    pullRequest: number,
  ): Promise<PreviewStatus> => {
    const floor = await floorOf(floorId);
    await readSettings();
    const record = await store.get(floorId, pullRequest);
    return {
      unavailable: unavailable(floor),
      preview: record === undefined ? null : await previewOf(floor, record),
      openedSha: record?.openedSha ?? null,
    };
  };

  const removed = { recursive: true, force: true, maxRetries: 5 };

  /** Ends a Preview once, whoever asks first: its container, then its row. */
  const finish = (
    live: Live,
    how:
      | { readonly state: "failed"; readonly reason: string }
      | { readonly state: "stopped"; readonly reason: PreviewStopReason },
  ): Promise<void> => {
    live.ending ??= (async () => {
      const output = outputOf(live);
      live.running = false;
      live.links.clear();
      live.sessions.clear();
      live.abort.abort();
      const reason =
        how.state === "failed"
          ? redactor.redactText(how.reason).slice(0, 1000)
          : previewStopReasonText[how.reason];
      // A container may still be being made: it is removed once it is.
      await live.starting?.catch(() => undefined);
      try {
        await live.container?.remove();
        await rm(live.workspace, removed);
      } catch (error) {
        report(error, "A Preview was not cleared away whole.");
      }
      lives.delete(live.id);
      try {
        await store.update(live.id, {
          state: how.state,
          reason,
          output,
          endedAt: now(),
        });
        const about = {
          version: 1,
          floorId: live.floor.id,
          pullRequest: live.pullRequest,
          headSha: live.headSha,
        } as const;
        await events.publish(
          how.state === "failed"
            ? { type: "preview.failed", ...about, reason }
            : { type: "preview.stopped", ...about, reason: how.reason },
        );
      } catch (error) {
        report(error, "A Preview's end was not recorded.");
      }
    })();
    return live.ending;
  };

  /** Whether its app answers a request: any answer will do. */
  const answers = (live: Live, container: PreviewContainer) =>
    new Promise<boolean>((resolve) => {
      const socket = container.connect();
      const done = (answered: boolean) => {
        clearTimeout(timer);
        live.abort.signal.removeEventListener("abort", stopped);
        socket.destroy();
        resolve(answered);
      };
      const stopped = () => {
        done(false);
      };
      live.abort.signal.addEventListener("abort", stopped);
      const timer = setTimeout(() => {
        done(false);
      }, 10_000);
      socket.on("error", () => {
        done(false);
      });
      socket.on("close", () => {
        done(false);
      });
      socket.on("data", (chunk: Buffer) => {
        done(chunk.toString("latin1").startsWith("HTTP/"));
      });
      socket.write(
        `GET / HTTP/1.1\r\nHost: localhost:${String(live.port)}\r\nConnection: close\r\n\r\n`,
      );
    });

  const pause = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener("abort", done);
    });

  /** Clones the head, starts its container and waits for it to answer. */
  const run = async (live: Live, branch: string): Promise<void> => {
    const { floor, headSha } = live;
    const { host } = options;
    if (host === undefined || floor.previewPort === null) {
      throw new Error(unavailableText.no_sandboxes);
    }
    const { signal } = live.abort;
    const client = github.repository(floor.repository);
    await makeWorkDir(options.workDir);
    // Its token is its own, reads only, and is revoked before anything of
    // the branch runs: none is in the container (FR-263).
    const token = await client.readOnlyToken();
    try {
      const repository = await client.get();
      await cloneRepository({
        url: options.cloneUrl?.(repository) ?? `${repository.htmlUrl}.git`,
        token: token.token,
        branch,
        into: live.workspace,
        signal,
      });
    } finally {
      await client.revokeToken(token.token).catch(() => undefined);
    }
    // Exactly the head the Owner asked for, whatever was pushed meanwhile.
    await runGit(
      "check out the pull request's head",
      ["checkout", "--quiet", "--detach", headSha],
      { cwd: live.workspace, signal },
    );
    const environment = previewEnvironment({
      port: live.port,
      secrets: (await options.floorSecrets?.(floor.id)) ?? [],
    });
    if (options.isAiAccountCredential !== undefined) {
      await refuseAiAccountCredentials(
        environment,
        options.isAiAccountCredential,
      );
    }
    signal.throwIfAborted();
    const container = await host.start({
      id: live.id,
      workspace: live.workspace,
      setup: floor.setupCommand.trim(),
      command: floor.previewCommand.trim(),
      port: live.port,
      environment,
    });
    // Stopped while it was being made, `finish` removes it all the same.
    live.container = container;
    let ended: { readonly code: number | null } | undefined;
    const exit = container.exited.then((code) => {
      ended = { code };
    });
    const giveUpAt = Date.now() + startTimeoutMs;
    const exitText = () =>
      ended?.code === null || ended?.code === undefined
        ? "Its app ended before it answered."
        : `Its app ended with exit code ${String(ended.code)} before it answered.`;
    for (;;) {
      if (signal.aborted) {
        return;
      }
      if (ended !== undefined) {
        throw new Error(exitText());
      }
      if (await answers(live, container)) {
        break;
      }
      if (Date.now() >= giveUpAt) {
        throw new Error(
          `Nothing answered on port ${String(live.port)} within ${String(Math.round(startTimeoutMs / 60_000))} minutes. The app must listen on 0.0.0.0, not only on localhost: the Preview's HOST and PORT say so.`,
        );
      }
      await Promise.race([pause(probeMs, signal), exit]);
    }
    if (live.ending !== undefined) {
      return;
    }
    live.running = true;
    live.lastUsed = now().getTime();
    await store.update(live.id, { state: "running" });
    await events.publish({
      type: "preview.running",
      version: 1,
      floorId: floor.id,
      pullRequest: live.pullRequest,
      headSha,
    });
    void exit.then(() => finish(live, { state: "stopped", reason: "exited" }));
  };

  const startNow = async (
    floorId: string,
    number: number,
  ): Promise<PreviewStatus> => {
    const floor = await floorOf(floorId);
    const { limit } = await readSettings();
    const why = unavailable(floor);
    if (why !== null || floor.previewPort === null) {
      const reason = why ?? "no_start_command";
      throw new PreviewError(
        previewErrorCodes.unavailable,
        unavailableText[reason],
        reason,
      );
    }
    const existing = liveOf(floorId, number);
    if (existing !== undefined && existing.ending === undefined) {
      return status(floorId, number);
    }
    await existing?.ending;
    const pullRequest = await readPullRequest(floor, number, true);
    if (pullRequest === undefined || !isOpen(pullRequest)) {
      throw new PreviewError(
        previewErrorCodes.pullRequestClosed,
        `Pull request #${String(number)} is not open, so it has no Preview.`,
      );
    }
    // Those ending still have their containers.
    if (lives.size >= limit) {
      const others = [...lives.values()]
        .map(
          (live) => `#${String(live.pullRequest)} on ${live.floor.repository}`,
        )
        .join(", ");
      throw new PreviewError(
        previewErrorCodes.limitReached,
        `${limit === 1 ? "One Preview may" : `${String(limit)} Previews may`} run at once, and ${others} ${lives.size === 1 ? "is" : "are"} running. Stop one, or raise the limit in General Settings.`,
      );
    }
    const id = randomBytes(16).toString("hex");
    const startedAt = now();
    const live: Live = {
      id,
      floor,
      pullRequest: number,
      headSha: pullRequest.head.sha,
      port: floor.previewPort,
      startedAt,
      workspace: join(options.workDir, id),
      abort: new AbortController(),
      links: new Map(),
      sessions: new Set(),
      running: false,
      lastUsed: startedAt.getTime(),
    };
    lives.set(id, live);
    try {
      await store.start({
        id,
        floorId,
        pullRequest: number,
        headSha: live.headSha,
        startedAt,
      });
      await events.publish({
        type: "preview.starting",
        version: 1,
        floorId,
        pullRequest: number,
        headSha: live.headSha,
      });
    } catch (error) {
      lives.delete(id);
      throw error;
    }
    live.starting = run(live, pullRequest.head.name);
    void live.starting.catch((error: unknown) =>
      finish(live, { state: "failed", reason: reasonOf(error) }),
    );
    return status(floorId, number);
  };

  const stopEvery = async (
    reason: PreviewStopReason,
    which: (live: Live) => boolean = () => true,
  ): Promise<void> => {
    await Promise.all(
      [...lives.values()]
        .filter(which)
        .map((live) => finish(live, { state: "stopped", reason })),
    );
  };

  /** Stops those left idle, and those whose pull request has closed. */
  const check = async (floorId?: string): Promise<void> => {
    await stopEvery(
      "idle",
      (live) =>
        live.running &&
        now().getTime() - live.lastUsed >= previewIdleMinutes * 60 * 1000,
    );
    for (const live of [...lives.values()]) {
      if (floorId !== undefined && live.floor.id !== floorId) {
        continue;
      }
      try {
        const pullRequest = await readPullRequest(
          live.floor,
          live.pullRequest,
          floorId !== undefined,
        );
        if (pullRequest !== undefined && !isOpen(pullRequest)) {
          await finish(live, {
            state: "stopped",
            reason: "pull_request_closed",
          });
        }
      } catch (error) {
        report(error, "A Preview's pull request was not read.");
      }
    }
  };
  const looked = (floorId?: string) => {
    void check(floorId).catch((error: unknown) => {
      report(error, "Previews were not checked.");
    });
  };

  let timer: NodeJS.Timeout | undefined;
  let unsubscribe = (): void => undefined;

  return {
    domain: () => domain,
    status,
    start: (floorId, number) => inTurn(() => startNow(floorId, number)),
    async stop(floorId, number) {
      const live = liveOf(floorId, number);
      if (live !== undefined) {
        await finish(live, { state: "stopped", reason: "owner" });
      }
      return status(floorId, number);
    },
    restart: (floorId, number) =>
      inTurn(async () => {
        const live = liveOf(floorId, number);
        if (live !== undefined) {
          await finish(live, { state: "stopped", reason: "owner" });
        }
        return startNow(floorId, number);
      }),
    async link(floorId, number) {
      await readSettings();
      const live = liveOf(floorId, number);
      if (live === undefined || !live.running || domain === null) {
        throw new PreviewError(
          previewErrorCodes.notRunning,
          "This Preview is not running.",
        );
      }
      const token = newToken();
      const at = now().getTime();
      for (const [old, expires] of live.links) {
        if (expires <= at) {
          live.links.delete(old);
        }
      }
      live.links.set(hash(token), at + previewLinkSeconds * 1000);
      const url = new URL(
        previewEntryPath,
        previewOrigin({
          id: live.id,
          domain,
          officeUrl: options.officeUrl,
          localPort: options.localPort,
        }),
      );
      url.searchParams.set("link", token);
      return { url: url.href };
    },

    isLive: (id) => lives.has(id),
    async enter(id, token) {
      const live = lives.get(id);
      const key = hash(token);
      const expires = live?.links.get(key);
      if (live === undefined || expires === undefined) {
        return undefined;
      }
      // Spent, whether or not it was still in time.
      live.links.delete(key);
      if (!live.running || expires <= now().getTime()) {
        return undefined;
      }
      const session = newToken();
      live.sessions.add(hash(session));
      live.lastUsed = now().getTime();
      await store.update(id, { openedSha: live.headSha });
      return session;
    },
    visit(id, sessions) {
      const live = lives.get(id);
      const container = live?.container;
      if (
        live === undefined ||
        container === undefined ||
        !live.running ||
        !sessions.some((session) => live.sessions.has(hash(session)))
      ) {
        return undefined;
      }
      live.lastUsed = now().getTime();
      return { port: live.port, connect: () => container.connect() };
    },

    async begin() {
      await readSettings().catch((error: unknown) => {
        report(error, "The Previews' settings were not read.");
      });
      if (options.host !== undefined) {
        await options.host.sweep().catch((error: unknown) => {
          report(error, "Earlier Previews were not cleared away.");
        });
        await mkdir(options.workDir, { recursive: true, mode: 0o700 });
        for (const left of await readdir(options.workDir)) {
          if (!lives.has(left)) {
            await rm(join(options.workDir, left), removed).catch(
              (error: unknown) => {
                report(error, "An earlier Preview's clone was not deleted.");
              },
            );
          }
        }
      }
      for (const record of await store.live()) {
        if (lives.has(record.id)) {
          continue;
        }
        await store.update(record.id, {
          state: "stopped",
          reason: previewStopReasonText.ai_office_restarted,
          endedAt: now(),
        });
        await events.publish({
          type: "preview.stopped",
          version: 1,
          floorId: record.floorId,
          pullRequest: record.pullRequest,
          headSha: record.headSha,
          reason: "ai_office_restarted",
        });
      }
      unsubscribe = events.subscribe(
        async ({ event }) => {
          if (event.type === "config.changed") {
            if (event.keys.some((key) => key.startsWith("previews."))) {
              const before = domain;
              await readSettings();
              if (domain !== before) {
                await stopEvery("settings_changed");
              }
            }
          } else if (event.type === "floor.archived") {
            await stopEvery("owner", (live) => live.floor.id === event.floorId);
          } else if ("floorId" in event && event.floorId !== null) {
            if (event.type === "repository.changed") {
              // Its head may have moved on: the next look asks GitHub.
              pullRequests.clear();
            }
            looked(event.floorId);
          }
        },
        {
          types: [
            "config.changed",
            "floor.archived",
            "pull_request.merged",
            "branch.pushed",
            "repository.changed",
          ],
        },
      );
      timer = setInterval(() => {
        looked();
      }, options.checkMs ?? 30_000);
      timer.unref();
    },
    async end() {
      clearInterval(timer);
      unsubscribe();
      await stopEvery("ai_office_restarted");
    },
  };
}
