import { afterEach, describe, expect, it } from "vitest";

import { sandboxImages } from "../packages/orchestrator/src/sandbox/images.ts";
import { examine, main } from "./main.ts";
import type { CheckResult } from "./results.ts";
import type { Mode } from "./settings.ts";
import {
  cloneWith,
  dockerStopped,
  goodSettings,
  machine,
  notInstalled,
  said,
} from "./testing.ts";
import type { World } from "./world.ts";

const clones: { remove(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(clones.splice(0).map((clone) => clone.remove()));
});

const clone = async (
  settings: Parameters<typeof cloneWith>[0] = goodSettings,
): Promise<string> => {
  const made = await cloneWith(settings);
  clones.push(made);
  return made.root;
};

const check = async (
  world: World,
  options: {
    settings?: Parameters<typeof cloneWith>[0];
    mode?: Mode;
  } = {},
): Promise<(id: string) => CheckResult> => {
  const results = await examine({
    root: await clone("settings" in options ? options.settings : goodSettings),
    env: {},
    world,
    mode: options.mode,
  });
  return (id) => {
    const found = results.find((result) => result.id === id);
    if (found === undefined) {
      throw new Error(`There is no check ${id}.`);
    }
    return found;
  };
};

/** A development database elsewhere, where nothing listens. */
const elsewhere = {
  ...goodSettings,
  DATABASE_URL: "postgres://ai_office:Zq8mWv3rT6yB1nKd@127.0.0.1:1/ai_office",
};

describe("the machine", () => {
  it("is OK when everything is there", async () => {
    const of = await check(machine());
    for (const id of [
      "node",
      "pnpm",
      "docker",
      "sandbox-images",
      "disk",
      "port",
    ]) {
      expect(of(id), id).toMatchObject({ status: "ok" });
    }
  });

  it.each([
    ["an old Node", { nodeVersion: "24.1.0" }, "node", "24.1.0"],
    [
      "an old pnpm",
      { commands: { "pnpm --version": said("10.2.0\n") } },
      "pnpm",
      "10.2.0",
    ],
    [
      "no pnpm",
      { commands: { "pnpm --version": notInstalled } },
      "pnpm",
      "not installed",
    ],
    [
      "no Docker",
      { commands: { "docker info": notInstalled } },
      "docker",
      "not installed",
    ],
    [
      "a Docker the user may not use",
      {
        commands: {
          "docker info": said("", 1, "permission denied while trying"),
        },
      },
      "docker",
      "may not use it",
    ],
    [
      "a full disk",
      { freeBytes: () => Promise.resolve(1024 ** 3) },
      "disk",
      "1.0 GB",
    ],
    [
      "a port something else has",
      {
        isListening: (_: string, port: number) =>
          Promise.resolve(port === 3045),
      },
      "port",
      "Port 3045 is in use",
    ],
  ] as const)("says what to do about %s", async (_, changes, id, message) => {
    const found = (await check(machine(changes)))(id);
    expect(found.status).toBe("problem");
    expect(found.message).toContain(message);
    expect(found.fix).toMatch(/\S/);
  });

  it("warns of a disk that is nearly full", async () => {
    const of = await check(
      machine({ freeBytes: () => Promise.resolve(5 * 1024 ** 3) }),
    );
    expect(of("disk").status).toBe("warning");
  });

  it("names Docker as what the checks that need it wait for, when it is stopped (scenario 1)", async () => {
    const of = await check(
      machine({ commands: { "docker info": dockerStopped } }),
    );
    expect(of("docker")).toMatchObject({
      status: "problem",
      message: "It is not running.",
      fix: expect.stringContaining("Docker Desktop") as string,
    });
    for (const id of ["sandbox-images", "database", "schema"]) {
      expect(of(id).status, id).toBe("skipped");
      expect(of(id).waitingFor, id).toContain("Docker");
    }
  });

  it("names each sandbox image that is not built, and the user each must be built for", async () => {
    const codex = `docker image inspect --format {{.Config.User}} ${sandboxImages.Codex}`;
    const missing = await check(
      machine({ commands: { [codex]: said("[]\n", 1) } }),
    );
    expect(missing("sandbox-images")).toMatchObject({
      status: "problem",
      fix: "Build them: pnpm sandbox:build",
    });
    expect(missing("sandbox-images").message).toContain(sandboxImages.Codex);
    expect(missing("sandbox-images").message).not.toContain(
      sandboxImages.opencode,
    );
    const others = await check(
      machine({ commands: { "docker image inspect": said("501:20\n") } }),
      { mode: "compose" },
    );
    expect(others("sandbox-images")).toMatchObject({
      status: "problem",
      fix: "Build them again: AGENT_UID=1000 AGENT_GID=1000 pnpm sandbox:build",
    });
  });

  it("knows AI Office's own port from another program's", async () => {
    const asked: string[] = [];
    const of = await check(
      machine({
        isListening: () => Promise.resolve(true),
        get: (url) => {
          asked.push(url);
          return Promise.resolve({
            status: 200,
            body: { status: "ok", database: "up" },
          });
        },
      }),
    );
    expect(asked).toContain("http://127.0.0.1:3046/health");
    expect(of("port")).toMatchObject({ status: "ok" });
    expect(of("server")).toMatchObject({ status: "ok" });
    const other = await check(
      machine({
        isListening: () => Promise.resolve(true),
        get: () => Promise.resolve({ status: 200, body: { status: "fine" } }),
      }),
    );
    expect(other("port").status).toBe("problem");
    expect(other("server")).toMatchObject({
      status: "skipped",
      waitingFor: "AI Office to be running",
    });
  });

  it("reports a server that has lost its database", async () => {
    const of = await check(
      machine({
        get: () =>
          Promise.resolve({
            status: 503,
            body: { status: "unavailable", database: "down" },
          }),
      }),
    );
    expect(of("server").status).toBe("problem");
  });
});

