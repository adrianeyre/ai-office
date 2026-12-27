import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { sandboxImages } from "../../packages/orchestrator/src/sandbox/images.ts";

// docker/runner/start.sh, the one command that makes a machine a Runner
// (Remote sandbox runners PRD §5, scenario 1), with a stand-in `docker` that
// records what it is asked, and `uname` that says what the test wants.

const run = promisify(execFile);
const script = join(import.meta.dirname, "start.sh");

let bin = "";

beforeEach(async () => {
  bin = await mkdtemp(join(tmpdir(), "runner-start-"));
  const programs = {
    docker: `#!/bin/sh\necho "$* | $AI_OFFICE_URL $RUNNER_CODE $DOCKER_GID" >> ${bin}/calls\n`,
    uname: '#!/bin/sh\necho "${TEST_SYSTEM:-Linux}"\n',
  };
  for (const [name, text] of Object.entries(programs)) {
    await writeFile(join(bin, name), text);
    await chmod(join(bin, name), 0o755);
  }
});

afterEach(() => rm(bin, { recursive: true, force: true }));

const start = (args: string[], env: Record<string, string> = {}) =>
  run("sh", [script, ...args], {
    env: {
      PATH: `${bin}:${process.env["PATH"] ?? ""}`,
      DOCKER_GID: "999",
      ...env,
    },
  });

describe("docker/runner/start.sh", () => {
  it("builds each sandbox image as AI Office names it, for the Runner's user, then starts the Runner with the code", async () => {
    await start(["https://ai-office.example.com", "THE-CODE"]);
    const calls = (await readFile(join(bin, "calls"), "utf8"))
      .trim()
      .split("\n");
    expect(calls).toHaveLength(5);
    for (const [at, image] of Object.values(sandboxImages).entries()) {
      expect(calls[at]).toContain(
        `build --tag ${image} --build-arg AGENT_UID=1000 --build-arg AGENT_GID=1000`,
      );
    }
    expect(calls[3]).toMatch(
      /compose --file \S+\/docker\/runner\/compose\.yml up --detach --build \| https:\/\/ai-office\.example\.com THE-CODE 999$/,
    );
  });

  it("refuses a Mac before it does anything, and says how it is used", async () => {
    await expect(
      start(["https://ai-office.example.com", "THE-CODE"], {
        TEST_SYSTEM: "Darwin",
      }),
    ).rejects.toThrow("a Mac's sandboxes need a virtual machine each");
    await expect(start([])).rejects.toThrow("Usage:");
    await expect(readFile(join(bin, "calls"))).rejects.toThrow("ENOENT");
  });
});
