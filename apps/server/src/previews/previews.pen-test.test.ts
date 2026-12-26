import { createServer, request, type IncomingMessage } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  createPreviews,
  memoryStores,
  type Previews,
} from "@ai-office/orchestrator";
import {
  fakePreviewHost,
  gitBackedGitHub,
  gitIn,
} from "@ai-office/orchestrator/testing";
import type { PreviewStatus } from "@ai-office/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { buildApp } from "../app.ts";
import { createLogger } from "../logger.ts";
import { signIn, testAuth, testSessionSecret } from "../test-support.ts";

// Previews seen from outside (Seeing the change PRD, FR-261, FR-262; ADR
// 0025): AI Office's own server, listening, with the app a pull request
// brought standing in as an attacker's. A guessed, replayed or expired link
// is refused; nothing of AI Office's reaches the app; and AI Office's API
// takes nothing from a Preview's pages, on a local install too, where the
// two are both on `localhost` names. What the app's container can reach is
// probed with a real one, in docker/preview-relay/preview.pen-test.test.ts.

const repository = "adrianeyre/web-shop";
const proxySecret = "fake-pen-test-proxy-secret-0000000000";

interface Answer {
  readonly status: number;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

interface Stage {
  readonly server: FastifyInstance;
  readonly previews: Previews;
  readonly owner: Awaited<ReturnType<typeof signIn>>;
  readonly officeUrl: string;
  /** What the app was asked, as it saw it. */
  readonly seen: IncomingMessage[];
  /** What the app answers `/` with, beside its page. */
  readonly answering: { headers: Record<string, string | string[]> };
  wait(seconds: number): void;
  ask(
    host: string,
    path: string,
    options?: {
      readonly method?: string;
      readonly headers?: Record<string, string>;
      readonly body?: string;
    },
  ): Promise<Answer>;
  /** Asks to upgrade: the status, and what came back once upgraded. */
  upgrade(
    host: string,
    headers: Record<string, string>,
  ): Promise<{ status: number; body: string }>;
  /** Starts a pull request's Preview; a link to it. */
  link(pullRequest: number): Promise<URL>;
  /** Opens a link: the Preview's cookie. */
  open(link: URL): Promise<string>;
}

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {
    await close();
  }
});

