import type { EventBus } from "@ai-office/events";
import { isGitHubError, type GitHubApp, type Issue } from "@ai-office/github";
import {
  createRedactor,
  floorErrorCodes,
  intakeLabel,
  pipelineLabels,
  requestInboxErrorCodes,
  type AdoptedRequest,
  type AdoptRequest,
  type InboxRequest,
  type Redactor,
  type RequestInbox,
  type RequestInboxErrorCode,
} from "@ai-office/shared";

import { FloorError } from "../floors/errors.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import { fromOwner } from "../intake/intake.ts";
import type { RequestInboxStore } from "./store.ts";

// The Request Inbox (Request inbox PRD, FR-347 to FR-354; ADR 0029): the
// open issues somebody else opened on a Floor's repository, for the Owner
// alone. They are read from GitHub each time and kept nowhere, so no
// prompt can be given one. Adopting one files a new issue holding exactly
// what the Owner typed; only its number is known to have come from the
// original, and that is said in a comment, which no Agent is given.

/** The most of a request's text the inbox shows. */
const maxShownBody = 20_000;

/** Why a request could not be adopted. */
export class RequestInboxError extends Error {
  readonly code: RequestInboxErrorCode;

  constructor(code: RequestInboxErrorCode, message: string) {
    super(message);
    this.name = "RequestInboxError";
    this.code = code;
  }
}

export interface RequestInboxService {
  list(floorId: string): Promise<RequestInbox>;
  adopt(
    floorId: string,
    issue: number,
    words: AdoptRequest,
  ): Promise<AdoptedRequest>;
  dismiss(floorId: string, issues: readonly number[]): Promise<void>;
}

export interface RequestInboxOptions {
  readonly store: RequestInboxStore;
  readonly floors: Pick<FloorStore, "get">;
  readonly github: GitHubApp;
  readonly events: EventBus;
  /** The Owner's login on GitHub, read afresh. */
  readonly ownerLogin: () => Promise<string>;
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  /** Told when a comment could not be posted; the adoption stands. */
  readonly onError?: (error: unknown) => void;
}

/**
 * Whether an issue is somebody else's, and so kept from every Agent: AI
 * Office did not file it, and the Owner neither opened it nor labelled it
 * `ai-office` themselves.
 */
export async function isOutsideIssue(
  github: GitHubApp,
  floor: Pick<FloorRecord, "repository">,
  issue: Issue,
  owner: string,
): Promise<boolean> {
  if (
    issue.byApp === true ||
    issue.author.toLowerCase() === owner.toLowerCase()
  ) {
    return false;
  }
  // Who labelled it is only asked of an issue that has the label.
  return (
    !issue.labels.some((label) => label.toLowerCase() === intakeLabel) ||
    !(await fromOwner(github, floor, issue, owner))
  );
}

export function createRequestInbox(
  options: RequestInboxOptions,
): RequestInboxService {
  const { store, github, events } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());

  const floorOf = async (
    floorId: string,
    changing: boolean,
  ): Promise<FloorRecord> => {
    const floor = await options.floors.get(floorId);
    if (floor === undefined) {
      throw new FloorError(
        floorErrorCodes.floorNotFound,
        `There is no Floor "${floorId}".`,
      );
    }
    if (changing && floor.archivedAt !== null) {
      throw new FloorError(
        floorErrorCodes.floorArchived,
        `The Floor "${floor.name}" is archived.`,
      );
    }
    return floor;
  };

  const shown = (issue: Issue): InboxRequest => {
    const body = redactor.redactText(issue.body);
    return {
      issue: issue.number,
      url: issue.htmlUrl,
      title: redactor.redactText(issue.title),
      body: body.slice(0, maxShownBody),
      cut: body.length > maxShownBody,
      author: issue.author,
      createdAt: issue.createdAt ?? null,
    };
  };

  const notThere = (issue: number) =>
    new RequestInboxError(
      requestInboxErrorCodes.notFound,
      `Issue #${String(issue)} is not in the inbox any more.`,
    );

  const adopt = async (
    floor: FloorRecord,
    issue: number,
    words: AdoptRequest,
  ): Promise<AdoptedRequest> => {
    if (
      [words.title, words.body].some(
        (text) => redactor.redactText(text) !== text,
      )
    ) {
      throw new RequestInboxError(
        requestInboxErrorCodes.credential,
        "Your words hold something that looks like a credential. Take it out, then adopt the request.",
      );
    }
    const repository = github.repository(floor.repository);
    const original = await repository
      .getIssue(issue)
      .catch((error: unknown) => {
        if (isGitHubError(error, 404)) {
          throw notThere(issue);
        }
        throw error;
      });
    if (
      original.state === "closed" ||
      (await store.handled(floor.id)).has(issue) ||
      !(await isOutsideIssue(
        github,
        floor,
        original,
        await options.ownerLogin(),
      ))
    ) {
      throw notThere(issue);
    }
    const label = pipelineLabels.find(({ name }) => name === intakeLabel);
    if (label !== undefined) {
      await repository.ensureLabel(label);
    }
    // The Owner's words and nothing else: not even the original's number.
    const filed = await repository.createIssue({
      title: words.title,
      body: words.body,
      labels: [intakeLabel],
    });
    await store.adopt(floor.id, { issue, adoptedAs: filed.number }, now());
    const say = async (on: number, text: string): Promise<boolean> => {
      try {
        await repository.createComment(on, text);
        return true;
      } catch (error) {
        options.onError?.(error);
        return false;
      }
    };
    await say(
      filed.number,
      `The Owner adopted this from #${String(issue)}, in their own words.`,
    );
    const reporterTold = words.tellReporter
      ? await say(
          issue,
          `Thank you for this. It has been taken up as #${String(filed.number)}.`,
        )
      : null;
    await events.publish({
      type: "request.adopted",
      version: 1,
      floorId: floor.id,
      issue: filed.number,
      url: filed.htmlUrl,
      from: issue,
      reporterTold,
    });
    return { issue: filed.number, url: filed.htmlUrl, reporterTold };
  };

  // One adoption at a time, so a request adopted twice at once files one
  // issue: the second finds it handled.
  let last: Promise<unknown> = Promise.resolve();

  return {
    async list(floorId) {
      const floor = await floorOf(floorId, false);
      const [handled, owner, open] = await Promise.all([
        store.handled(floorId),
        options.ownerLogin(),
        github.repository(floor.repository).listIssues({ state: "open" }),
      ]);
      const requests: InboxRequest[] = [];
      for (const issue of open) {
        if (
          !handled.has(issue.number) &&
          (await isOutsideIssue(github, floor, issue, owner))
        ) {
          requests.push(shown(issue));
        }
      }
      return { requests: requests.sort((a, b) => b.issue - a.issue) };
    },
    async adopt(floorId, issue, words) {
      const floor = await floorOf(floorId, true);
      const adopting = last
        .catch(() => undefined)
        .then(() => adopt(floor, issue, words));
      last = adopting;
      return adopting;
    },
    async dismiss(floorId, issues) {
      const floor = await floorOf(floorId, true);
      const handled = await store.handled(floor.id);
      const fresh = [...new Set(issues)].filter((each) => !handled.has(each));
      if (fresh.length === 0) {
        return;
      }
      await store.dismiss(floor.id, fresh, now());
      await events.publish({
        type: "request.dismissed",
        version: 1,
        floorId: floor.id,
        issues: fresh,
      });
    },
  };
}
