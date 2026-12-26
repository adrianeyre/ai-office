import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { request, type IncomingMessage } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

import { buildApp } from "../../apps/server/src/app.ts";
import { createLogger } from "../../apps/server/src/logger.ts";
import { signIn, testAuth } from "../../apps/server/src/test-support.ts";
import { createFakeGitHub } from "../../packages/github/src/testing.ts";
import {
  createEventBus,
  memoryEventStore,
} from "../../packages/events/src/index.ts";
import {
  createPreviews,
  dockerPreviews,
  memoryStores,
  type Previews,
} from "../../packages/orchestrator/src/index.ts";
import {
  gitBackedGitHub,
  gitIn,
} from "../../packages/orchestrator/src/sandbox/git-backed-github.ts";
import type { PreviewStatus } from "../../packages/shared/src/index.ts";

// Previews, for real (Seeing the change PRD §7; ADR 0025; #132's AC5 and
// AC6): two pull requests' branches run in two containers, reached through a
// real preview relay and AI Office's own server. What the Owner sees works,
// WebSockets included; and what a Preview's code can reach from inside is
// neither the other Preview, the AI Gateway, Postgres nor the instance
// metadata service. Everything here has names of its own, so an AI Office
// running on this machine is not touched.

const docker = async (...args: string[]) =>
  (await promisify(execFile)("docker", args)).stdout.trim();

const root = join(import.meta.dirname, "../..");
const run = randomUUID().slice(0, 8);
const network = `ai-office-previews-test-${run}`;
const relay = `ai-office-preview-relay-test-${run}`;
/** Stand-ins for the rest of the stack, on the relay's outer network. */
const outer = `ai-office-previews-test-outer-${run}`;
const stack = `ai-office-previews-test-stack-${run}`;
const repository = "adrianeyre/web-shop";

/**
 * The app the branches hold. `/` is its page, `/seen` what it was sent,
 * `/env` its environment, `/reach` tries a TCP connection from inside, and
 * an upgrade is a WebSocket that echoes one text frame.
 */
const app = `
import { createServer } from "node:http";
import { connect } from "node:net";
import { createHash } from "node:crypto";
const server = createServer((request, response) => {
  const url = new URL(request.url, "http://app");
  if (url.pathname === "/seen") {
    response.end(JSON.stringify(request.headers));
  } else if (url.pathname === "/env") {
    response.end(JSON.stringify(process.env));
  } else if (url.pathname === "/reach") {
    const socket = connect(Number(url.searchParams.get("port")), url.searchParams.get("host"));
    const say = (text) => { socket.destroy(); if (!response.writableEnded) response.end(text); };
    const send = url.searchParams.get("send");
    socket.setTimeout(3000, () => say("timed out"));
    socket.on("error", (error) => say(error.code));
    socket.on("connect", () => send === null ? say("reached") : socket.write(send));
    socket.on("data", (data) => say("answered: " + data.toString().split("\\r\\n")[0]));
    socket.on("close", () => say("hung up"));
  } else {
    response.setHeader("content-type", "text/html");
    response.end("<title>NAME</title>");
  }
});
server.on("upgrade", (request, socket) => {
  const accept = createHash("sha1").update(request.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " + accept + "\\r\\n\\r\\n");
  socket.on("data", (frame) => {
    const mask = frame.subarray(2, 6);
    const text = Buffer.from(frame.subarray(6).map((byte, at) => byte ^ mask[at % 4]));
    const answer = Buffer.concat([Buffer.from("echo "), text]);
    socket.write(Buffer.concat([Buffer.from([0x81, answer.length]), answer]));
  });
  socket.on("error", () => socket.destroy());
});
console.log("Listening on " + process.env.PORT);
server.listen(Number(process.env.PORT), process.env.HOST);
`;

interface Answer {
  readonly status: number;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

let directory = "";
let server: Awaited<ReturnType<typeof buildApp>>;
let previews: Previews;
let port = 0;
let nodeImage = "";
let owner: Awaited<ReturnType<typeof signIn>>;

/** A request to AI Office's port, with a Preview's `host`. */
const ask = (
  host: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const asked = request(
      { host: "127.0.0.1", port, path, headers: { host, ...headers } },
      (answer) => {
        let body = "";
        answer.on("data", (chunk: Buffer) => (body += chunk.toString()));
        answer.on("end", () => {
          resolve({
            status: answer.statusCode ?? 0,
            headers: answer.headers,
            body,
          });
        });
      },
    );
    asked.on("error", reject);
    asked.end();
  });

