import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import {
  connect,
  createServer as createTcpServer,
  type AddressInfo,
  type Server,
  type Socket,
} from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createRunnerMachine,
  createRunners,
  memoryRunnerStore,
  placedSandbox,
  requeueLeasedWork,
  sandboxImages,
  type Lease,
  type Runners,
  type StartSandbox,
} from "@ai-office/orchestrator";
import {
  copiedSandbox,
  scenario,
  type Scenario,
  type ScenarioOptions,
} from "@ai-office/orchestrator/testing/sandboxes";
import { enrol, startRunner, type RunningRunner } from "@ai-office/runner";
import { runnerCodeSchema, type NewRunner } from "@ai-office/shared";
import type { FastifyInstance } from "fastify";
import { pino } from "pino";

import { buildApp } from "../app.ts";
import {
  signIn,
  testAuth,
  testPassword,
  type SignedIn,
} from "../test-support.ts";
import { gatewayPipe } from "./gateway.ts";

// AI Office and its Runners for tests: the whole pipeline of a scenario,
// whose sandboxes are fakes, over a real server and real connections. Each
// Runner connects through a cable of its own, which a test can cut.

export const listening = async (server: Server): Promise<number> => {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  return (server.address() as AddressInfo).port;
};

/** A network between a Runner and AI Office, which can be cut. */
export interface Cable {
  readonly url: string;
  cut(): void;
  mend(): void;
  close(): void;
}

async function cable(port: number): Promise<Cable> {
  let whole = true;
  const open = new Set<Socket>();
  const server = createTcpServer((near) => {
    if (!whole) {
      near.destroy();
      return;
    }
    const far = connect(port, "127.0.0.1");
    for (const [one, other] of [
      [near, far],
      [far, near],
    ] as const) {
      open.add(one);
      one.on("error", () => undefined);
      one.on("close", () => {
        open.delete(one);
        other.destroy();
      });
      one.pipe(other);
    }
  });
  const url = `http://127.0.0.1:${String(await listening(server))}`;
  const cut = (): void => {
    whole = false;
    for (const socket of open) {
      socket.destroy();
    }
  };
  return {
    url,
    cut,
    mend() {
      whole = true;
    },
    close() {
      cut();
      server.close();
    },
  };
}

/** A Runner a test started. */
export interface TestRunner {
  readonly id: string;
  readonly key: string;
  readonly cable: Cable;
  readonly running: RunningRunner;
  /** Where it keeps its sandboxes' files. */
  readonly workDir: string;
  readonly said: string[];
  leases(): number[];
}

export interface TestOffice {
  readonly url: string;
  readonly app: FastifyInstance;
  readonly owner: SignedIn;
  readonly scenario: Scenario;
  readonly runners: Runners;
  /** The leases whose Agent's Gateway Key was replaced, in order. */
  readonly revoked: Lease[];
  /** What reached the AI Gateway. */
  readonly gatewayCalls: IncomingMessage[];
  /** Where a sandbox's shell can leave word for the test. */
  readonly notes: string;
  /** A code the Owner made, through the page's own route. */
  code(machine: NewRunner): Promise<string>;
  /** Enrols a machine with a code, and starts its Runner. */
  add(
    machine: NewRunner,
    options?: { readonly lostMs?: number },
  ): Promise<TestRunner>;
  close(): Promise<void>;
}

/** How long a Runner may be silent in these tests, not 2 minutes. */
export const lostMs = 3000;

