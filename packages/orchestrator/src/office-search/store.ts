import {
  batches,
  directChatMessages,
  managerChatMessages,
  notices,
  plans,
  searchEntries,
  searchIssueReads,
  type Database,
} from "@ai-office/db";
import {
  batchGoalSchema,
  matchesWords,
  noticePositionSchema,
  planItemSchema,
  planLeftOutSchema,
  wordsOf,
  type FoundChat,
  type FoundConversation,
  type SearchKind,
} from "@ai-office/shared";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  lte,
  notExists,
  notInArray,
  or,
  sql,
} from "drizzle-orm";

import type { BatchStore } from "../batches/store.ts";
import type { DirectChatMessageRecord } from "../direct-chats/store.ts";
import type { FloorStore } from "../floors/store.ts";
import type { ChatMessageRecord } from "../manager/store.ts";
import type { NoticeRecord } from "../notices/store.ts";

// Where Office Search's index is kept (Office search PRD, FR-360 to
// FR-368): the `search_entries` table, or memory for tests. An entry refers
// to what it came from, so whatever deletes that deletes the entry too, in
// the same transaction (FR-366). The text given to it is redacted already;
// what it reads from the other tables to be indexed is not.

/** The kinds kept in the index; settings are in the code. */
export type IndexedKind = Exclude<SearchKind, "setting">;

/** Something to find: before it is redacted, or as the index has it. */
export interface SearchDocument {
  /** What it came from, such as `issue:web-shop:12`. */
  readonly ref: string;
  readonly kind: IndexedKind;
  readonly floorId: string | null;
  readonly title: string;
  readonly body: string;
  readonly at: Date;
  /** For `chat`: the message, and the Agent of a direct chat. */
  readonly message?: { readonly chat: FoundChat; readonly id: number };
  readonly agentId?: string | null;
  readonly noticeId?: string;
  readonly plan?: { readonly batchId: number; readonly version: number };
  readonly issue?: { readonly number: number; readonly url: string };
}

/** What AI Office keeps itself, and so indexes from its own database. */
export const keptSources = ["manager", "direct", "notice", "plan"] as const;
export type KeptSource = (typeof keptSources)[number];

export interface StoredSearch {
  readonly words: readonly string[];
  /** What was typed, trimmed: matched against whole titles and numbers. */
  readonly text: string;
  readonly kind?: IndexedKind | undefined;
  readonly floorId?: string | undefined;
  readonly includeArchived: boolean;
  readonly limit: number;
}

export interface FoundDocument extends SearchDocument {
  /** Its number or its whole title is what was typed. */
  readonly exact: boolean;
  readonly rank: number;
}

export interface OfficeSearchStore {
  /** Up to `limit` of a source not in the index, or changed since. */
  unindexed(source: KeptSource, limit: number): Promise<SearchDocument[]>;
  /** Writes entries, in place of any from the same source. */
  put(documents: readonly SearchDocument[]): Promise<void>;
  /** Deletes a Floor's entries of a kind but for these. */
  keepOnly(
    floorId: string,
    kind: IndexedKind,
    refs: readonly string[],
  ): Promise<void>;
  /** The index in pages, to redact it again: entries after `after`. */
  page(
    after: number,
    limit: number,
  ): Promise<{ readonly id: number; readonly document: SearchDocument }[]>;
  /** When a Floor's issues were last read; undefined when never. */
  issueReads(
    floorId: string,
  ): Promise<{ readonly readAt: Date; readonly allReadAt: Date } | undefined>;
  recordIssueRead(floorId: string, at: Date, all: boolean): Promise<void>;
  /** Best first: exact, then by rank, then newest. */
  search(search: StoredSearch): Promise<FoundDocument[]>;
  /** A chat message with those around it; undefined when it is gone. */
  conversation(
    chat: FoundChat,
    id: number,
  ): Promise<FoundConversation | undefined>;
}

/** The Manager chat's messages worth finding; the rest are its workings. */
const managerKinds = [
  "owner",
  "command",
  "reply",
  "report",
  "grilling",
  "summary",
  "plan",
] as const;
const directKinds = ["owner", "reply"] as const;

/** How many messages are shown before the one found, and after it. */
const messagesAround = 10;

/** The most of a text that is indexed: far more than GitHub lets one hold. */
const maxIndexed = 100_000;

const managerDocument = (message: {
  readonly id: number;
  readonly floorId: string;
  readonly text: string;
  readonly createdAt: Date;
}): SearchDocument => ({
  ref: `manager:${String(message.id)}`,
  kind: "chat",
  floorId: message.floorId,
  title: "",
  body: message.text,
  at: message.createdAt,
  message: { chat: "manager", id: message.id },
});

