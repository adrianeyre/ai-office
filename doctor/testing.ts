// What the Doctor's tests stand in for the machine with.
import { cp, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { CommandResult, World } from "./world.ts";

export const repository = join(import.meta.dirname, "..");

/** Settings that are right, and hold no public sample. */
export const goodSettings = {
  DATABASE_URL:
    "postgres://ai_office:Zq8mWv3rT6yB1nKd@127.0.0.1:3048/ai_office",
  POSTGRES_PASSWORD: "Zq8mWv3rT6yB1nKd",
  SESSION_SECRET: "d1f8c06b52e94a7fb3c5e2a990714d6fcab8e31057926bd4",
  ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
} as const;

const written = (settings: Readonly<Record<string, string>>): string =>
  Object.entries(settings)
    .map(([name, value]) => `${name}=${value}\n`)
    .join("");

/** A clone with these settings in its `.env`; none for no `.env`. */
export async function cloneWith(
  settings: Readonly<Record<string, string>> | string | undefined,
): Promise<{ readonly root: string; remove(): Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "doctor-"));
  await Promise.all([
    cp(join(repository, ".env.example"), join(root, ".env.example")),
    cp(join(repository, "package.json"), join(root, "package.json")),
    symlink(join(repository, "packages"), join(root, "packages"), "junction"),
    ...(settings === undefined
      ? []
      : [
          writeFile(
            join(root, ".env"),
            typeof settings === "string" ? settings : written(settings),
          ),
        ]),
  ]);
  return { root, remove: () => rm(root, { recursive: true, force: true }) };
}

export const said = (stdout: string, code = 0, stderr = ""): CommandResult => ({
  code,
  missing: false,
  stdout,
  stderr,
});

export const notInstalled: CommandResult = {
  code: null,
  missing: true,
  stdout: "",
  stderr: "",
};

export const dockerStopped = said(
  "",
  1,
  "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
);

/**
 * A machine where all is well and AI Office is stopped: `commands` answers
 * for a command by the start of its line, before what is right does.
 */
export function machine(
  changes: Partial<World> & {
    readonly commands?: Readonly<Record<string, CommandResult>>;
  } = {},
): World & { readonly ran: string[] } {
  const { commands = {}, ...rest } = changes;
  const ran: string[] = [];
  const answers: Readonly<Record<string, CommandResult>> = {
    ...commands,
    "pnpm --version": commands["pnpm --version"] ?? said("12.10.0\n"),
    "docker info": commands["docker info"] ?? said("29.1.0\n"),
    "docker image inspect":
      commands["docker image inspect"] ?? said("1000:1000\n"),
    "docker ps": commands["docker ps"] ?? said(""),
  };
  return {
    nodeVersion: "26.10.0",
    uid: 1000,
    now: () => new Date("2026-12-28T12:00:00Z"),
    get: () => Promise.resolve(undefined),
    isListening: () => Promise.resolve(false),
    freeBytes: () => Promise.resolve(200 * 1024 ** 3),
    ...rest,
    ran,
    run(command, args) {
      const line = [command, ...args].join(" ");
      ran.push(line);
      const found = Object.keys(answers)
        .filter((start) => line.startsWith(start))
        .sort((a, b) => b.length - a.length)[0];
      return Promise.resolve(
        found === undefined ? said("", 1) : (answers[found] ?? said("", 1)),
      );
    },
  };
}
