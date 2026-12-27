import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

// For tests: a Sentry of one organisation, answering as its API does
// (https://docs.sentry.io/api/), with everything AI Office must not keep in
// what it answers: users, requests, breadcrumbs and local variables.

export interface FakeFrame {
  readonly filename?: string;
  readonly absPath?: string;
  readonly function?: string;
  readonly lineNo?: number | null;
  readonly inApp?: boolean;
  readonly vars?: Readonly<Record<string, unknown>>;
}

export interface FakeSentryError {
  readonly id: string;
  type: string;
  value: string;
  status: "unresolved" | "resolved" | "ignored";
  count: number;
  userCount: number;
  firstSeen: Date;
  lastSeen: Date;
  frames: FakeFrame[];
  /** Merged into what is said of the error, and of its latest event. */
  extra: Readonly<Record<string, unknown>>;
  extraEvent: Readonly<Record<string, unknown>>;
}

export interface FakeSentry {
  readonly address: string;
  readonly token: string;
  readonly organization: string;
  readonly project: string;
  /** Answers as the service does. */
  readonly fetch: typeof fetch;
  /** What was asked, oldest first: each method and path with its query. */
  readonly asked: string[];
  add(error?: Partial<FakeSentryError>): FakeSentryError;
  get(id: string): FakeSentryError;
  /** It happens `times` more at `at`. */
  happens(id: string, at: Date, times?: number): void;
  /** The token stops working, or works again. */
  revoked: boolean;
  /** How many of the next requests meet the rate limit. */
  limited: number;
  /** Seconds it says to wait. */
  retryAfter: number;
  /** Answers every request with this status instead. */
  fails: number | undefined;
  /** Errors that cannot be read one by one. */
  readonly unreadable: Set<string>;
  pageSize: number;
  /** Listens on a port of this machine: for whole-server tests. */
  listen(port?: number): Promise<string>;
  close(): Promise<void>;
}