const api = async (method: "GET" | "POST", number: number, action = "") => {
  const response = await server.inject({
    method,
    url: `/api/floors/web-shop/pull-requests/${String(number)}/preview${action}`,
    headers: owner.headers,
  });
  return { status: response.statusCode, body: response.json<unknown>() };
};

/** Starts a pull request's Preview and opens it, as the Owner would. */
async function open(
  number: number,
): Promise<{ host: string; cookie: string; id: string }> {
  expect(await api("POST", number, "/start")).toMatchObject({ status: 200 });
  await expect
    .poll(
      async () => {
        const { preview } = (await api("GET", number)).body as PreviewStatus;
        return preview?.state === "running"
          ? "running"
          : `${String(preview?.state)} ${String(preview?.reason)}`;
      },
      { timeout: 120_000, interval: 500 },
    )
    .toBe("running");
  const { url } = (await api("POST", number, "/link")).body as { url: string };
  const link = new URL(url);
  const entered = await ask(link.host, `${link.pathname}${link.search}`);
  expect(entered.status).toBe(303);
  const cookie = String(entered.headers["set-cookie"]).split(";", 1)[0] ?? "";
  return { host: link.host, cookie, id: link.host.split(".")[0] ?? "" };
}

/** What code in a Preview gets from a TCP connection to `host`. */
const reach = async (
  from: { host: string; cookie: string },
  host: string,
  to: number,
  send?: string,
): Promise<string> =>
  (
    await ask(
      from.host,
      `/reach?host=${encodeURIComponent(host)}&port=${String(to)}${send === undefined ? "" : `&send=${encodeURIComponent(send)}`}`,
      { cookie: from.cookie },
    )
  ).body;

beforeAll(async () => {
  const compose = parse(
    await (
      await import("node:fs/promises")
    ).readFile(join(root, "docker-compose.dev.yml"), "utf8"),
  ) as {
    services: Record<string, { image: string; command: string[] }>;
  };
  const service = compose.services["preview-relay"];
  nodeImage = service?.image ?? "";
  await docker("network", "create", outer);
  // The Gateway, Postgres and the app, as the relay's neighbours are.
  await docker(
    ...["run", "--detach", "--name", stack, "--network", outer],
    ...["--network-alias", "app", "--network-alias", "postgres"],
    nodeImage,
    "node",
    "--eval",
    'for (const port of [3045, 3047, 3048]) require("node:http").createServer((q, r) => r.end("stack")).listen(port, "0.0.0.0")',
  );
  // The relay as docker-compose.dev.yml runs it, on networks of its own.
  await docker(
    ...["network", "create", "--internal"],
    ...["--opt", "com.docker.network.bridge.enable_icc=false", network],
  );
  await docker(
    ...["run", "--detach", "--name", relay, "--network", outer],
    ...["--label", "com.docker.compose.service=preview-relay"],
    ...["--publish", "127.0.0.1:0:3050", "--user", "node", "--read-only"],
    ...["--cap-drop", "ALL", "--security-opt", "no-new-privileges:true"],
    ...[
      "--volume",
      `${root}/docker/preview-relay/relay.ts:/relay/preview-relay/relay.ts:ro`,
    ],
    ...[
      "--volume",
      `${root}/docker/sandbox-relay/relay.ts:/relay/sandbox-relay/relay.ts:ro`,
    ],
    nodeImage,
    ...(service?.command ?? []),
  );
  await docker("network", "connect", network, relay);
  const published = await docker("port", relay, "3050/tcp");

  directory = await mkdtemp(join(tmpdir(), "ai-office-previews-test-"));
  const remote = join(directory, "remote.git");
  const seed = join(directory, "seed");
  await gitIn(directory, "init", "--quiet", "--bare", "-b", "main", remote);
  await gitIn(directory, "clone", "--quiet", remote, seed);
  await gitIn(seed, "checkout", "--quiet", "-b", "main");
  await writeFile(join(seed, "README.md"), "A shop.\n");
  await gitIn(seed, "add", ".");
  await gitIn(seed, "commit", "--quiet", "-m", "Start");
  await gitIn(seed, "push", "--quiet", "origin", "main");
  for (const name of ["one", "two"]) {
    await gitIn(seed, "checkout", "--quiet", "-B", name, "main");
    await writeFile(join(seed, "server.mjs"), app.replace("NAME", name));
    await gitIn(seed, "add", ".");
    await gitIn(seed, "commit", "--quiet", "-m", name);
    await gitIn(seed, "push", "--quiet", "origin", name);
  }
  const fake = createFakeGitHub();
  fake.installRepository(repository);
  const github = gitBackedGitHub(fake, remote);
  const stores = memoryStores();
  const events = createEventBus({ store: memoryEventStore() });
  previews = createPreviews({
    store: stores.previews,
    floors: stores.floors,
    github,
    events,
    settings: () => Promise.resolve({ domain: null, limit: 2 }),
    officeUrl: "http://localhost:3045",
    host: dockerPreviews({
      network,
      relay: { host: "127.0.0.1", port: Number(published.split(":").at(-1)) },
      images: [nodeImage],
    }),
    floorSecrets: () =>
      Promise.resolve([
        { name: "SHOP_KEY", value: "ticked-for-preview", stages: ["preview"] },
        { name: "WORK_KEY", value: "only-for-work", stages: ["work", "qa"] },
      ]),
    workDir: join(directory, "previews"),
    cloneUrl: () => remote,
  });
  await previews.begin();
  server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    stores,
    events,
    github,
    previews,
  });
  await server.listen({ port: 0, host: "127.0.0.1" });
  port = (server.server.address() as AddressInfo).port;
  owner = await signIn(server);
  const added = await server.inject({
    method: "POST",
    url: "/api/floors",
    headers: owner.headers,
    payload: { repository },
  });
  expect(added.statusCode).toBe(201);
  await stores.floors.update("web-shop", {
    setupCommand: "echo set up > /tmp/set-up",
    previewCommand: "cat /tmp/set-up && node server.mjs",
    previewPort: 4173,
  });
  for (const name of ["one", "two"]) {
    await github.repository(repository).createPullRequest({
      title: name,
      body: "",
      head: name,
      base: "main",
    });
  }
}, 300_000);

