import type { GitHubApp, Issue } from "@ai-office/github";
import {
  createRedactor,
  extractOf,
  floorSettingsCatalogue,
  matchesWords,
  maxSearchResults,
  officeSettingsCatalogue,
  searchWordsOf,
  settingHref,
  type CataloguedSetting,
  type FoundChat,
  type FoundConversation,
  type OfficeSearchRequest,
  type Redactor,
  type SearchResult,
  type SearchResults,
} from "@ai-office/shared";

import type { AgentStore } from "../agents/store.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import type { ApprovedGuideline } from "../guidelines/approval.ts";
import type { NoticeRecord, NoticeStore } from "../notices/store.ts";
import { createRounds } from "../rounds.ts";
import {
  keptSources,
  type FoundDocument,
  type OfficeSearchStore,
  type SearchDocument,
} from "./store.ts";

// Office Search (Office search PRD, FR-360 to FR-369): an index of what is
// on every Floor, kept up to date in rounds, and searching it. It asks no
// Model, and only the Owner has it. Every text is redacted before it is
// indexed and again before it is shown, and when a new secret is registered
// the whole index is redacted again (FR-365).

/** How often the index is brought up to date (FR-367). */
const roundMs = 30_000;
/** How often a Floor's changed issues are read from GitHub (FR-367). */
const issuesEveryMs = 9 * 60_000;
/** How often all are, so that one deleted on GitHub goes. */
const allIssuesEveryMs = 24 * 60 * 60_000;
/** Read again from before the last reading: clocks differ. */
const overlapMs = 5 * 60_000;
/** Entries dealt with at once, between which the server does other work. */
const pageSize = 200;

export interface OfficeSearch {
  search(request: OfficeSearchRequest): Promise<SearchResults>;
  /** The messages around one found; undefined when it is gone. */
  conversation(
    chat: FoundChat,
    id: number,
  ): Promise<FoundConversation | undefined>;
  /** A Notice found, open or closed; undefined when it is gone. */
  notice(id: string): Promise<NoticeRecord | undefined>;
  /** One round: brings the index up to date now. */
  update(): Promise<void>;
  /** Rounds from now on, until stopped. */
  start(): void;
  stop(): Promise<void>;
}

export interface OfficeSearchOptions {
  readonly store: OfficeSearchStore;
  readonly floors: Pick<FloorStore, "get" | "list">;
  readonly agents: Pick<AgentStore, "list">;
  readonly notices: Pick<NoticeStore, "get">;
  readonly github: GitHubApp;
  /** A Floor's Guidelines in force; none are found when absent. */
  readonly guidelines?: (
    floor: FloorRecord,
  ) => Promise<readonly ApprovedGuideline[]>;
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  /** Told what could not be indexed; it is tried again next round. */
  readonly onError?: (error: unknown, floorId?: string) => void;
}

const issueDocument = (floorId: string, issue: Issue): SearchDocument => ({
  ref: `issue:${floorId}:${String(issue.number)}`,
  kind: "issue",
  floorId,
  title: issue.title,
  body: issue.body,
  at: new Date(issue.updatedAt ?? issue.createdAt ?? 0),
  issue: { number: issue.number, url: issue.htmlUrl },
});

const guidelineDocument = (
  floorId: string,
  guideline: ApprovedGuideline,
  at: Date,
): SearchDocument => ({
  ref: `guideline:${floorId}:${guideline.name}`,
  kind: "guideline",
  floorId,
  title: guideline.name,
  body: [guideline.description ?? "", guideline.body].join("\n").trim(),
  at,
});

type Ranked = SearchResult & {
  readonly exact: boolean;
  readonly rank: number;
};

