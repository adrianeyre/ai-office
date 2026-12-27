import type { ProductionWatchSettings, Redactor } from "@ai-office/shared";
import { z } from "zod";

import { cleanText } from "./clean.ts";

// Reading a Floor's errors from Sentry (Production Watch PRD, FR-450,
// FR-460), with a token that may only read. Each answer is parsed by an
// allow-list: what a schema here does not name is dropped as it is read, so
// request bodies, headers, cookies, users, breadcrumbs and local variables
// are in nothing AI Office keeps or logs. What is left is cleaned before
// this module gives it to anyone.
//
// Only `GET` is ever sent, so nothing changes in Sentry.

/** One error: a Sentry issue, cleaned. */
export interface SentryError {
  readonly id: string;
  readonly type: string;
  readonly message: string;
  readonly occurrences: number;
  readonly people: number;
  readonly firstSeen: Date;
  readonly lastSeen: Date;
  readonly status: "unresolved" | "resolved" | "other";
}

/** A line of an error's stack, cleaned; not yet matched to a file. */
export interface SentryFrame {
  readonly path: string;
  readonly function: string;
  readonly line: number | null;
}

export interface SentryClient {
  /**
   * The unresolved errors seen since `since`, or all of them, those seen
   * last first. Every page is read, or it fails.
   */
  unresolved(since?: Date): Promise<SentryError[]>;
  /** One error as it is now; undefined when it cannot be found. */
  error(id: string): Promise<SentryError | undefined>;
  /** The application's own frames of its latest event, the top first. */
  frames(id: string): Promise<SentryFrame[]>;
  /** Reads one page: what **Test** does. */
  test(): Promise<void>;
}

/** Sentry could not be read, and why, in words the Owner may see. */
export class SentryReadError extends Error {
  readonly status: number | undefined;

  constructor(message: string, status?: number, options?: ErrorOptions) {
    super(message, options);
    this.name = "SentryReadError";
    this.status = status;
  }
}

const limits = { type: 100, message: 300, function: 100, path: 300 } as const;

const whole = z.preprocess(
  (value) => (typeof value === "string" ? Number(value) : value),
  z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
);
const time = z.iso.datetime({ offset: true }).transform((at) => new Date(at));
const text = z.string().catch("");

/** The only fields read of an error. */
const seen = {
  count: whole,
  userCount: whole,
  firstSeen: time,
  lastSeen: time,
};
const issueSchema = z.object({
  id: z.preprocess(
    (id) => (typeof id === "number" ? String(id) : id),
    z.string().regex(/^\d{1,30}$/),
  ),
  title: text,
  status: text,
  metadata: z.object({ type: text, value: text }).catch({
    type: "",
    value: "",
  }),
  count: whole,
  userCount: whole.catch(0),
  firstSeen: time,
  lastSeen: time,
  // The whole life of the error, rather than the time asked for.
  lifetime: z.object(seen).nullish().catch(null),
});

/** The only fields read of its latest event. */
const frameSchema = z.object({
  filename: text,
  absPath: text,
  function: text,
  lineNo: z.number().int().positive().nullable().catch(null),
  inApp: z.boolean().catch(false),
});
const eventSchema = z.object({
  entries: z
    .array(
      z.object({
        type: text,
        data: z
          .object({
            values: z
              .array(
                z.object({
                  stacktrace: z
                    .object({ frames: z.array(frameSchema).catch([]) })
                    .nullish()
                    .catch(null),
                }),
              )
              .nullish()
              .catch(null),
          })
          .nullish()
          .catch(null),
      }),
    )
    .catch([]),
});

/** Where the next page is, or undefined on the last. */
const nextCursor = (link: string | null): string | undefined => {
  for (const part of (link ?? "").split(/,(?=\s*<)/)) {
    if (part.includes('rel="next"') && part.includes('results="true"')) {
      return /cursor="([^"]+)"/.exec(part)?.[1];
    }
  }
  return undefined;
};

/** As many pages as a first reading may have: 20,000 errors. */
const maxPages = 200;
const maxBytes = 20_000_000;
/** The longest a reading waits for Sentry's rate limit, each time. */
const maxWaitMs = 60_000;
const maxWaits = 5;

export interface SentryOptions {
  readonly settings: ProductionWatchSettings;
  readonly token: string;
  /** Follows ADR 0007: `ownerFetch`, but for tests. */
  readonly fetch: typeof fetch;
  readonly redactor: Redactor;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
  readonly wait?: (ms: number) => Promise<void>;
}