async function stage(
  options: { readonly officeUrl?: string; readonly domain?: string } = {},
): Promise<Stage> {
  const officeUrl = options.officeUrl ?? "http://localhost:3045";
  const directory = await mkdtemp(join(tmpdir(), "ai-office-previews-"));
  closers.push(() => rm(directory, { recursive: true, force: true }));
  const remote = join(directory, "remote.git");
  const seed = join(directory, "seed");
  await gitIn(directory, "init", "--quiet", "--bare", "-b", "main", remote);
  await gitIn(directory, "clone", "--quiet", remote, seed);
  await gitIn(seed, "checkout", "--quiet", "-b", "main");
  for (const branch of ["main", "one", "two"]) {
    if (branch !== "main") {
      await gitIn(seed, "checkout", "--quiet", "-b", branch, "main");
    }
    await writeFile(join(seed, `${branch}.txt`), branch);
    await gitIn(seed, "add", ".");
    await gitIn(seed, "commit", "--quiet", "-m", branch);
    await gitIn(seed, "push", "--quiet", "origin", branch);
  }
  const fake = createFakeGitHub();
  fake.installRepository(repository);
  const github = gitBackedGitHub(fake, remote);
  const stores = memoryStores();
  const events = createEventBus({ store: memoryEventStore() });
  const clock = { now: new Date("2026-12-26T09:00:00.000Z") };
  const seen: IncomingMessage[] = [];
  const answering: Stage["answering"] = { headers: {} };
  const previews = createPreviews({
    store: stores.previews,
    floors: stores.floors,
    github,
    events,
    settings: () =>
      Promise.resolve({ domain: options.domain ?? null, limit: 2 }),
    officeUrl,
    host: fakePreviewHost({
      app: (run) => {
        const app = createServer((asked, response) => {
          seen.push(asked);
          let body = "";
          asked.on("data", (chunk: Buffer) => (body += chunk.toString()));
          asked.on("end", () => {
            response.writeHead(asked.url === "/moved" ? 302 : 200, {
              "content-type": "text/html",
              ...answering.headers,
            });
            response.end(`${run.id} ${body}`);
          });
        });
        app.on("upgrade", (asked, socket: Socket) => {
          seen.push(asked);
          socket.on("error", () => socket.destroy());
          socket.write(
            "HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\nhello",
          );
        });
        return app;
      },
    }),
    workDir: join(directory, "previews"),
    cloneUrl: () => remote,
    now: () => clock.now,
    probeMs: 5,
  });
  await previews.begin();
  const server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth({ now: () => clock.now }),
    stores,
    events,
    github,
    previews,
    publicUrl: officeUrl,
    trustProxy: 1,
    proxySecret,
  });
  closers.push(async () => {
    await previews.end();
    await server.close();
  });
  await server.listen({ port: 0, host: "127.0.0.1" });
  const { port } = server.server.address() as AddressInfo;
  const owner = await signIn(server);
  await server.inject({
    method: "POST",
    url: "/api/floors",
    headers: owner.headers,
    payload: { repository },
  });
  await stores.floors.update("web-shop", {
    previewCommand: "pnpm dev",
    previewPort: 5173,
  });
  for (const head of ["one", "two"]) {
    await github
      .repository(repository)
      .createPullRequest({ title: head, body: "", head, base: "main" });
  }
  // The app is asked whether it answers as it starts: not what is looked at.
  const api = async (pullRequest: number, action: string) =>
    server.inject({
      method: action === "" ? "GET" : "POST",
      url: `/api/floors/web-shop/pull-requests/${String(pullRequest)}/preview${action}`,
      headers: owner.headers,
    });
  const ask: Stage["ask"] = (
    host,
    path,
    { method = "GET", headers = {}, body } = {},
  ) =>
    new Promise((resolve, reject) => {
      const asked = request(
        {
          host: "127.0.0.1",
          port,
          path,
          method,
          headers: { host, ...headers },
        },
        (answer) => {
          let text = "";
          answer.on("data", (chunk: Buffer) => (text += chunk.toString()));
          answer.on("end", () => {
            resolve({
              status: answer.statusCode ?? 0,
              headers: answer.headers,
              body: text,
            });
          });
        },
      );
      asked.on("error", reject);
      asked.end(body);
    });
  return {
    server,
    previews,
    owner,
    officeUrl,
    seen,
    answering,
    wait: (seconds) => {
      clock.now = new Date(clock.now.getTime() + seconds * 1000);
    },
    ask,
    upgrade: (host, headers) =>
      new Promise((resolve, reject) => {
        const asked = request({
          host: "127.0.0.1",
          port,
          path: "/socket",
          headers: {
            host,
            connection: "Upgrade",
            upgrade: "websocket",
            ...headers,
          },
        });
        asked.on("error", reject);
        asked.on("response", (answer) => {
          answer.resume();
          resolve({ status: answer.statusCode ?? 0, body: "" });
        });
        asked.on("upgrade", (answer, socket, head: Buffer) => {
          const done = (body: string) => {
            socket.destroy();
            resolve({ status: answer.statusCode ?? 0, body });
          };
          if (head.length > 0) {
            done(head.toString());
          } else {
            socket.on("data", (chunk: Buffer) => {
              done(chunk.toString());
            });
          }
        });
        asked.end();
      }),
    async link(pullRequest) {
      await api(pullRequest, "/start");
      await expect
        .poll(
          async () =>
            (await api(pullRequest, "")).json<PreviewStatus>().preview?.state,
          { timeout: 15_000 },
        )
        .toBe("running");
      seen.length = 0;
      const made = await api(pullRequest, "/link");
      expect(made.statusCode).toBe(200);
      return new URL(made.json<{ url: string }>().url);
    },
    async open(link) {
      const entered = await ask(link.host, link.pathname + link.search);
      expect(entered.status).toBe(303);
      return String(entered.headers["set-cookie"]).split(";", 1)[0] ?? "";
    },
  };
}