const directDocument = (message: {
  readonly id: number;
  readonly floorId: string | null;
  readonly agentId: string | null;
  readonly text: string;
  readonly createdAt: Date;
}): SearchDocument => ({
  ref: `direct:${String(message.id)}`,
  kind: "chat",
  floorId: message.floorId,
  title: "",
  body: message.text,
  at: message.createdAt,
  message: { chat: "direct", id: message.id },
  agentId: message.agentId,
});

const noticeDocument = (
  notice: Pick<
    NoticeRecord,
    "id" | "floorId" | "title" | "details" | "positions" | "createdAt"
  >,
): SearchDocument => ({
  ref: `notice:${notice.id}`,
  kind: "notice",
  floorId: notice.floorId,
  title: notice.title,
  body: [
    ...notice.positions.map(({ label, text }) => `${label}: ${text}`),
    ...(notice.details === null ? [] : [notice.details]),
  ].join("\n"),
  at: notice.createdAt,
  noticeId: notice.id,
});

const planDocument = (plan: {
  readonly batchId: number;
  readonly version: number;
  readonly floorId: string;
  readonly summary: string;
  readonly goal: unknown;
  readonly items: unknown;
  readonly leftOut: unknown;
  readonly createdAt: Date;
}): SearchDocument => {
  // A Plan from before one of these was kept is found by the rest.
  const goal = batchGoalSchema.safeParse(plan.goal).data;
  const items = planItemSchema.array().safeParse(plan.items).data ?? [];
  const leftOut = planLeftOutSchema.array().safeParse(plan.leftOut).data ?? [];
  return {
    ref: `plan:${String(plan.batchId)}`,
    kind: "plan",
    floorId: plan.floorId,
    title: `Plan for Batch ${String(plan.batchId)}`,
    body: [
      goal?.text ?? "",
      plan.summary,
      ...items.map(
        ({ issue, title, note }) => `#${String(issue)} ${title}. ${note}`,
      ),
      ...leftOut.map(
        ({ issue, reason }) => `Left out #${String(issue)}: ${reason}`,
      ),
    ]
      .filter((line) => line !== "")
      .join("\n"),
    at: plan.createdAt,
    plan: { batchId: plan.batchId, version: plan.version },
  };
};

const foundMessage = (message: {
  readonly id: number;
  readonly kind: string;
  readonly text: string;
  readonly createdAt: Date;
}): FoundConversation["messages"][number] => ({
  id: message.id,
  byOwner: message.kind === "owner",
  text: message.text,
  at: message.createdAt.toISOString(),
});

/** The words an entry is found by, those of its title and of its body. */
const indexedWords = (document: SearchDocument) => ({
  title: wordsOf(
    `${document.issue === undefined ? "" : `${String(document.issue.number)} `}${document.title}`,
  ).join(" "),
  body: wordsOf(document.body.slice(0, maxIndexed)).join(" "),
});

/** The issue number typed, as "214" or "#214". */
const numberIn = (text: string): number | undefined => {
  const digits = /^#?(\d{1,9})$/.exec(text)?.[1];
  return digits === undefined ? undefined : Number(digits);
};

/** What the memory store reads, as the database reads its tables. */
export interface MemorySearchSources {
  readonly floors: Pick<FloorStore, "get">;
  readonly managerChat: { readonly messages: readonly ChatMessageRecord[] };
  readonly directChats: {
    readonly messages: readonly DirectChatMessageRecord[];
  };
  readonly notices: { readonly notices: ReadonlyMap<string, NoticeRecord> };
  readonly batches: Pick<BatchStore, "latestPlan" | "get"> & {
    readonly batches: ReadonlyMap<number, unknown>;
  };
}