const readBody = async (response: Response): Promise<string> => {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    const bytes = chunk as Uint8Array;
    size += bytes.byteLength;
    if (size > maxBytes) {
      throw new SentryReadError("Sentry's answer was too long to read.");
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
};

export function createSentry(options: SentryOptions): SentryClient {
  const { settings, token, redactor } = options;
  const now = options.now ?? (() => new Date());
  const wait =
    options.wait ??
    ((ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }));
  const root = `${settings.address}/api/0/organizations/${encodeURIComponent(settings.organization)}/issues/`;

  const refusal = (status: number): string =>
    status === 401
      ? "Sentry refused the token: it may have been revoked."
      : status === 403
        ? "Sentry says that the token may not read this project's errors: it needs event:read."
        : status === 404
          ? `Sentry has no organisation “${settings.organization}”, or the token cannot see it.`
          : status === 400
            ? `Sentry did not accept what it was asked: is “${settings.project}” a project of that organisation?`
            : status === 429
              ? "Sentry's rate limit was reached, and did not end in time."
              : status >= 300 && status < 400
                ? "Sentry's address sends its readers to another: give that one."
                : `Sentry answered with status ${String(status)}.`;

  /** One `GET`, waiting out a rate limit (FR-450). */
  const get = async (
    path: string,
    query: Readonly<Record<string, string>>,
  ): Promise<{ readonly body: unknown; readonly link: string | null }> => {
    const url = `${root}${path}?${new URLSearchParams(query).toString()}`;
    for (let waits = 0; ; waits += 1) {
      let response: Response;
      let body: string;
      try {
        response = await options.fetch(url, {
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
          },
          // The token goes to the address the Owner gave, and nowhere else.
          redirect: "manual",
          signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
        });
        body = await readBody(response);
      } catch (error) {
        if (error instanceof SentryReadError) {
          throw error;
        }
        const why =
          error instanceof Error && error.name === "InternalHostError"
            ? error.message
            : error instanceof Error && error.name === "TimeoutError"
              ? "it did not answer in time"
              : "the connection failed";
        throw new SentryReadError(`Sentry could not be reached: ${why}.`);
      }
      if (response.status === 429 && waits < maxWaits) {
        const after = Number(response.headers.get("retry-after"));
        const reset = Number(response.headers.get("x-sentry-rate-limit-reset"));
        const ms =
          Number.isFinite(after) && after > 0
            ? after * 1000
            : reset > 0
              ? Math.max(reset * 1000 - now().getTime(), 0) + 100
              : 1000 * 2 ** waits;
        if (ms <= maxWaitMs) {
          await wait(ms);
          continue;
        }
      }
      if (!response.ok) {
        // Its own words are not repeated: they may hold anything.
        throw new SentryReadError(refusal(response.status), response.status);
      }
      try {
        return {
          body: JSON.parse(body) as unknown,
          link: response.headers.get("link"),
        };
      } catch {
        throw new SentryReadError(
          "Sentry's answer was not one AI Office can read: is the address right?",
        );
      }
    }
  };

  const toError = (value: unknown): SentryError => {
    const parsed = issueSchema.safeParse(value);
    if (!parsed.success) {
      // Which field, never what was in it.
      throw new SentryReadError(
        `Sentry's answer was not one AI Office can read: ${parsed.error.issues.map(({ path }) => path.join(".")).join(", ") || "an error"} is not as it should be.`,
      );
    }
    const { id, title, status, metadata, lifetime, ...now } = parsed.data;
    const at = lifetime ?? now;
    const type = metadata.type === "" ? title : metadata.type;
    return {
      id,
      type: cleanText(redactor, type, limits.type) || "Error",
      message: cleanText(redactor, metadata.value, limits.message),
      occurrences: at.count,
      people: at.userCount,
      firstSeen: at.firstSeen,
      lastSeen: at.lastSeen,
      status:
        status === "unresolved" || status === "resolved" ? status : "other",
    };
  };

  const where = { environment: settings.environment };
  const page = async (
    cursor: string | undefined,
  ): Promise<{ errors: SentryError[]; next: string | undefined }> => {
    const { body, link } = await get("", {
      ...where,
      query: `is:unresolved project:${settings.project}`,
      sort: "date",
      statsPeriod: "90d",
      limit: "100",
      ...(cursor === undefined ? {} : { cursor }),
    });
    if (!Array.isArray(body)) {
      throw new SentryReadError(
        "Sentry's answer was not a list of errors: is the address right?",
      );
    }
    return { errors: body.map(toError), next: nextCursor(link) };
  };

  return {
    async unresolved(since) {
      const found = new Map<string, SentryError>();
      const cursors = new Set<string>();
      let cursor: string | undefined;
      for (let read = 0; read < maxPages; read += 1) {
        const { errors, next } = await page(cursor);
        for (const error of errors) {
          found.set(error.id, error);
        }
        const oldest = errors.at(-1);
        if (
          next === undefined ||
          cursors.has(next) ||
          oldest === undefined ||
          (since !== undefined && oldest.lastSeen < since)
        ) {
          break;
        }
        cursors.add(next);
        cursor = next;
      }
      return [...found.values()].filter(
        ({ lastSeen }) => since === undefined || lastSeen >= since,
      );
    },

    async error(id) {
      try {
        return toError((await get(`${encodeURIComponent(id)}/`, where)).body);
      } catch (error) {
        if (error instanceof SentryReadError && error.status === 404) {
          return undefined;
        }
        throw error;
      }
    },

    async frames(id) {
      const { body } = await get(
        `${encodeURIComponent(id)}/events/latest/`,
        where,
      );
      const event = eventSchema.safeParse(body);
      if (!event.success) {
        return [];
      }
      const stacks = event.data.entries
        .filter(({ type }) => type === "exception")
        .flatMap(({ data }) => data?.values ?? [])
        .map(({ stacktrace }) => stacktrace?.frames ?? []);
      // The error itself is the last of a chain, and its top frame too.
      return stacks
        .toReversed()
        .flatMap((frames) => frames.toReversed())
        .filter(({ inApp }) => inApp)
        .map(({ filename, absPath, lineNo, function: name }) => ({
          path: (filename === "" ? absPath : filename)
            .replace(/[?#].*$/s, "")
            .slice(0, limits.path),
          function: cleanText(redactor, name, limits.function),
          line: lineNo,
        }));
    },

    async test() {
      await page(undefined);
    },
  };
}

/** Where a person sees the error in Sentry: made here, never read there. */
export const sentryLink = (
  settings: Pick<ProductionWatchSettings, "address" | "organization">,
  id: string,
): string =>
  `${settings.address}/organizations/${encodeURIComponent(settings.organization)}/issues/${encodeURIComponent(id)}/`;