describe("a Preview's link (#132 AC2)", () => {
  it("opens it once, for a cookie on its own host name; replayed, guessed or expired, it is refused", async () => {
    const it_ = await stage();
    const link = await it_.link(1);
    expect(link.host).toMatch(/^[0-9a-f]{32}\.localhost:3045$/);
    const path = link.pathname + link.search;
    const entered = await it_.ask(link.host, path);
    expect(entered.status).toBe(303);
    expect(entered.headers.location).toBe("/");
    expect(entered.headers["referrer-policy"]).toBe("no-referrer");
    expect(entered.headers["set-cookie"]).toEqual([
      expect.stringMatching(
        /^ai_office_preview=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax$/,
      ),
    ]);
    // A replay, and with HEAD, which spends nothing either.
    expect((await it_.ask(link.host, path)).status).toBe(403);
    // A guess, at the right host.
    for (const guess of ["", "?link=", `?link=${"A".repeat(43)}`]) {
      expect((await it_.ask(link.host, link.pathname + guess)).status).toBe(
        403,
      );
    }
    // Expired: a minute later.
    const late = await it_.link(1);
    it_.wait(60);
    expect((await it_.ask(late.host, late.pathname + late.search)).status).toBe(
      403,
    );
    expect(it_.seen).toEqual([]);
  });

  it("opens no other Preview, nor does its session, and no name but a Preview's is served", async () => {
    const it_ = await stage();
    const one = await it_.link(1);
    const two = await it_.link(2);
    // One's link at Two's host.
    expect((await it_.ask(two.host, one.pathname + one.search)).status).toBe(
      403,
    );
    const cookie = await it_.open(one);
    expect((await it_.ask(one.host, "/", { headers: { cookie } })).status).toBe(
      200,
    );
    expect((await it_.ask(two.host, "/", { headers: { cookie } })).status).toBe(
      403,
    );
    expect((await it_.upgrade(two.host, { cookie })).status).toBe(403);
    // Without a session: nothing, not even that it is there.
    const without = await it_.ask(one.host, "/");
    const nobody = await it_.ask(`${"0".repeat(32)}.localhost:3045`, "/");
    expect(without.status).toBe(403);
    expect(nobody).toMatchObject({ status: 403, body: without.body });
    // And under the preview domain AI Office itself is not there: neither
    // its API, its health check, nor its Gateway.
    for (const path of ["/api/session", "/health", "/v1/models", "/login"]) {
      expect(
        (
          await it_.ask("anything.localhost:3045", path, {
            headers: { cookie: it_.owner.cookie },
          })
        ).status,
        path,
      ).toBe(403);
    }
  });

  it("is given only to the signed-in Owner, for a POST with their CSRF token (#131 AC1)", async () => {
    const it_ = await stage();
    await it_.link(1);
    const url = "/api/floors/web-shop/pull-requests/1/preview";
    for (const action of ["/start", "/restart", "/stop", "/link"]) {
      expect(
        (await it_.server.inject({ method: "POST", url: url + action }))
          .statusCode,
        action,
      ).toBe(401);
      expect(
        (
          await it_.server.inject({
            method: "POST",
            url: url + action,
            headers: { cookie: it_.owner.cookie },
          })
        ).statusCode,
        action,
      ).toBe(403);
      expect(
        (
          await it_.server.inject({
            method: "GET",
            url: url + action,
            headers: it_.owner.headers,
          })
        ).statusCode,
        action,
      ).toBe(404);
    }
    expect((await it_.server.inject({ method: "GET", url })).statusCode).toBe(
      401,
    );
  });

  it("over https, is exchanged for a cookie no other host name can set", async () => {
    const it_ = await stage({
      officeUrl: "https://office.example.com",
      domain: "previews.example.net",
    });
    const link = await it_.link(1);
    expect(link.origin).toMatch(
      /^https:\/\/[0-9a-f]{32}\.previews\.example\.net$/,
    );
    const entered = await it_.ask(link.host, link.pathname + link.search);
    expect(entered.headers["set-cookie"]).toEqual([
      expect.stringMatching(
        /^__Host-ai_office_preview=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Secure$/,
      ),
    ]);
  });

  it("a certificate is allowed only for a live Preview's name", async () => {
    const it_ = await stage();
    const link = await it_.link(1);
    const allowed = async (domain: string) =>
      (
        await it_.server.inject({
          url: `/api/preview-certificate?domain=${encodeURIComponent(domain)}`,
        })
      ).statusCode;
    expect(await allowed(link.hostname)).toBe(200);
    for (const name of [
      `${"0".repeat(32)}.localhost`,
      "www.localhost",
      "localhost",
      "example.com",
      "",
    ]) {
      expect(await allowed(name), name).toBe(404);
    }
    await it_.previews.stop("web-shop", 1);
    expect(await allowed(link.hostname)).toBe(404);
  });
});