/** Keeps the index in memory: for tests. */
export function memoryOfficeSearchStore(
  sources: MemorySearchSources,
): OfficeSearchStore {
  let entries: { readonly id: number; document: SearchDocument }[] = [];
  const reads = new Map<string, { readAt: Date; allReadAt: Date }>();
  let nextId = 1;

  const documents = async (source: KeptSource): Promise<SearchDocument[]> => {
    switch (source) {
      case "manager":
        return sources.managerChat.messages
          .filter(({ kind }) => managerKinds.some((each) => each === kind))
          .map(managerDocument);
      case "direct":
        return sources.directChats.messages
          .filter(({ kind }) => directKinds.some((each) => each === kind))
          .map(directDocument);
      case "notice":
        return [...sources.notices.notices.values()].map(noticeDocument);
      case "plan": {
        const plans: SearchDocument[] = [];
        for (const batchId of sources.batches.batches.keys()) {
          const plan = await sources.batches.latestPlan(batchId);
          const batch = await sources.batches.get(batchId);
          if (plan !== undefined && batch !== undefined) {
            plans.push(
              planDocument({
                ...plan,
                floorId: batch.floorId,
                goal: batch.goal,
              }),
            );
          }
        }
        return plans;
      }
    }
  };

  /** Drops the entries whose source has gone, as the database does. */
  const prune = async (): Promise<void> => {
    const there = new Set(
      (await Promise.all(keptSources.map(documents)))
        .flat()
        .map(({ ref }) => ref),
    );
    entries = entries.filter(
      ({ document: { ref, kind } }) =>
        kind === "issue" || kind === "guideline" || there.has(ref),
    );
  };

  return {
    async unindexed(source, limit) {
      await prune();
      const known = new Map(
        entries.map(({ document }) => [document.ref, document.plan?.version]),
      );
      return (await documents(source))
        .filter(
          ({ ref, plan }) =>
            !known.has(ref) || known.get(ref) !== plan?.version,
        )
        .slice(0, limit);
    },
    put(added) {
      for (const document of added) {
        const known = entries.find(({ document: { ref } }) => {
          return ref === document.ref;
        });
        if (known === undefined) {
          entries.push({ id: nextId, document });
          nextId += 1;
        } else {
          known.document = document;
        }
      }
      return Promise.resolve();
    },
    keepOnly(floorId, kind, refs) {
      entries = entries.filter(
        ({ document }) =>
          document.floorId !== floorId ||
          document.kind !== kind ||
          refs.includes(document.ref),
      );
      return Promise.resolve();
    },
    page: (after, limit) =>
      Promise.resolve(entries.filter(({ id }) => id > after).slice(0, limit)),
    issueReads: (floorId) => Promise.resolve(reads.get(floorId)),
    recordIssueRead(floorId, at, all) {
      reads.set(floorId, {
        readAt: at,
        allReadAt: all ? at : (reads.get(floorId)?.allReadAt ?? at),
      });
      return Promise.resolve();
    },
    async search({ words, text, kind, floorId, includeArchived, limit }) {
      await prune();
      const number = numberIn(text);
      const found: FoundDocument[] = [];
      for (const { document } of entries) {
        const indexed = indexedWords(document);
        const byNumber =
          number !== undefined && document.issue?.number === number;
        const floor =
          document.floorId === null
            ? undefined
            : await sources.floors.get(document.floorId);
        if (
          (byNumber ||
            matchesWords(`${indexed.title} ${indexed.body}`, words)) &&
          (kind === undefined || document.kind === kind) &&
          (floorId === undefined || document.floorId === floorId) &&
          (includeArchived || (floor?.archivedAt ?? null) === null)
        ) {
          found.push({
            ...document,
            exact:
              byNumber || document.title.toLowerCase() === text.toLowerCase(),
            rank: matchesWords(indexed.title, words) ? 0.6 : 0.1,
          });
        }
      }
      return found
        .sort(
          (a, b) =>
            Number(b.exact) - Number(a.exact) ||
            b.rank - a.rank ||
            b.at.getTime() - a.at.getTime(),
        )
        .slice(0, limit);
    },
    conversation(chat, id) {
      const all: readonly {
        readonly id: number;
        readonly floorId: string | null;
        readonly agentId: string | null;
        readonly kind: string;
        readonly text: string;
        readonly createdAt: Date;
        readonly chat?: string;
      }[] =
        chat === "manager"
          ? sources.managerChat.messages
          : sources.directChats.messages;
      const message = all.find((each) => each.id === id);
      if (message === undefined) {
        return Promise.resolve(undefined);
      }
      const kinds: readonly string[] =
        chat === "manager" ? managerKinds : directKinds;
      const beside = all.filter(
        (each) =>
          each.floorId === message.floorId &&
          each.chat === message.chat &&
          (kinds.includes(each.kind) || each.id === id),
      );
      const at = beside.indexOf(message);
      return Promise.resolve({
        floorId: message.floorId,
        agentId: chat === "manager" ? null : message.agentId,
        messages: beside
          .slice(Math.max(0, at - messagesAround), at + messagesAround + 1)
          .map(foundMessage),
      });
    },
  };
}

