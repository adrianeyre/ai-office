import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { connect, type Socket } from "node:net";
import type { Readable, Writable } from "node:stream";

import {
  checkImageUser,
  dockerLines,
  dockerNow,
  dockerOutput,
  removeContainer,
  removeNetwork,
  sandboxHardening,
  sandboxHome,
} from "../sandbox/docker.ts";
import { sandboxImages } from "../sandbox/images.ts";

// A Preview's container (Seeing the change PRD, FR-257 to FR-263; ADR
// 0025): from a sandbox image, with `sandboxHardening`, on an internal
// network of its own that only the preview relay joins
// (`docker/preview-relay/relay.ts`). The relay is its way in, from AI
// Office, and its only way out, to the hosts a sandbox may reach.

/** What a Preview runs. */
export interface PreviewRun {
  readonly id: string;
  /** Its clone, on the Docker host, mounted as the working directory. */
  readonly workspace: string;
  /** The Floor's setup command; empty for none. */
  readonly setup: string;
  /** The Floor's Start command. */
  readonly command: string;
  readonly port: number;
  readonly environment: Readonly<Record<string, string>>;
}

/** A program run beside an app, in its container. */
export interface PreviewProgram {
  readonly input: Writable;
  readonly output: Readable;
  /** Resolves once it has ended. */
  readonly ended: Promise<void>;
  stop(): void;
}

export interface PreviewContainer {
  /** A connection to its port, through the preview relay. */
  connect(): Socket;
  /**
   * Runs a program beside its app, as the same user and under the same
   * limits: the browser Exploratory QA uses (its PRD, FR-524).
   */
  run(command: readonly string[]): PreviewProgram;
  /** The end of what it has printed so far, as it printed it. */
  output(): string;
  /** Its exit code, once it ends by itself or is removed. */
  readonly exited: Promise<number | null>;
  /** Removes it, its volumes and its network. */
  remove(): Promise<void>;
}

/** Where Previews run: Docker, or a stand-in for tests. */
export interface PreviewHost {
  start(run: PreviewRun): Promise<PreviewContainer>;
  /** Removes whatever an AI Office before this one left. */
  sweep(): Promise<void>;
}

/** A program run on this host: `docker exec`, or a test's stand-in. */
export function spawnProgram(
  file: string,
  args: readonly string[],
): PreviewProgram {
  const child = spawn(file, args, { stdio: ["pipe", "pipe", "ignore"] });
  return {
    input: child.stdin,
    output: child.stdout,
    ended: new Promise((resolve) => {
      child.on("error", () => {
        resolve();
      });
      child.on("close", () => {
        resolve();
      });
    }),
    stop: () => {
      child.kill("SIGKILL");
    },
  };
}

/** The label on a Preview's container and network: the relay's network. */
export const previewLabel = "ai-office.preview";

/** The compose service of the preview relay. */
const relayService = "preview-relay";

/** The most of a Preview's output kept: its end. */
export const maxPreviewOutput = 64 * 1024;

/**
 * A Preview's container's name on its own network, from its routing token
 * and port, as the preview relay works it out (`previewAlias` there).
 */
export const previewAlias = (token: string, port: number): string =>
  `preview-${createHash("sha256")
    .update(`${token}:${String(port)}`)
    .digest("hex")
    .slice(0, 40)}`;

/** Runs the setup command, then the Start command in its place. */
const script =
  'if [ -n "$1" ]; then echo "Setup command:"; sh -c "$1" || { echo "The setup command failed."; exit 1; }; fi; echo "Start command:"; exec sh -c "$2"';

/** What to remove should AI Office exit while they run, by container. */
const running = new Map<string, () => void>();
const removeRunning = () => {
  for (const remove of running.values()) {
    remove();
  }
};

export interface DockerPreviewsOptions {
  /** The network the preview relay is on (`PREVIEW_NETWORK`). */
  readonly network: string;
  /** Where the relay takes AI Office's connections (`PREVIEW_RELAY`). */
  readonly relay: { readonly host: string; readonly port: number };
  /** The images one is run from: the first there is. */
  readonly images?: readonly string[];
}