describe("nothing of AI Office's reaches the app (#132 AC3)", () => {
  it("not its session, the preview cookie, the proxy's proof, nor its address", async () => {
    const it_ = await stage();
    const link = await it_.link(1);
    const cookie = await it_.open(link);
    const answer = await it_.ask(link.host, "/basket?a=1", {
      method: "POST",
      body: "two apples",
      headers: {
        cookie: `theme=dark; ${cookie}; ${it_.owner.cookie}; __Host-ai_office_preview=x; basket=7`,
        "content-type": "text/plain",
        origin: `http://${link.host}`,
        referer: `http://${link.host}/shop?b=2`,
        "sec-fetch-site": "same-origin",
        "x-ai-office-proxy": proxySecret,
        "x-forwarded-for": "203.0.113.9",
        "x-forwarded-host": link.host,
        "x-forwarded-proto": "https",
        "x-real-ip": "203.0.113.9",
        forwarded: "for=203.0.113.9",
      },
    });
    expect(answer.status).toBe(200);
    expect(answer.body).toMatch(/ two apples$/);
    const [asked] = it_.seen;
    expect(asked?.url).toBe("/basket?a=1");
    expect(asked?.headers).toEqual({
      host: "localhost:5173",
      cookie: "theme=dark; basket=7",
      "content-type": "text/plain",
      origin: "http://localhost:5173",
      referer: "http://localhost:5173/shop?b=2",
      "sec-fetch-site": "same-origin",
      connection: expect.any(String) as string,
      "content-length": "10",
    });
    const all = JSON.stringify(it_.seen.map(({ rawHeaders }) => rawHeaders));
    for (const secret of [
      it_.owner.cookie.split("=")[1] ?? "",
      it_.owner.csrfToken,
      cookie.split("=")[1] ?? "",
      proxySecret,
      testSessionSecret,
      "3045",
    ]) {
      expect(all).not.toContain(secret);
    }
    // The way from AI Office carries its address in no header either.
    it_.seen.length = 0;
    await it_.ask(link.host, "/", {
      headers: { cookie, referer: "http://localhost:3045/floors/web-shop" },
    });
    expect(it_.seen[0]?.headers).toEqual({
      host: "localhost:5173",
      connection: expect.any(String) as string,
    });
  });

  it("nor does the app's answer set a cookie for another name, or AI Office's own", async () => {
    const it_ = await stage();
    const link = await it_.link(1);
    const cookie = await it_.open(link);
    it_.answering.headers = {
      "set-cookie": [
        "basket=7; Path=/; Domain=localhost; HttpOnly",
        "ai_office_session=stolen; Domain=localhost",
        "ai_office_preview=fixed",
      ],
      "strict-transport-security": "max-age=1; includeSubDomains",
      location: "http://localhost:5173/next?page=2",
    };
    const answer = await it_.ask(link.host, "/moved", { headers: { cookie } });
    expect(answer.status).toBe(302);
    expect(answer.headers["set-cookie"]).toEqual([
      "basket=7; Path=/; HttpOnly",
    ]);
    expect(answer.headers.location).toBe("/next?page=2");
    expect(answer.headers["strict-transport-security"]).toBeUndefined();
  });
});