type Row = typeof searchEntries.$inferSelect;

/** The columns read back: all but the words, which only Postgres reads. */
const columns = {
  id: searchEntries.id,
  ref: searchEntries.ref,
  kind: searchEntries.kind,
  floorId: searchEntries.floorId,
  managerMessageId: searchEntries.managerMessageId,
  directMessageId: searchEntries.directMessageId,
  noticeId: searchEntries.noticeId,
  batchId: searchEntries.batchId,
  planVersion: searchEntries.planVersion,
  issue: searchEntries.issue,
  url: searchEntries.url,
  agentId: searchEntries.agentId,
  title: searchEntries.title,
  body: searchEntries.body,
  at: searchEntries.at,
};

const documentOf = (row: Omit<Row, "words">): SearchDocument => {
  const messageId = row.managerMessageId ?? row.directMessageId;
  return {
    ref: row.ref,
    // The table's check lets in no other.
    kind: row.kind as IndexedKind,
    floorId: row.floorId,
    title: row.title,
    body: row.body,
    at: row.at,
    ...(messageId === null
      ? {}
      : {
          message: {
            chat: row.managerMessageId === null ? "direct" : "manager",
            id: messageId,
          },
          agentId: row.agentId,
        }),
    ...(row.noticeId === null ? {} : { noticeId: row.noticeId }),
    ...(row.batchId === null || row.planVersion === null
      ? {}
      : { plan: { batchId: row.batchId, version: row.planVersion } }),
    ...(row.issue === null || row.url === null
      ? {}
      : { issue: { number: row.issue, url: row.url } }),
  };
};

// How much of a search is ranked, so that it stays quick (FR-368).
/** The newest chats, and the newest of the rest, tried first. */
const newestTried = 2000;
/** This many of those with the words make them common ones. */
const commonFrom = 500;
/** The most found by less common words that are ranked. */
const maxRanked = 5000;