/** Runs Previews as Docker containers. */
export function dockerPreviews(options: DockerPreviewsOptions): PreviewHost {
  const label = `${previewLabel}=${options.network}`;
  const images = options.images ?? Object.values(sandboxImages);

  const findRelay = async (): Promise<string> => {
    const [relay] = dockerLines(
      await dockerOutput([
        "ps",
        "--quiet",
        "--filter",
        `network=${options.network}`,
        "--filter",
        `label=com.docker.compose.service=${relayService}`,
      ]),
    );
    if (relay === undefined) {
      throw new Error(
        `The preview relay is not running on the Docker network ${options.network}: start it with 'pnpm db:up', or with the stack under compose.`,
      );
    }
    return relay;
  };

  /** The first image there is, checked to run as AI Office's own user. */
  const findImage = async (uid: number): Promise<string> => {
    let problem: unknown;
    for (const image of images) {
      try {
        await checkImageUser(image, uid);
        return image;
      } catch (error) {
        problem ??= error;
      }
    }
    throw problem instanceof Error
      ? problem
      : new Error("There is no sandbox image to run a Preview from.");
  };

  /**
   * An internal network for one Preview. Where Docker can (28 and later),
   * the host itself has no address on it either, so a service listening on
   * every interface of the host, as a development Gateway or Postgres may,
   * is out of reach; before that it is as a sandbox's network is.
   */
  const createNetwork = async (name: string): Promise<void> => {
    const create = (...extra: string[]) =>
      dockerOutput([
        "network",
        "create",
        "--internal",
        ...extra,
        "--label",
        label,
        name,
      ]);
    await create(
      "--opt",
      "com.docker.network.bridge.gateway_mode_ipv4=isolated",
    ).catch(() => create());
  };

  return {
    async start(run) {
      const uid = process.getuid?.() ?? 1000;
      const gid = process.getgid?.() ?? 1000;
      const image = await findImage(uid);
      const relay = await findRelay();
      const name = `ai-office-preview-${run.id}`;
      const token = randomBytes(32).toString("base64url");
      running.set(name, () => {
        dockerNow(
          ["rm", "--force", "--volumes", name],
          ["network", "disconnect", "--force", name, relay],
          ["network", "rm", name],
        );
      });
      if (running.size === 1) {
        process.on("exit", removeRunning);
      }
      const remove = async () => {
        await removeContainer(name);
        await removeNetwork(name, relay);
        running.delete(name);
        if (running.size === 0) {
          process.removeListener("exit", removeRunning);
        }
      };
      try {
        await createNetwork(name);
        await dockerOutput([
          "network",
          "connect",
          // The name the sandbox images give their HTTPS proxy.
          "--alias",
          "sandbox-relay",
          name,
          relay,
        ]);
        await dockerOutput([
          "run",
          "--detach",
          "--init",
          "--name",
          name,
          "--label",
          label,
          "--network",
          name,
          "--network-alias",
          previewAlias(token, run.port),
          ...Object.entries({ ...run.environment, HOME: sandboxHome }).flatMap(
            ([key, value]) => ["-e", `${key}=${value}`],
          ),
          "-v",
          `${run.workspace}:${sandboxHome}/workspace:z`,
          "-w",
          `${sandboxHome}/workspace`,
          "--user",
          `${String(uid)}:${String(gid)}`,
          ...sandboxHardening,
          "--log-opt",
          "max-size=10m",
          "--entrypoint",
          "sh",
          image,
          "-c",
          script,
          "preview",
          run.setup,
          run.command,
        ]);
      } catch (error) {
        await remove();
        throw error;
      }

      let output = "";
      const keep = (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-maxPreviewOutput);
      };
      const logs = spawn("docker", ["logs", "--follow", name], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      logs.stdout.on("data", keep);
      logs.stderr.on("data", keep);
      logs.on("error", () => undefined);
      const drained = new Promise<void>((resolve) => {
        logs.on("close", () => {
          resolve();
        });
        logs.on("error", () => {
          resolve();
        });
      });
      const exited = dockerOutput(["wait", name]).then(
        async (code) => {
          // Its last words come before its end is told.
          await drained;
          const number = Number.parseInt(code.trim(), 10);
          return Number.isNaN(number) ? null : number;
        },
        () => null,
      );
      return {
        connect: () => {
          const socket = connect(options.relay.port, options.relay.host);
          socket.write(`${token} ${String(run.port)}\n`);
          return socket;
        },
        run: (command) =>
          spawnProgram("docker", ["exec", "--interactive", name, ...command]),
        output: () => output,
        exited,
        remove: async () => {
          await remove();
          logs.kill();
        },
      };
    },

    async sweep() {
      const containers = dockerLines(
        await dockerOutput([
          "ps",
          "--all",
          "--quiet",
          "--filter",
          `label=${label}`,
        ]),
      );
      for (const container of containers) {
        await removeContainer(container);
      }
      const networks = dockerLines(
        await dockerOutput([
          "network",
          "ls",
          "--quiet",
          "--filter",
          `label=${label}`,
        ]),
      );
      if (networks.length === 0) {
        return;
      }
      const relay = await findRelay().catch(() => undefined);
      for (const network of networks) {
        await (relay === undefined
          ? dockerOutput(["network", "rm", network]).catch(() => undefined)
          : removeNetwork(network, relay));
      }
    },
  };
}