describe("one Preview's pages, or another site's, use no other's session (#132 AC5)", () => {
  it("requests a browser marks as another site's are refused, WebSockets included", async () => {
    const it_ = await stage();
    const one = await it_.link(1);
    const two = await it_.link(2);
    const cookie = await it_.open(one);
    for (const headers of [
      { "sec-fetch-site": "same-site", "sec-fetch-mode": "cors" },
      { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" },
      {
        "sec-fetch-site": "same-site",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "iframe",
      },
      { origin: `http://${two.host}` },
      { origin: "null" },
    ]) {
      const sent: Record<string, string> = { ...headers, cookie };
      expect((await it_.ask(one.host, "/", { headers: sent })).status).toBe(
        403,
      );
      expect((await it_.upgrade(one.host, sent)).status).toBe(403);
    }
    // The Owner following a link to it, and its own pages, are not.
    expect(
      (
        await it_.ask(one.host, "/", {
          headers: {
            cookie,
            "sec-fetch-site": "cross-site",
            "sec-fetch-mode": "navigate",
            "sec-fetch-dest": "document",
          },
        })
      ).status,
    ).toBe(200);
    expect(
      await it_.upgrade(one.host, { cookie, origin: `http://${one.host}` }),
    ).toEqual({ status: 101, body: "hello" });
    expect(it_.seen.at(-1)?.headers.origin).toBe("http://localhost:5173");
  });
});

describe("AI Office's API takes nothing from a Preview's pages (#132 AC4)", () => {
  it.each([
    ["a local install", undefined, undefined, "localhost:3045"],
    [
      "one with a preview domain",
      "https://office.example.com",
      "previews.example.net",
      "office.example.com",
    ],
  ])("on %s", async (_what, officeUrl, domain, host) => {
    const it_ = await stage({
      ...(officeUrl === undefined ? {} : { officeUrl }),
      ...(domain === undefined ? {} : { domain }),
    });
    const link = await it_.link(1);
    // As the Owner's browser would send it at its most trusting: with the
    // session and the CSRF token.
    const asked = async (
      method: string,
      path: string,
      headers: Record<string, string>,
    ) =>
      (
        await it_.ask(host, path, {
          method,
          headers: { ...it_.owner.headers, ...headers },
        })
      ).status;
    const preview = link.origin;
    for (const from of [
      { origin: preview },
      { referer: `${preview}/` },
      { origin: preview, "sec-fetch-site": "cross-site" },
      // With no Origin (an image, a script) and its Referer held back.
      { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" },
      { "sec-fetch-site": "same-site", "sec-fetch-mode": "no-cors" },
    ]) {
      const sent: Record<string, string> = { ...from };
      for (const [method, path] of [
        ["GET", "/api/session"],
        ["GET", "/api/floors"],
        ["POST", "/api/floors/web-shop/pull-requests/1/preview/link"],
        ["POST", "/api/logout"],
        ["GET", "/api/no-such-path"],
      ] as const) {
        expect(
          await asked(method, path, sent),
          `${method} ${path} ${JSON.stringify(from)}`,
        ).toBe(403);
      }
    }
    // The Owner's own pages still may.
    expect(
      await asked("GET", "/api/floors", {
        origin: officeUrl ?? "http://localhost:3045",
        referer: `${officeUrl ?? "http://localhost:3045"}/`,
        "sec-fetch-site": "same-origin",
      }),
    ).toBe(200);
    // And AI Office's pages may be framed by none.
    expect(
      (await it_.ask(host, "/login")).headers["content-security-policy"],
    ).toContain("frame-ancestors 'none'");
  });
});