/** Keeps the index in the `search_entries` table. */
export function databaseOfficeSearchStore(db: Database): OfficeSearchStore {
  return {
    async unindexed(source, limit) {
      const entry = db.select({ id: searchEntries.id }).from(searchEntries);
      // Newest first, so what is most likely looked for is found first
      // while a year of it is indexed.
      switch (source) {
        case "manager":
          return (
            await db
              .select({
                id: managerChatMessages.id,
                floorId: managerChatMessages.floorId,
                text: managerChatMessages.text,
                createdAt: managerChatMessages.createdAt,
              })
              .from(managerChatMessages)
              .where(
                and(
                  inArray(managerChatMessages.kind, [...managerKinds]),
                  notExists(
                    entry.where(
                      eq(
                        searchEntries.managerMessageId,
                        managerChatMessages.id,
                      ),
                    ),
                  ),
                ),
              )
              .orderBy(desc(managerChatMessages.id))
              .limit(limit)
          ).map(managerDocument);
        case "direct":
          return (
            await db
              .select({
                id: directChatMessages.id,
                floorId: directChatMessages.floorId,
                agentId: directChatMessages.agentId,
                text: directChatMessages.text,
                createdAt: directChatMessages.createdAt,
              })
              .from(directChatMessages)
              .where(
                and(
                  inArray(directChatMessages.kind, [...directKinds]),
                  notExists(
                    entry.where(
                      eq(searchEntries.directMessageId, directChatMessages.id),
                    ),
                  ),
                ),
              )
              .orderBy(desc(directChatMessages.id))
              .limit(limit)
          ).map(directDocument);
        case "notice":
          return (
            await db
              .select({
                id: notices.id,
                floorId: notices.floorId,
                title: notices.title,
                details: notices.details,
                positions: notices.positions,
                createdAt: notices.createdAt,
              })
              .from(notices)
              .where(
                notExists(entry.where(eq(searchEntries.noticeId, notices.id))),
              )
              .orderBy(desc(notices.createdAt))
              .limit(limit)
          ).map((row) =>
            noticeDocument({
              ...row,
              positions: noticePositionSchema.array().parse(row.positions),
            }),
          );
        case "plan":
          return (
            await db
              .select({
                batchId: plans.batchId,
                version: plans.version,
                floorId: batches.floorId,
                summary: plans.summary,
                goal: batches.goal,
                items: plans.items,
                leftOut: plans.leftOut,
                createdAt: plans.createdAt,
              })
              .from(plans)
              .innerJoin(batches, eq(batches.id, plans.batchId))
              .where(
                and(
                  sql`${plans.version} = (SELECT max(latest.version) FROM ${plans} latest WHERE latest.batch_id = ${plans.batchId})`,
                  notExists(
                    entry.where(
                      and(
                        eq(searchEntries.batchId, plans.batchId),
                        eq(searchEntries.planVersion, plans.version),
                      ),
                    ),
                  ),
                ),
              )
              .orderBy(desc(plans.batchId))
              .limit(limit)
          ).map(planDocument);
      }
    },

    async put(documents) {
      if (documents.length === 0) {
        return;
      }
      const updated = Object.fromEntries(
        [
          "floor_id",
          "plan_version",
          "issue",
          "url",
          "agent_id",
          "title",
          "body",
          "words",
          "at",
        ].map((name) => [
          name.replaceAll(/_([a-z])/g, (_, letter: string) =>
            letter.toUpperCase(),
          ),
          sql.raw(`excluded."${name}"`),
        ]),
      );
      await db
        .insert(searchEntries)
        .values(
          documents.map((document) => {
            const words = indexedWords(document);
            return {
              ref: document.ref,
              kind: document.kind,
              floorId: document.floorId,
              managerMessageId:
                document.message?.chat === "manager"
                  ? document.message.id
                  : null,
              directMessageId:
                document.message?.chat === "direct"
                  ? document.message.id
                  : null,
              noticeId: document.noticeId ?? null,
              batchId: document.plan?.batchId ?? null,
              planVersion: document.plan?.version ?? null,
              issue: document.issue?.number ?? null,
              url: document.issue?.url ?? null,
              agentId: document.agentId ?? null,
              title: document.title,
              body: document.body,
              // A word in the title counts for more than one in the text.
              words: sql<string>`setweight(to_tsvector('simple', ${words.title}), 'A') || setweight(to_tsvector('simple', ${words.body}), 'D')`,
              at: document.at,
            };
          }),
        )
        .onConflictDoUpdate({ target: searchEntries.ref, set: updated });
    },

    async keepOnly(floorId, kind, refs) {
      await db
        .delete(searchEntries)
        .where(
          and(
            eq(searchEntries.floorId, floorId),
            eq(searchEntries.kind, kind),
            refs.length === 0
              ? undefined
              : notInArray(searchEntries.ref, [...refs]),
          ),
        );
    },

    async page(after, limit) {
      const rows = await db
        .select(columns)
        .from(searchEntries)
        .where(gt(searchEntries.id, after))
        .orderBy(asc(searchEntries.id))
        .limit(limit);
      return rows.map((row) => ({ id: row.id, document: documentOf(row) }));
    },

    async issueReads(floorId) {
      const [row] = await db
        .select({
          readAt: searchIssueReads.readAt,
          allReadAt: searchIssueReads.allReadAt,
        })
        .from(searchIssueReads)
        .where(eq(searchIssueReads.floorId, floorId));
      return row;
    },

    async recordIssueRead(floorId, at, all) {
      await db
        .insert(searchIssueReads)
        .values({ floorId, readAt: at, allReadAt: at })
        .onConflictDoUpdate({
          target: searchIssueReads.floorId,
          set: { readAt: at, ...(all ? { allReadAt: at } : {}) },
        });
    },

    async search({ words, text, kind, floorId, includeArchived, limit }) {
      // Letters and digits only, each quoted, so none is an operator.
      const query = sql`to_tsquery('simple', ${words.map((word) => `'${word}':*`).join(" & ")})`;
      const number = numberIn(text);
      const isExact =
        number === undefined
          ? sql`lower(${searchEntries.title}) = lower(${text})`
          : sql`(${searchEntries.issue} = ${number} OR lower(${searchEntries.title}) = lower(${text}))`;
      const wanted = and(
        kind === undefined ? undefined : eq(searchEntries.kind, kind),
        floorId === undefined ? undefined : eq(searchEntries.floorId, floorId),
        includeArchived
          ? undefined
          : sql`(${searchEntries.floorId} IS NULL OR ${searchEntries.floorId} IN (SELECT id FROM floors WHERE archived_at IS NULL))`,
      );
      return db.transaction(async (tx) => {
        // Postgres takes reading every entry to be cheap, not counting the
        // unpacking of each one's words: it is kept to the indexes.
        await tx.execute(sql`SET LOCAL enable_seqscan = off`);
        const exact = await tx
          .select({ id: searchEntries.id })
          .from(searchEntries)
          .where(and(sql`${searchEntries.kind} <> 'chat'`, isExact, wanted))
          .orderBy(desc(searchEntries.at))
          .limit(limit);
        const candidates = new Set(exact.map(({ id }) => id));
        // Ranking reads each one's words, so of very many the newest are
        // ranked. Chats apart, as there are more of them than of the rest.
        const groups =
          kind === undefined
            ? [sql`<> 'chat'`, sql`= 'chat'`]
            : [kind === "chat" ? sql`= 'chat'` : sql`<> 'chat'`];
        for (const group of groups) {
          const inGroup = and(sql`${searchEntries.kind} ${group}`, wanted);
          // A word that many of the newest have is found in those alone: to
          // find each entry with it would take too long.
          const newest = tx
            .select({ id: searchEntries.id, words: searchEntries.words })
            .from(searchEntries)
            .where(inGroup)
            .orderBy(desc(searchEntries.at))
            .limit(newestTried)
            .as("newest");
          let found = await tx
            .select({ id: newest.id })
            .from(newest)
            .where(sql`${newest.words} @@ ${query}`);
          if (found.length < commonFrom) {
            found = await tx
              .select({ id: searchEntries.id })
              .from(searchEntries)
              .where(and(sql`${searchEntries.words} @@ ${query}`, inGroup))
              .orderBy(desc(searchEntries.at))
              .limit(maxRanked);
          }
          for (const { id } of found) {
            candidates.add(id);
          }
        }
        if (candidates.size === 0) {
          return [];
        }
        const isFirst = sql<boolean>`coalesce(${isExact}, false)`;
        const rank = sql<number>`ts_rank(${searchEntries.words}, ${query})`;
        const rows = await tx
          .select({ ...columns, exact: isFirst, rank })
          .from(searchEntries)
          .where(
            sql`${searchEntries.id} = ANY(${`{${[...candidates].join(",")}}`}::bigint[])`,
          )
          .orderBy(
            sql`${isFirst} DESC, ${rank} DESC, ${searchEntries.at} DESC, ${searchEntries.id} DESC`,
          )
          .limit(limit);
        return rows.map((row) => ({
          ...documentOf(row),
          exact: row.exact,
          rank: row.rank,
        }));
      });
    },

    async conversation(chat, id) {
      // The same chat: a Floor's Manager chat, or one direct chat.
      if (chat === "manager") {
        const [found] = await db
          .select()
          .from(managerChatMessages)
          .where(eq(managerChatMessages.id, id));
        if (found === undefined) {
          return undefined;
        }
        const read = () =>
          db
            .select({
              id: managerChatMessages.id,
              kind: managerChatMessages.kind,
              text: managerChatMessages.text,
              createdAt: managerChatMessages.createdAt,
            })
            .from(managerChatMessages)
            .$dynamic();
        const beside = and(
          eq(managerChatMessages.floorId, found.floorId),
          or(
            inArray(managerChatMessages.kind, [...managerKinds]),
            eq(managerChatMessages.id, id),
          ),
        );
        const before = await read()
          .where(and(beside, lte(managerChatMessages.id, id)))
          .orderBy(desc(managerChatMessages.id))
          .limit(messagesAround + 1);
        const after = await read()
          .where(and(beside, gt(managerChatMessages.id, id)))
          .orderBy(asc(managerChatMessages.id))
          .limit(messagesAround);
        return {
          floorId: found.floorId,
          agentId: null,
          messages: [...before.reverse(), ...after].map(foundMessage),
        };
      }
      const [found] = await db
        .select()
        .from(directChatMessages)
        .where(eq(directChatMessages.id, id));
      if (found === undefined) {
        return undefined;
      }
      const read = () =>
        db
          .select({
            id: directChatMessages.id,
            kind: directChatMessages.kind,
            text: directChatMessages.text,
            createdAt: directChatMessages.createdAt,
          })
          .from(directChatMessages)
          .$dynamic();
      const beside = and(
        eq(directChatMessages.chat, found.chat),
        or(
          inArray(directChatMessages.kind, [...directKinds]),
          eq(directChatMessages.id, id),
        ),
      );
      const before = await read()
        .where(and(beside, lte(directChatMessages.id, id)))
        .orderBy(desc(directChatMessages.id))
        .limit(messagesAround + 1);
      const after = await read()
        .where(and(beside, gt(directChatMessages.id, id)))
        .orderBy(asc(directChatMessages.id))
        .limit(messagesAround);
      return {
        floorId: found.floorId,
        agentId: found.agentId,
        messages: [...before.reverse(), ...after].map(foundMessage),
      };
    },
  };
}