export function createFakeSentry(
  options: { readonly now?: () => Date } = {},
): FakeSentry {
  const now = options.now ?? (() => new Date());
  const errors = new Map<string, FakeSentryError>();
  let next = 4_000;
  let server: Server | undefined;

  const issue = (error: FakeSentryError) => ({
    id: error.id,
    shortId: `WEB-SHOP-${error.id}`,
    title: `${error.type}: ${error.value}`,
    culprit: "GET /checkout",
    permalink: `https://elsewhere.example/${error.id}`,
    metadata: { type: error.type, value: error.value, filename: "x.ts" },
    status: error.status,
    // In the time asked for: fewer than in its life.
    count: String(Math.min(error.count, 1)),
    userCount: 1,
    firstSeen: error.firstSeen.toISOString(),
    lastSeen: error.lastSeen.toISOString(),
    lifetime: {
      count: String(error.count),
      userCount: error.userCount,
      firstSeen: error.firstSeen.toISOString(),
      lastSeen: error.lastSeen.toISOString(),
      stats: {},
    },
    assignedTo: { email: "someone@staff.example" },
    ...error.extra,
  });

  const latest = (error: FakeSentryError) => ({
    eventID: "e".repeat(32),
    message: error.value,
    user: {
      id: "42",
      email: "shopper@example.com",
      username: "shopper-secret-name",
      ip_address: "203.0.113.7",
    },
    contexts: { device: { name: "Sam's phone" } },
    entries: [
      {
        type: "exception",
        data: {
          values: [
            {
              type: error.type,
              value: error.value,
              // The top frame is the last.
              stacktrace: {
                frames: error.frames.toReversed().map((frame) => ({
                  filename: null,
                  absPath: null,
                  function: null,
                  lineNo: null,
                  inApp: true,
                  context: [[12, "const card = '4242 4242 4242 4242';"]],
                  vars: { password: "local-variable-secret" },
                  ...frame,
                })),
              },
            },
          ],
        },
      },
      {
        type: "breadcrumbs",
        data: { values: [{ message: "breadcrumb-secret" }] },
      },
      {
        type: "request",
        data: {
          url: "https://shop.example/checkout",
          data: { card: "request-body-secret" },
          headers: [["Authorization", "header-secret"]],
          cookies: [["session", "cookie-secret"]],
        },
      },
    ],
    ...error.extraEvent,
  });

  const json = (body: unknown, init: ResponseInit = {}): Response =>
    Response.json(body, init);

  const answer = (request: Request): Response => {
    const url = new URL(request.url);
    fake.asked.push(`${request.method} ${url.pathname}${url.search}`);
    if (request.method !== "GET") {
      return json({ detail: "Method not allowed" }, { status: 405 });
    }
    if (fake.fails !== undefined) {
      return json(
        { detail: "secret detail of the failure" },
        { status: fake.fails },
      );
    }
    if (fake.limited > 0) {
      fake.limited -= 1;
      return json(
        { detail: "You are attempting to use this endpoint too frequently." },
        { status: 429, headers: { "retry-after": String(fake.retryAfter) } },
      );
    }
    if (
      fake.revoked ||
      request.headers.get("authorization") !== `Bearer ${fake.token}`
    ) {
      return json({ detail: "Invalid token" }, { status: 401 });
    }
    const root = `/api/0/organizations/${fake.organization}/issues/`;
    if (!url.pathname.startsWith(root)) {
      return json({ detail: "Not found" }, { status: 404 });
    }
    const [id = "", ...rest] = url.pathname.slice(root.length).split("/");
    if (id === "") {
      if (
        !(url.searchParams.get("query") ?? "").includes(
          `project:${fake.project}`,
        )
      ) {
        return json({ detail: "Invalid query." }, { status: 400 });
      }
      const all = [...errors.values()]
        .filter(({ status }) => status === "unresolved")
        .sort((a, b) => b.lastSeen.getTime() - a.lastSeen.getTime());
      const start = Number(url.searchParams.get("cursor")?.split(":")[1] ?? 0);
      const end = start + fake.pageSize;
      const at = `${url.origin}${url.pathname}`;
      return json(all.slice(start, end).map(issue), {
        headers: {
          link: `<${at}?&cursor=0:0:1>; rel="previous"; results="${String(start > 0)}"; cursor="0:0:1", <${at}?&cursor=0:${String(end)}:0>; rel="next"; results="${String(end < all.length)}"; cursor="0:${String(end)}:0"`,
        },
      });
    }
    const error = errors.get(id);
    if (error === undefined) {
      return json({ detail: "Not found" }, { status: 404 });
    }
    if (fake.unreadable.has(id)) {
      return json({ detail: "Internal error" }, { status: 500 });
    }
    return json(rest[0] === "events" ? latest(error) : issue(error));
  };

  const fake: FakeSentry = {
    address: "https://sentry.example.com",
    token: "sntrys_fake_read_only_token_0123456789",
    organization: "acme",
    project: "web-shop",
    fetch: (input, init) =>
      Promise.resolve(answer(new Request(input as string, init))),
    asked: [],
    add(error = {}) {
      next += 1;
      const at = now();
      const added: FakeSentryError = {
        id: String(next),
        type: "TypeError",
        value: "Cannot read properties of undefined",
        status: "unresolved",
        count: 1,
        userCount: 1,
        firstSeen: at,
        lastSeen: error.firstSeen ?? at,
        frames: [],
        extra: {},
        extraEvent: {},
        ...error,
      };
      errors.set(added.id, added);
      return added;
    },
    get(id) {
      const error = errors.get(id);
      if (error === undefined) {
        throw new Error(`Sentry has no error ${id}.`);
      }
      return error;
    },
    happens(id, at, times = 1) {
      const error = fake.get(id);
      error.count += times;
      error.lastSeen = at;
      error.status = "unresolved";
    },
    revoked: false,
    limited: 0,
    retryAfter: 2,
    fails: undefined,
    unreadable: new Set(),
    pageSize: 100,
    async listen(port = 0) {
      const listening = createServer((request, response) => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(request.headers)) {
          if (typeof value === "string") {
            headers.set(name, value);
          }
        }
        const answered = answer(
          new Request(
            `http://${request.headers.host ?? "localhost"}${request.url ?? "/"}`,
            { method: request.method ?? "GET", headers },
          ),
        );
        void answered.text().then((body) => {
          response.writeHead(
            answered.status,
            Object.fromEntries(answered.headers),
          );
          response.end(body);
        });
      });
      server = listening;
      await new Promise<void>((resolve) => {
        listening.listen(port, "127.0.0.1", resolve);
      });
      return `http://127.0.0.1:${String((listening.address() as AddressInfo).port)}`;
    },
    async close() {
      await new Promise<void>((resolve) => {
        if (server === undefined) {
          resolve();
        } else {
          server.close(() => {
            resolve();
          });
        }
      });
    },
  };
  return fake;
}