export function createOfficeSearch(options: OfficeSearchOptions): OfficeSearch {
  const { store, floors, github } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());

  const redacted = (document: SearchDocument): SearchDocument => ({
    ...document,
    title: redactor.redactText(document.title),
    body: redactor.redactText(document.body),
  });

  const put = async (documents: readonly SearchDocument[]): Promise<void> => {
    for (let from = 0; from < documents.length; from += pageSize) {
      await store.put(documents.slice(from, from + pageSize).map(redacted));
    }
  };

  /** The redactor's revision the whole index was last redacted at. */
  let redactedAt: number | undefined;

  const redactAgain = async (): Promise<void> => {
    const revision = redactor.revision();
    if (revision === redactedAt) {
      return;
    }
    let after = 0;
    for (;;) {
      const page = await store.page(after, pageSize);
      const last = page.at(-1);
      if (last === undefined) {
        break;
      }
      after = last.id;
      await store.put(
        page.flatMap(({ document }) => {
          const clean = redacted(document);
          return clean.title === document.title && clean.body === document.body
            ? []
            : [clean];
        }),
      );
    }
    redactedAt = revision;
  };

  const readIssues = async (floor: FloorRecord): Promise<void> => {
    const at = now();
    const reads = await store.issueReads(floor.id);
    if (
      reads !== undefined &&
      at.getTime() - reads.readAt.getTime() < issuesEveryMs
    ) {
      return;
    }
    const all =
      reads === undefined ||
      at.getTime() - reads.allReadAt.getTime() >= allIssuesEveryMs;
    const issues = await github.repository(floor.repository).listIssues({
      state: "all",
      ...(all
        ? {}
        : {
            since: new Date(reads.readAt.getTime() - overlapMs).toISOString(),
          }),
    });
    const documents = issues.map((issue) => issueDocument(floor.id, issue));
    await put(documents);
    if (all) {
      await store.keepOnly(
        floor.id,
        "issue",
        documents.map(({ ref }) => ref),
      );
    }
    await store.recordIssueRead(floor.id, at, all);
  };

  /** What each Floor's Guidelines were when last indexed. */
  const guidelinesSeen = new Map<string, string>();

  const readGuidelines = async (floor: FloorRecord): Promise<void> => {
    const guidelines = await options.guidelines?.(floor);
    if (guidelines === undefined) {
      return;
    }
    const seen = guidelines
      .map(({ name, contentHash }) => `${name} ${contentHash}`)
      .join("\n");
    if (guidelinesSeen.get(floor.id) === seen) {
      return;
    }
    const documents = guidelines.map((guideline) =>
      guidelineDocument(floor.id, guideline, now()),
    );
    await put(documents);
    await store.keepOnly(
      floor.id,
      "guideline",
      documents.map(({ ref }) => ref),
    );
    guidelinesSeen.set(floor.id, seen);
  };

  const attempt = async (
    work: () => Promise<void>,
    floorId?: string,
  ): Promise<void> => {
    try {
      await work();
    } catch (error) {
      options.onError?.(error, floorId);
    }
  };

  const update = async (): Promise<void> => {
    await attempt(redactAgain);
    for (const source of keptSources) {
      await attempt(async () => {
        for (;;) {
          const documents = await store.unindexed(source, pageSize);
          await put(documents);
          if (documents.length < pageSize) {
            return;
          }
        }
      });
    }
    for (const floor of await floors.list()) {
      await attempt(() => readGuidelines(floor), floor.id);
      await attempt(() => readIssues(floor), floor.id);
    }
  };

  const rounds = createRounds({
    run: () => attempt(update),
    intervalMs: () => Promise.resolve(roundMs),
  });

  const settingResults = (
    words: readonly string[],
    text: string,
    request: OfficeSearchRequest,
    on: readonly FloorRecord[],
  ): Ranked[] => {
    const result = (
      setting: CataloguedSetting,
      floor?: FloorRecord,
    ): Ranked[] =>
      matchesWords(`${setting.name} ${setting.description}`, words)
        ? [
            {
              key: `setting:${settingHref(setting, floor?.id)}`,
              kind: "setting",
              floor: floor === undefined ? null : floorOf(floor),
              title: setting.name,
              extract: setting.description,
              at: null,
              href: settingHref(setting, floor?.id),
              exact: setting.name.toLowerCase() === text.toLowerCase(),
              // As a title or a text that has the words ranks in the index.
              rank: matchesWords(setting.name, words) ? 0.6 : 0.05,
            },
          ]
        : [];
    if (request.kind !== undefined && request.kind !== "setting") {
      return [];
    }
    return [
      ...(request.floorId === undefined
        ? officeSettingsCatalogue.flatMap((setting) => result(setting))
        : []),
      ...on
        .filter(
          ({ id }) => request.floorId === undefined || request.floorId === id,
        )
        .flatMap((floor) =>
          floorSettingsCatalogue.flatMap((setting) => result(setting, floor)),
        ),
    ];
  };

  const floorOf = (floor: FloorRecord): SearchResults["floors"][number] => ({
    id: floor.id,
    name: floor.name,
    archived: floor.archivedAt !== null,
  });

  const hrefOf = (found: FoundDocument): string => {
    const floor = encodeURIComponent(found.floorId ?? "");
    if (found.issue !== undefined) {
      return found.issue.url;
    }
    if (found.message !== undefined) {
      const { chat, id } = found.message;
      const page =
        chat === "manager"
          ? `/floors/${floor}/manager`
          : found.floorId === null
            ? "/terminal"
            : `/floors/${floor}/agents/${encodeURIComponent(found.agentId ?? "")}/chat`;
      return `${page}?message=${String(id)}`;
    }
    if (found.plan !== undefined) {
      return `/floors/${floor}/whiteboard?batch=${String(found.plan.batchId)}`;
    }
    if (found.noticeId !== undefined) {
      return `/notices?notice=${encodeURIComponent(found.noticeId)}`;
    }
    return `/floor-settings/${floor}#guideline-${encodeURIComponent(found.title)}`;
  };

  return {
    async search(request) {
      const words = searchWordsOf(request.text);
      if (words.length === 0) {
        return { results: [], more: false, floors: [] };
      }
      const text = request.text.trim();
      const { kind, floorId } = request;
      const includeArchived = request.includeArchived ?? false;
      const [everyFloor, documents] = await Promise.all([
        floors.list({ includeArchived: true }),
        kind === "setting"
          ? []
          : store.search({
              words,
              text,
              kind,
              floorId,
              includeArchived,
              limit: maxSearchResults + 1,
            }),
      ]);
      const searched = everyFloor.filter(
        ({ archivedAt }) => includeArchived || archivedAt === null,
      );
      const byId = new Map(everyFloor.map((floor) => [floor.id, floor]));
      // An Agent is named as it is now, not as it was when it wrote.
      const names = new Map<string, string>();
      for (const id of new Set(
        documents.flatMap((found) =>
          found.message?.chat === "direct" && found.floorId !== null
            ? [found.floorId]
            : [],
        ),
      )) {
        for (const agent of await options.agents.list(id)) {
          names.set(agent.id, agent.name);
        }
      }
      const titleOf = (found: FoundDocument): string => {
        if (found.message === undefined) {
          return redactor.redactText(found.title);
        }
        return found.message.chat === "manager"
          ? "Manager chat"
          : found.floorId === null
            ? "Terminal"
            : `Chat with ${names.get(found.agentId ?? "") ?? "an Agent that has left"}`;
      };
      const results: Ranked[] = documents.map((found) => {
        const floor =
          found.floorId === null ? undefined : byId.get(found.floorId);
        return {
          key: found.ref,
          kind: found.kind,
          floor: floor === undefined ? null : floorOf(floor),
          title:
            found.issue === undefined
              ? titleOf(found)
              : `#${String(found.issue.number)} ${titleOf(found)}`,
          extract: extractOf(redactor.redactText(found.body), words),
          at: found.at.toISOString(),
          href: hrefOf(found),
          exact: found.exact,
          rank: found.rank,
        };
      });
      const ranked = [
        ...results,
        ...settingResults(words, text, request, searched),
      ].sort(
        (a, b) =>
          Number(b.exact) - Number(a.exact) ||
          b.rank - a.rank ||
          (b.at ?? "").localeCompare(a.at ?? ""),
      );
      return {
        results: ranked
          .slice(0, maxSearchResults)
          .map(({ key, kind, floor, title, extract, at, href }) => ({
            key,
            kind,
            floor,
            title,
            extract,
            at,
            href,
          })),
        more: ranked.length > maxSearchResults,
        floors: searched.map(floorOf),
      };
    },

    async conversation(chat, id) {
      const found = await store.conversation(chat, id);
      return found === undefined ? undefined : redactor.redact(found);
    },

    async notice(id) {
      const notice = await options.notices.get(id);
      return notice === undefined ? undefined : redactor.redact(notice);
    },

    update,
    start() {
      rounds.start({ now: true });
    },
    stop: () => rounds.stop(),
  };
}