export async function testOffice(
  options: {
    /** How many sandboxes AI Office's own machine runs at once. */
    readonly ownCapacity?: number;
    /** What a coder's sandbox runs before it writes; `notes` is there. */
    readonly shell?: (notes: string, runnersDir: string) => string;
    readonly scenario?: ScenarioOptions;
  } = {},
): Promise<TestOffice> {
  const root = await mkdtemp(join(tmpdir(), "ai-office-runners-"));
  const notes = join(root, "notes");
  const runnersDir = join(root, "runners");
  await mkdir(notes);
  await mkdir(runnersDir);
  const closers: (() => unknown)[] = [];

  const gatewayCalls: IncomingMessage[] = [];
  const gateway = createServer((request, response) => {
    gatewayCalls.push(request);
    response.end("from the Gateway");
  });
  const gatewayPort = await listening(gateway);
  closers.push(() => {
    gateway.closeAllConnections();
    gateway.close();
  });

  const ownCapacity = options.ownCapacity ?? 1;
  const revoked: Lease[] = [];
  const made: { runners?: Runners; own?: StartSandbox } = {};
  const shell = options.shell?.(notes, runnersDir);
  const current = await scenario({
    ...options.scenario,
    ...(shell === undefined ? {} : { shell: { coder: shell } }),
    limit: () =>
      Math.max(1, ownCapacity) + (made.runners?.extraCapacity() ?? 0),
    placed: (own, office) => {
      const runners = createRunners({
        store: memoryRunnerStore(),
        events: office.bus,
        notices: office.notices,
        ownCapacity: () => Promise.resolve(ownCapacity),
        revokeKey: (lease) => {
          revoked.push(lease);
          return Promise.resolve();
        },
        requeue: requeueLeasedWork({
          store: office.work,
          queue: office.queue,
          onError: () => undefined,
        }),
        gateway: gatewayPipe(`http://127.0.0.1:${String(gatewayPort)}`),
        lostMs,
        sweepMs: 50,
      });
      made.runners = runners;
      made.own = own;
      return placedSandbox({ own, runners });
    },
  });
  const { runners, own } = made;
  if (runners === undefined || own === undefined) {
    throw new Error("The scenario places its sandboxes.");
  }
  await runners.start();
  const app = await buildApp({
    logger: pino({ level: "silent" }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: join(root, "no-web"),
    auth: await testAuth(),
    runners,
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const { port } = app.server.address() as AddressInfo;
  const owner = await signIn(app);

  const code = async (machine: NewRunner): Promise<string> => {
    const response = await app.inject({
      method: "POST",
      url: "/api/runners/codes",
      headers: owner.headers,
      payload: { ...machine, currentPassword: testPassword },
    });
    if (response.statusCode !== 201) {
      throw new Error(response.body);
    }
    return runnerCodeSchema.parse(response.json()).code;
  };

  return {
    url: `http://127.0.0.1:${String(port)}`,
    app,
    owner,
    scenario: current,
    runners,
    revoked,
    gatewayCalls,
    notes,
    code,
    async add(machine, given = {}) {
      const wire = await cable(port);
      closers.unshift(() => {
        wire.close();
      });
      const { id, key } = await enrol({
        url: wire.url,
        code: await code(machine),
        platform: "linux",
      });
      const workDir = join(runnersDir, machine.name);
      const said: string[] = [];
      const held = createRunnerMachine({
        workDir,
        sandbox: (environment, tool, mounts) =>
          copiedSandbox(own(environment, tool, mounts)),
      });
      const running = await startRunner({
        url: wire.url,
        key,
        machine: held,
        readiness: () => ({
          problem: null,
          images: Object.values(sandboxImages),
        }),
        gateway: { host: "127.0.0.1", port: 0 },
        aliveMs: 100,
        lostMs: given.lostMs ?? lostMs,
        retryMs: 100,
        platform: "linux",
        log: (message) => said.push(message),
      });
      closers.unshift(() => running.stop());
      return {
        id,
        key,
        cable: wire,
        running,
        workDir,
        said,
        leases: () => held.leases(),
      };
    },
    async close() {
      // Whatever a sandbox still waits for has come.
      await writeFile(join(notes, "go"), "").catch(() => undefined);
      for (const close of closers) {
        await close();
      }
      await runners.stop();
      await current.close();
      await app.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