describe("how AI Office is run", () => {
  it("is compose when Docker has compose's app", async () => {
    const world = machine({
      commands: { "docker ps": said("abc123 exited\n") },
    });
    const of = await check(world);
    expect(of("setting-POSTGRES_PASSWORD").status).toBe("ok");
    expect(() => of("setting-DATABASE_URL")).toThrow();
    expect(of("database")).toMatchObject({
      status: "problem",
      fix: "Start it: docker compose up --detach --wait",
    });
  });
});

describe("the database", () => {
  it("cannot be reached: says so, and what waits for it", async () => {
    const of = await check(machine(), { settings: elsewhere });
    expect(of("database")).toMatchObject({
      status: "problem",
      message: "It cannot be reached: nothing accepts connections there.",
    });
    expect(of("schema").waitingFor).toBe("the database");
    for (const id of ["github", "ai-account", "connection", "backup"]) {
      expect(of(id).status, id).toBe("skipped");
    }
  });
});

describe("its answer", () => {
  const run = async (world: World, args: string[], settings = elsewhere) => {
    const printed: string[] = [];
    const code = await main(
      args,
      { root: await clone(settings), env: {}, world },
      (text) => printed.push(text),
    );
    return { code, text: printed.join("\n") };
  };

  it("is 1 with a Problem, and --json gives the same results", async () => {
    const world = machine({ commands: { "docker info": dockerStopped } });
    const text = await run(world, []);
    const json = await run(world, ["--json"]);
    expect([text.code, json.code]).toEqual([1, 1]);
    const { ok, checks } = JSON.parse(json.text) as {
      ok: boolean;
      checks: CheckResult[];
    };
    expect(ok).toBe(false);
    for (const { name, message, fix, status, waitingFor } of checks) {
      expect(text.text).toContain(`${name}: ${message}`);
      expect(text.text).toContain(fix ?? "");
      // Every one says what to do, or what it waits for.
      expect(fix !== undefined).toBe(
        status === "warning" || status === "problem",
      );
      expect(waitingFor !== undefined).toBe(status === "skipped");
    }
  });

  it("says how to use it when asked, or asked wrongly", async () => {
    expect(await run(machine(), ["--help"])).toMatchObject({
      code: 0,
      text: expect.stringContaining("--json") as string,
    });
    expect((await run(machine(), ["--nonsense"])).code).toBe(1);
  });

  it("only ever asks Docker, never changes it", async () => {
    const world = machine({
      commands: { "docker ps": said("abc123 running\n") },
    });
    await run(world, []);
    expect(world.ran.length).toBeGreaterThan(5);
    for (const line of world.ran) {
      expect(line).toMatch(
        /^(pnpm --version$|docker (info|ps|image inspect) |docker exec --env PGOPTIONS=-c default_transaction_read_only=on abc123 psql )/,
      );
    }
  });
});
