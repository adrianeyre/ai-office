import { spawn, type ChildProcess } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { testOffice, type TestOffice } from "./runners-test-support.ts";

// The Runner's own program (`apps/runner/src/main.ts`), as a process of its
// own beside AI Office, with a stand-in `docker` that does not answer.

const program = join(import.meta.dirname, "../../../runner/src/main.ts");

let office: TestOffice | undefined;
const here = (): TestOffice => {
  if (office === undefined) {
    throw new Error("The test made no office.");
  }
  return office;
};
let directory = "";
const started: ChildProcess[] = [];

afterEach(async () => {
  for (const child of started.splice(0)) {
    child.kill("SIGKILL");
  }
  await office?.close();
  office = undefined;
  await rm(directory, { recursive: true, force: true });
});

function start(env: Record<string, string>) {
  const child = spawn(process.execPath, [program], {
    env: {
      PATH: `${directory}/bin:${process.env["PATH"] ?? ""}`,
      HOME: directory,
      RUNNER_STATE_DIR: join(directory, "state"),
      RUNNER_GATEWAY_PORT: "0",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  started.push(child);
  let said = "";
  for (const output of [child.stdout, child.stderr]) {
    output.on("data", (chunk: Buffer) => {
      said += chunk.toString();
    });
  }
  const ended = new Promise<number | null>((resolve) => {
    child.on("exit", resolve);
  });
  return { child, ended, said: () => said };
}

const polls = { timeout: 30_000 };

describe("the Runner's program", () => {
  it("enrols, keeps its key to itself, comes back with it after a restart, and ends once removed", async () => {
    office = await testOffice();
    directory = await mkdtemp(join(tmpdir(), "runner-program-"));
    const bin = join(directory, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "docker"), "#!/bin/sh\nexit 1\n");
    await chmod(join(bin, "docker"), 0o755);
    const code = await office.code({ name: "loft", capacity: 1 });

    const first = start({ AI_OFFICE_URL: office.url, RUNNER_CODE: code });
    await expect.poll(first.said, polls).toContain("Connected to AI Office.");
    expect(first.said()).toContain("Enrolled as loft.");
    expect(await office.runners.list()).toMatchObject([
      {
        name: "loft",
        connected: true,
        problem: "Docker does not answer on this machine.",
      },
    ]);
    const keyFile = join(directory, "state/runner.json");
    expect((await stat(keyFile)).mode & 0o777).toBe(0o600);
    const { key } = JSON.parse(await readFile(keyFile, "utf8")) as {
      key: string;
    };
    expect(first.said()).not.toContain(key);
    expect(first.said()).not.toContain(code);
    first.child.kill("SIGTERM");
    expect(await first.ended).toBe(0);
    await expect
      .poll(async () => (await here().runners.list())[0]?.connected)
      .toBe(false);

    // The code it was given is used, and not needed.
    const second = start({ AI_OFFICE_URL: office.url, RUNNER_CODE: code });
    await expect.poll(second.said, polls).toContain("Connected to AI Office.");
    const [runner] = await office.runners.list();
    await office.runners.remove(runner?.id ?? "");
    expect(await second.ended).toBe(0);
    expect(second.said()).toContain("does not know this machine's key");
    await expect(stat(keyFile)).rejects.toThrow("ENOENT");
  });

  it("says why it cannot start: no address, no code, a code that does not work", async () => {
    office = await testOffice();
    directory = await mkdtemp(join(tmpdir(), "runner-program-"));
    for (const [env, reason] of [
      [{}, "Set AI_OFFICE_URL"],
      [{ AI_OFFICE_URL: office.url }, "This machine is not enrolled"],
      [
        { AI_OFFICE_URL: office.url, RUNNER_CODE: "GUESS" },
        "That code does not work",
      ],
    ] as const) {
      const runner = start(env);
      expect(await runner.ended).toBe(0);
      expect(runner.said()).toContain(reason);
    }
    // Under compose it waits instead of being started again and again.
    const waiting = start({ RUNNER_WAIT_WHEN_REFUSED: "true" });
    await expect
      .poll(waiting.said, polls)
      .toContain("does nothing until it is enrolled");
    expect(waiting.child.exitCode).toBeNull();
    waiting.child.kill("SIGTERM");
    expect(await waiting.ended).toBe(0);
  });
});
