// The checks of the machine (Doctor PRD, FR-690): Node, pnpm, Docker, the
// sandbox images, free disk space, and AI Office's port.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { meetsMinimum } from "../docker/minimum-version.ts";
import { sandboxImages } from "../packages/orchestrator/src/sandbox/images.ts";
import { checkOf, type CheckResult } from "./results.ts";
import { portOf, type Mode, type Settings } from "./settings.ts";
import type { World } from "./world.ts";

const group = "This machine";
const guide = "docs/guide/running.md";
const gigabyte = 1024 ** 3;

/** Below this, AI Office cannot be relied on to run at all. */
export const leastDiskBytes = 2 * gigabyte;
/** Below this, a sandbox image or a few clones may not fit. */
export const lowDiskBytes = 10 * gigabyte;

/** The version in what a tool says of itself, as `12.10.0`. */
const versionIn = (text: string): string | undefined =>
  /\d+\.\d+\.\d+/.exec(text)?.[0];

export async function checkTools(
  root: string,
  world: World,
): Promise<CheckResult[]> {
  const { devEngines } = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  ) as {
    devEngines: Record<"runtime" | "packageManager", { version: string }>;
  };
  const node = checkOf(group, "node", "Node");
  const pnpm = checkOf(group, "pnpm", "pnpm");
  const needsNode = devEngines.runtime.version;
  const needsPnpm = devEngines.packageManager.version;
  const asked = await world.run("pnpm", ["--version"]);
  const found = versionIn(asked.stdout);
  return [
    meetsMinimum(world.nodeVersion, needsNode)
      ? node.ok(`Version ${world.nodeVersion}.`)
      : node.problem(
          `This is version ${world.nodeVersion}, and AI Office needs ${needsNode}.`,
          `Install a newer Node: ${guide}, Install the prerequisites.`,
        ),
    asked.code !== 0 || found === undefined
      ? pnpm.problem(
          "It is not installed, or does not run.",
          `Install pnpm ${needsPnpm}: ${guide}, Install the prerequisites.`,
        )
      : meetsMinimum(found, needsPnpm)
        ? pnpm.ok(`Version ${found}.`)
        : pnpm.problem(
            `This is version ${found}, and AI Office needs ${needsPnpm}.`,
            `Install a newer pnpm: ${guide}, Install the prerequisites.`,
          ),
  ];
}

export async function checkDocker(world: World): Promise<CheckResult> {
  const check = checkOf(group, "docker", "Docker");
  const asked = await world.run("docker", [
    "info",
    "--format",
    "{{.ServerVersion}}",
  ]);
  const version = versionIn(asked.stdout);
  if (asked.code === 0 && version !== undefined) {
    return check.ok(`It is running, version ${version}.`);
  }
  if (asked.missing) {
    return check.problem(
      "It is not installed.",
      `Install it: ${guide}, Install the prerequisites.`,
    );
  }
  return /permission denied/i.test(asked.stderr)
    ? check.problem(
        "This user may not use it.",
        "On Linux, add yourself to the docker group, then sign in again: sudo usermod -aG docker $USER",
      )
    : check.problem(
        "It is not running.",
        "Start it: open Docker Desktop, or on Linux: sudo systemctl start docker",
      );
}

export async function checkImages(
  world: World,
  mode: Mode,
): Promise<CheckResult> {
  const check = checkOf(group, "sandbox-images", "Sandbox images");
  // Under compose, the app runs as `node`. As root, images keep their own.
  const uid = mode === "compose" || world.uid === 0 ? 1000 : world.uid;
  const build =
    mode === "compose"
      ? "AGENT_UID=1000 AGENT_GID=1000 pnpm sandbox:build"
      : "pnpm sandbox:build";
  const missing: string[] = [];
  const otherUser: string[] = [];
  for (const image of Object.values(sandboxImages)) {
    const asked = await world.run("docker", [
      "image",
      "inspect",
      "--format",
      "{{.Config.User}}",
      image,
    ]);
    if (asked.code !== 0) {
      missing.push(image);
    } else if (uid !== undefined) {
      const user = Number.parseInt(asked.stdout.trim(), 10);
      if (!Number.isNaN(user) && user !== uid) {
        otherUser.push(image);
      }
    }
  }
  if (missing.length > 0) {
    return check.problem(
      `Not built: ${missing.join(", ")}. Agents that use them cannot start.`,
      `Build them: ${build}`,
    );
  }
  return otherUser.length > 0
    ? check.problem(
        `Built for another user than AI Office runs as: ${otherUser.join(", ")}. Agents that use them cannot start.`,
        `Build them again: ${build}`,
      )
    : check.ok("All are built.");
}