afterAll(async () => {
  await previews.end();
  await server.close();
  await docker("rm", "--force", "--volumes", relay, stack);
  await docker("network", "rm", network, outer);
  await rm(directory, { recursive: true, force: true });
}, 120_000);

describe("a real Preview, through the real preview relay", () => {
  it("serves the branch, WebSockets included, reaches nothing else, and leaves nothing behind", async () => {
    const one = await open(1);
    const two = await open(2);

    // Each serves its own branch, set up first (#132 AC6).
    const page = await ask(one.host, "/", { cookie: one.cookie });
    expect(page).toMatchObject({ status: 200, body: "<title>one</title>" });
    expect((await ask(two.host, "/", { cookie: two.cookie })).body).toBe(
      "<title>two</title>",
    );
    const status = (await api("GET", 1)).body as PreviewStatus;
    expect(status.preview?.output).toContain("Listening on 4173");

    // One Preview's session opens no other.
    expect((await ask(two.host, "/", { cookie: one.cookie })).status).toBe(403);

    // A WebSocket, both ways.
    const key = randomBytes(16).toString("base64");
    const echoed = await new Promise<string>((resolve, reject) => {
      const upgrade = request({
        host: "127.0.0.1",
        port,
        path: "/socket",
        headers: {
          host: one.host,
          cookie: one.cookie,
          origin: `http://${one.host}`,
          connection: "Upgrade",
          upgrade: "websocket",
          "sec-websocket-version": "13",
          "sec-websocket-key": key,
        },
      });
      upgrade.on("error", reject);
      upgrade.on("response", (answer) => {
        reject(new Error(`Not upgraded: ${String(answer.statusCode)}`));
      });
      upgrade.on("upgrade", (answer, socket: Socket) => {
        expect(answer.headers["sec-websocket-accept"]).toBe(
          createHash("sha1")
            .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
            .digest("base64"),
        );
        socket.on("data", (frame: Buffer) => {
          socket.destroy();
          resolve(frame.subarray(2).toString());
        });
        // "hello", masked as a browser must.
        const mask = Buffer.from([1, 2, 3, 4]);
        const text = Buffer.from("hello").map(
          (byte, at) => byte ^ (mask[at % 4] ?? 0),
        );
        socket.write(
          Buffer.concat([Buffer.from([0x81, 0x80 | text.length]), mask, text]),
        );
      });
      upgrade.end();
    });
    expect(echoed).toBe("echo hello");

    // What it holds (#131 AC3): the secret ticked for it, and no way to
    // models or GitHub.
    const environment = JSON.parse(
      (await ask(one.host, "/env", { cookie: one.cookie })).body,
    ) as Record<string, string>;
    expect(environment["SHOP_KEY"]).toBe("ticked-for-preview");
    for (const name of [
      "WORK_KEY",
      "GH_TOKEN",
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_BASE_URL",
      "OPENAI_BASE_URL",
      "AI_OFFICE_GATEWAY_KEY",
    ]) {
      expect(environment[name], name).toBeUndefined();
    }

    // Its flags are a sandbox's.
    const inspected = JSON.parse(
      await docker("inspect", `ai-office-preview-${one.id}`),
    ) as {
      HostConfig: Record<string, unknown>;
      NetworkSettings: {
        Networks: Record<string, { IPAddress: string; Gateway: string }>;
      };
    }[];
    expect(inspected[0]?.HostConfig).toMatchObject({
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges"],
      ReadonlyRootfs: true,
      PidsLimit: 4096,
    });
    const networks = Object.values(
      inspected[0]?.NetworkSettings.Networks ?? {},
    );
    expect(networks).toHaveLength(1);

    // Another Preview, by its address, its name or its container's
    // (#132 AC5).
    const other = JSON.parse(
      await docker("inspect", `ai-office-preview-${two.id}`),
    ) as typeof inspected;
    const [otherNetwork] = Object.values(
      other[0]?.NetworkSettings.Networks ?? {},
    );
    const reachable = /^(reached|answered)/;
    for (const host of [
      otherNetwork?.IPAddress ?? "",
      `ai-office-preview-${two.id}`,
    ]) {
      expect(await reach(one, host, 4173), host).not.toMatch(reachable);
    }
    // Nor through the relay's own tunnel, which it can connect to but not
    // name another through.
    for (const line of [
      `ai-office-preview-${two.id} 4173\n`,
      `${"A".repeat(43)} 4173\n`,
      `GET / HTTP/1.1\r\n\r\n`,
    ]) {
      expect(await reach(one, "sandbox-relay", 3050, line)).toBe("hung up");
    }
    // The Gateway, the app and Postgres, by the names the stack has, by
    // address, and at the port the sandbox relay forwards.
    const [address] = (
      await docker(
        "inspect",
        "--format",
        "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}",
        stack,
      )
    ).split(" ");
    for (const host of ["app", "postgres", address ?? ""]) {
      for (const to of [3045, 3047, 3048]) {
        expect(await reach(one, host, to), `${host}:${String(to)}`).not.toMatch(
          reachable,
        );
      }
    }
    expect(await reach(one, "sandbox-relay", 3047)).not.toMatch(reachable);
    // The host itself, where a development Gateway or Postgres may listen.
    expect(networks[0]?.Gateway).toBe("");
    // The instance metadata service, directly and through the relay.
    expect(await reach(one, "169.254.169.254", 80)).not.toMatch(reachable);
    for (const target of [
      "169.254.169.254:443",
      "app:3047",
      "example.com:443",
    ]) {
      expect(
        await reach(
          one,
          "sandbox-relay",
          3128,
          `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`,
        ),
        target,
      ).toBe("answered: HTTP/1.1 403 Forbidden");
    }

    // Stop leaves no container, network or clone (#131 AC2).
    expect((await api("POST", 1, "/stop")).status).toBe(200);
    const left = async () => [
      await docker(
        "ps",
        "--all",
        "--quiet",
        "--filter",
        `label=ai-office.preview=${network}`,
      ),
      await docker(
        "network",
        "ls",
        "--quiet",
        "--filter",
        `label=ai-office.preview=${network}`,
      ),
    ];
    expect((await left()).map((ids) => ids.split("\n").length)).toEqual([1, 1]);
    expect(await readdir(join(directory, "previews"))).toEqual([two.id]);
    expect((await ask(one.host, "/", { cookie: one.cookie })).status).toBe(403);
    // And so does AI Office stopping.
    await previews.end();
    expect(await left()).toEqual(["", ""]);
    expect(await readdir(join(directory, "previews"))).toEqual([]);
  }, 300_000);
});
