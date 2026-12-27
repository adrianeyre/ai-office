import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

import {
  checkMachine,
  enrol,
  startRunner,
  type RunningRunner,
} from "../../apps/runner/src/index.ts";
import { buildApp } from "../../apps/server/src/app.ts";
import { createLogger } from "../../apps/server/src/logger.ts";
import { gatewayPipe } from "../../apps/server/src/runners/gateway.ts";
import { testAuth } from "../../apps/server/src/test-support.ts";
import {
  createEventBus,
  memoryEventStore,
} from "../../packages/events/src/index.ts";
import {
  createRunnerMachine,
  createRunners,
  dockerOutput,
  memoryRunnerStore,
  placedSandbox,
  sandboxImages,
  type Runners,
} from "../../packages/orchestrator/src/index.ts";
import {
  bindMountParts,
  type SandboxHandle,
} from "../../packages/orchestrator/src/runners/bind-mount.ts";
import {
  dockerProvider,
  sandboxMemory,
  sandboxPidsLimit,
} from "../../packages/orchestrator/src/sandbox/docker.ts";
import type { SandboxTask } from "../../packages/orchestrator/src/sandbox/runner.ts";

// A Runner's sandboxes, for real (Remote sandbox runners PRD §7, FR-678,
// FR-679; ADR 0006, ADR 0008, ADR 0038): AI Office's server, a Runner joined
// to it over a real connection, a real sandbox relay as
// docker/runner/compose.yml runs it, and two sandboxes in real containers,
// started by the code that starts AI Office's own. What code in one can
// reach is the AI Gateway, over the Runner's connection, and nothing else.
// Everything here has names of its own, so an AI Office or a Runner running
// on this machine is not touched.

const docker = async (...args: string[]) =>
  (await promisify(execFile)("docker", args)).stdout.trim();

const root = join(import.meta.dirname, "../..");
const run = randomUUID().slice(0, 8);
const network = `ai-office-runner-sandboxes-test-${run}`;
const outer = `ai-office-runner-test-outer-${run}`;
const relay = `ai-office-runner-relay-test-${run}`;
/** A neighbour on the relay's outer network, as the Runner itself is. */
const stack = `ai-office-runner-test-stack-${run}`;
const image = `ai-office-runner-sandbox-test:${run}`;
const label = `ai-office.runner=test-${run}`;