export async function checkDisk(
  root: string,
  world: World,
): Promise<CheckResult> {
  const check = checkOf(group, "disk", "Free disk space");
  const free = await world.freeBytes(root);
  const said = `${(free / gigabyte).toFixed(1)} GB is free.`;
  const fix =
    "Free some: docker system df shows what Docker uses, and General Settings, Storage, what AI Office keeps.";
  return free < leastDiskBytes
    ? check.problem(said, fix)
    : free < lowDiskBytes
      ? check.warning(`${said} The sandbox images and clones need more.`, fix)
      : check.ok(said);
}

/** What answers as AI Office's server; undefined when nothing does. */
export interface ServerHealth {
  readonly database: "up" | "down";
}

/** A host to connect to, for one that is listened on. */
const reachable = (address: string | undefined): string =>
  address === undefined || address === "0.0.0.0"
    ? "127.0.0.1"
    : address === "::"
      ? "::1"
      : address;

/** Where AI Office's server is: undefined when its port is no port. */
const serverAddress = (values: Settings, mode: Mode) => {
  const host = reachable(
    values[mode === "compose" ? "AI_OFFICE_BIND_ADDRESS" : "HOST"],
  );
  const port =
    mode === "compose"
      ? portOf(values["AI_OFFICE_PORT"], 3045)
      : portOf(values["PORT"], 3046);
  return port === undefined ? undefined : { host, port };
};

export async function findServer(
  world: World,
  values: Settings,
  mode: Mode,
): Promise<ServerHealth | undefined> {
  const address = serverAddress(values, mode);
  if (address === undefined) {
    return undefined;
  }
  const host = address.host.includes(":") ? `[${address.host}]` : address.host;
  const answer = await world.get(
    `http://${host}:${String(address.port)}/health`,
  );
  const body = answer?.body as
    { status?: unknown; database?: unknown } | null | undefined;
  return (body?.status === "ok" || body?.status === "unavailable") &&
    (body.database === "up" || body.database === "down")
    ? { database: body.database }
    : undefined;
}

export async function checkPort(
  world: World,
  values: Settings,
  mode: Mode,
  server: ServerHealth | undefined,
): Promise<CheckResult> {
  const check = checkOf(group, "port", "Port");
  const address = serverAddress(values, mode);
  if (address === undefined) {
    return check.skipped(
      `${mode === "compose" ? "AI_OFFICE_PORT" : "PORT"} to be a port number`,
    );
  }
  const { host, port } = address;
  if (server !== undefined) {
    return check.ok(`AI Office is on port ${String(port)}.`);
  }
  // In development, Vite serves the web app on 3045, and the AI Gateway has
  // a port of its own.
  const gateway = portOf(values["GATEWAY_PORT"], 3047);
  const wanted =
    mode === "compose"
      ? [{ host, port }]
      : [
          { host: "127.0.0.1", port: 3045 },
          { host, port },
          ...(gateway === undefined
            ? []
            : [{ host: reachable(values["GATEWAY_HOST"]), port: gateway }]),
        ];
  const taken: number[] = [];
  for (const each of wanted) {
    if (await world.isListening(each.host, each.port)) {
      taken.push(each.port);
    }
  }
  const ports = (list: readonly number[]) =>
    `${list.length === 1 ? "Port" : "Ports"} ${list.join(", ")}`;
  return taken.length === 0
    ? check.ok(
        `${ports(wanted.map((each) => each.port))} ${wanted.length === 1 ? "is" : "are"} free.`,
      )
    : check.problem(
        `${ports(taken)} ${taken.length === 1 ? "is" : "are"} in use, and AI Office does not answer there.`,
        `See what has it, and stop it: lsof -i :${String(taken[0])} (on Windows: netstat -ano). If it is AI Office still starting, try again in a minute.`,
      );
}