let directory = "";
let nodeImage = "";
let gateway: Server;
const gatewayKeys: (string | undefined)[] = [];
let runners: Runners;
let server: Awaited<ReturnType<typeof buildApp>>;
let running: RunningRunner;
let runnerId = "";
const errors: unknown[] = [];

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "ai-office-runner-test-"));
  const compose = parse(
    await readFile(join(root, "docker/runner/compose.yml"), "utf8"),
  ) as { services: Record<string, { image: string; command: string[] }> };
  const service = compose.services["sandbox-relay"];
  nodeImage = service?.image ?? "";
  // A small sandbox image: what the real ones have that a sandbox needs.
  await mkdir(join(directory, "image"));
  await writeFile(
    join(directory, "image/Dockerfile"),
    [
      `FROM ${nodeImage}`,
      `RUN mkdir -p /home/agent && chown ${String(process.getuid?.())}:${String(process.getgid?.())} /home/agent`,
      `USER ${String(process.getuid?.())}:${String(process.getgid?.())}`,
      'CMD ["sleep", "infinity"]',
      "",
    ].join("\n"),
  );
  await docker("build", "--tag", image, join(directory, "image"));

  gateway = createServer((request, response) => {
    gatewayKeys.push(request.headers.authorization);
    response.end("the AI Gateway");
  });
  await new Promise<void>((resolve) => {
    gateway.listen(0, "127.0.0.1", resolve);
  });
  const events = createEventBus({ store: memoryEventStore() });
  runners = createRunners({
    store: memoryRunnerStore(),
    events,
    notices: { raise: () => Promise.resolve(undefined as never) },
    ownCapacity: () => Promise.resolve(0),
    revokeKey: () => Promise.resolve(),
    requeue: () => Promise.resolve(),
    gateway: gatewayPipe(
      `http://127.0.0.1:${String((gateway.address() as AddressInfo).port)}`,
    ),
  });
  server = await buildApp({
    logger: createLogger({ level: "silent", secrets: [] }),
    checkDatabase: () => Promise.resolve(true),
    webDistDir: "/nonexistent",
    auth: await testAuth(),
    events,
    runners,
  });
  await server.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${String((server.server.address() as AddressInfo).port)}`;

  const { code } = await runners.invite({ name: "loft", capacity: 2 });
  const { id, key } = await enrol({ url, code });
  runnerId = id;
  running = await startRunner({
    url,
    key,
    machine: createRunnerMachine({
      workDir: join(directory, "runner"),
      onError: (error) => errors.push(error),
      sandbox: (env, _tool, mounts) =>
        dockerProvider({ imageName: image, env, mounts, network, label }),
    }),
    readiness: () => ({ problem: null, images: Object.values(sandboxImages) }),
    // Reached by the relay from its container; under compose, only on the
    // stack's own network.
    gateway: { host: "0.0.0.0", port: 0 },
  });

  await docker("network", "create", outer);
  await docker(
    ...["run", "--detach", "--name", stack, "--network", outer],
    nodeImage,
    "node",
    "--eval",
    'for (const port of [3045, 3047, 3048]) require("node:http").createServer((q, r) => r.end("stack")).listen(port, "0.0.0.0")',
  );
  // The relay as the compose file runs it, on networks of its own.
  await docker(
    ...["network", "create", "--internal"],
    ...["--opt", "com.docker.network.bridge.enable_icc=false", network],
  );
  await docker(
    ...["run", "--detach", "--name", relay, "--network", outer],
    ...["--label", "com.docker.compose.service=sandbox-relay"],
    ...["--add-host", "host.docker.internal:host-gateway"],
    ...["--env"],
    `RELAY_GATEWAY=host.docker.internal:${String(running.gatewayPort)}`,
    ...["--env", "SANDBOX_EGRESS_HOSTS=registry.npmjs.org"],
    ...["--user", "node", "--read-only"],
    ...["--cap-drop", "ALL", "--security-opt", "no-new-privileges:true"],
    ...["--volume", `${root}/docker/sandbox-relay/relay.ts:/relay/relay.ts:ro`],
    nodeImage,
    ...(service?.command ?? []),
  );
  await docker("network", "connect", network, relay);
}, 300_000);

afterAll(async () => {
  await running.stop();
  await server.close();
  gateway.closeAllConnections();
  gateway.close();
  await docker("rm", "--force", "--volumes", relay, stack);
  await docker("network", "rm", network, outer);
  await docker("image", "rm", "--force", image);
  await rm(directory, { recursive: true, force: true });
}, 120_000);

/** A sandbox on the Runner, as Sandcastle asks AI Office for one. */
async function sandboxOf(issue: number) {
  const worktreePath = join(directory, `clone-${String(issue)}`);
  await mkdir(worktreePath);
  await writeFile(join(worktreePath, "README.md"), "A shop.\n");
  const provider = placedSandbox({
    own: (env, _tool, mounts) =>
      dockerProvider({ imageName: image, env, mounts, network }),
    runners,
  })({ GH_TOKEN: "ghs_fake_read_only_token_for_probe" }, "Claude Code", [], {
    floor: { id: "web-shop" },
    agent: { id: `agent-${String(issue)}` },
    issue: { number: issue },
    stage: "work",
  } as unknown as SandboxTask);
  const parts = bindMountParts(provider);
  const handle = await parts.create({
    worktreePath,
    hostRepoPath: worktreePath,
    mounts: [
      {
        hostPath: worktreePath,
        sandboxPath: "/home/agent/workspace",
        readonly: false,
      },
    ],
    env: parts.env,
  });
  return { worktreePath, handle };
}

const node = async (handle: SandboxHandle, script: string): Promise<string> => {
  const { stdout, stderr } = await handle.exec("node -", { stdin: script });
  return `${stdout}${stderr}`.trim();
};

/** What code in a sandbox gets from a TCP connection to `host`. */
const reach = (handle: SandboxHandle, host: string, port: number, send = "") =>
  node(
    handle,
    `const socket = require("node:net").connect(${String(port)}, ${JSON.stringify(host)});
     const say = (text) => { console.log(text); process.exit(0); };
     socket.setTimeout(3000, () => say("timed out"));
     socket.on("error", (error) => say(error.code));
     socket.on("connect", () => ${send === "" ? 'say("reached")' : `socket.write(${JSON.stringify(send)})`});
     socket.on("data", (data) => say("answered: " + data.toString().split("\\r\\n")[0]));
     socket.on("close", () => say("hung up"));`,
  );

const containers = async (): Promise<string[]> =>
  (await docker("ps", "--quiet", "--filter", `label=${label}`))
    .split("\n")
    .filter((line) => line !== "");

interface Inspected {
  readonly Config: { readonly User: string; readonly Env: string[] };
  readonly HostConfig: {
    readonly CapDrop: string[];
    readonly SecurityOpt: string[];
    readonly ReadonlyRootfs: boolean;
    readonly Memory: number;
    readonly PidsLimit: number;
    readonly Privileged: boolean;
    readonly PortBindings: object;
  };
  readonly Mounts: { readonly Type: string; readonly Source: string }[];
  readonly NetworkSettings: {
    readonly Networks: Record<
      string,
      { readonly IPAddress: string; readonly Gateway: string }
    >;
  };
}

const notReached = /^(E[A-Z_]+|timed out|hung up)$/;

describe("a real sandbox on a Runner", () => {
  it("has its Runner connected", async () => {
    await expect.poll(() => runners.extraCapacity()).toBe(2);
  });

  it("is found able to hold one, with the relay running", async () => {
    const found = await checkMachine({
      network,
      docker: (args) =>
        dockerOutput(args[0] === "image" ? ["image", "inspect", image] : args),
    });
    expect(found.problem).toBeNull();
    // It left no network behind.
    const left = await docker(
      ...["network", "ls", "--quiet", "--filter"],
      `label=ai-office.sandbox-network=${network}`,
    );
    expect(left).toBe("");
  });

  it("reaches the AI Gateway over the Runner's connection and nothing else, is hardened as AI Office's own, and leaves nothing behind", async () => {
    const one = await sandboxOf(1);
    const two = await sandboxOf(2);
    expect(one.handle.worktreePath).toBe("/home/agent/workspace");
    const ids = await containers();
    expect(ids).toHaveLength(2);

    // It works on its own copy, and what it changes comes back.
    const ran = await one.handle.exec(
      "cat README.md && echo more >> README.md && mkdir src && echo new > src/new.ts",
    );
    expect(ran).toMatchObject({ exitCode: 0, stdout: "A shop.\n" });
    expect(await readFile(join(one.worktreePath, "README.md"), "utf8")).toBe(
      "A shop.\nmore\n",
    );
    expect(await readFile(join(one.worktreePath, "src/new.ts"), "utf8")).toBe(
      "new\n",
    );
    const lines: string[] = [];
    await one.handle.exec("echo a; echo b", {
      onLine: (line) => lines.push(line),
    });
    expect(lines).toEqual(["a", "b"]);
    await one.handle.copyFileIn(join(root, "package.json"), "/tmp/in.json");
    const out = join(directory, "out.json");
    await one.handle.copyFileOut("/tmp/in.json", out);
    expect(await readFile(out, "utf8")).toBe(
      await readFile(join(root, "package.json"), "utf8"),
    );

    // The one way out: the AI Gateway, with the sandbox's own key (ADR 0008).
    expect(
      await node(
        one.handle,
        'fetch("http://sandbox-relay:3047/v1/models", { headers: { authorization: "Bearer aio_gk_probe" } }).then((r) => r.text()).then(console.log, (error) => console.log(String(error.cause)))',
      ),
    ).toBe("the AI Gateway");
    expect(gatewayKeys).toEqual(["Bearer aio_gk_probe"]);
    // And the relay's proxy, to the hosts the machine's owner named.
    expect(
      await reach(
        one.handle,
        "sandbox-relay",
        3128,
        "CONNECT example.com:443 HTTP/1.1\r\nhost: example.com\r\n\r\n",
      ),
    ).toMatch(/^answered: HTTP\/1\.1 403/);
    expect(
      await reach(
        one.handle,
        "sandbox-relay",
        3128,
        "CONNECT 169.254.169.254:443 HTTP/1.1\r\nhost: x\r\n\r\n",
      ),
    ).toMatch(/^answered: HTTP\/1\.1 403/);

    // Nothing else: the internet, the metadata service, the relay's other
    // neighbours, or the other sandbox (ADR 0006).
    const inspected = JSON.parse(
      await docker("inspect", ...ids),
    ) as Inspected[];
    const addresses = inspected.map(({ NetworkSettings }) => {
      const networks = Object.entries(NetworkSettings.Networks);
      expect(networks).toHaveLength(1);
      return { name: networks[0]?.[0] ?? "", ...networks[0]?.[1] };
    });
    expect(new Set(addresses.map(({ name }) => name)).size).toBe(2);
    const neighbour = await docker(
      "inspect",
      "--format",
      "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
      stack,
    );
    for (const [host, port] of [
      ["1.1.1.1", 443],
      ["example.com", 443],
      ["169.254.169.254", 80],
      [neighbour, 3045],
      [neighbour, 3047],
      ["host.docker.internal", running.gatewayPort],
      ["172.17.0.1", running.gatewayPort],
    ] as const) {
      expect(await reach(one.handle, host, port), host).toMatch(notReached);
    }
    // Something listens in each, so only the network keeps them apart.
    for (const { handle } of [one, two]) {
      await handle.exec(
        `node -e 'require("node:net").createServer().listen(4000, "0.0.0.0")' > /dev/null 2>&1 &`,
      );
      await expect.poll(() => reach(handle, "127.0.0.1", 4000)).toBe("reached");
    }
    const tried = await Promise.all(
      addresses.map(({ IPAddress }) =>
        Promise.all(
          [one, two].map(({ handle }) => reach(handle, IPAddress ?? "", 4000)),
        ),
      ),
    );
    for (const answers of tried) {
      // Each address is one sandbox's own, and no other's to reach.
      expect(answers.filter((answer) => answer === "reached")).toHaveLength(1);
    }

    // Hardened by the same flags (ADR 0008; pen-testing S2-4).
    for (const container of inspected) {
      expect(container.HostConfig).toMatchObject({
        CapDrop: ["ALL"],
        SecurityOpt: ["no-new-privileges"],
        ReadonlyRootfs: true,
        Memory: Number.parseInt(sandboxMemory, 10) * 1024 ** 3,
        PidsLimit: sandboxPidsLimit,
        Privileged: false,
        PortBindings: {},
      });
      for (const mount of container.Mounts) {
        if (mount.Type === "bind") {
          expect(mount.Source).toContain(join(directory, "runner/lease-"));
        }
      }
      expect(container.Config.User).toBe(
        `${String(process.getuid?.())}:${String(process.getgid?.())}`,
      );
    }
    for (const { name } of addresses) {
      expect(
        await docker("network", "inspect", "--format", "{{.Internal}}", name),
      ).toBe("true");
    }

    // One ends as its work does; the other as its Runner is removed.
    await one.handle.close();
    expect(await containers()).toHaveLength(1);
    await runners.remove(runnerId);
    await expect(two.handle.exec("true")).rejects.toThrow();
    await expect.poll(containers, { timeout: 60_000 }).toEqual([]);
    for (const { name } of addresses) {
      await expect
        .poll(
          () =>
            docker("network", "inspect", name).then(
              () => "there",
              () => "gone",
            ),
          { timeout: 30_000 },
        )
        .toBe("gone");
    }
    await expect
      .poll(() => readdir(join(directory, "runner")), { timeout: 30_000 })
      .toEqual([]);
    expect(errors).toEqual([]);
  }, 180_000);
});
