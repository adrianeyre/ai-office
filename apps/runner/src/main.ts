import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import {
  createRunnerMachine,
  dockerLines,
  dockerOutput,
  dockerSandbox,
  makeWorkDir,
  removeContainer,
} from "@ai-office/orchestrator";
import {
  enrolledRunnerSchema,
  type EnrolledRunner,
  type RunnerReadiness,
} from "@ai-office/shared";

import { enrol, RefusedError, startRunner } from "./connection.ts";
import { checkMachine } from "./readiness.ts";

// The Runner (docs/processes/adding-a-runner.md): run on another of the
// Owner's machines, it enrols with the Owner's code the first time, keeps
// its key in RUNNER_STATE_DIR, and then runs sandboxes for AI Office until
// it is stopped or removed. docker/runner/compose.yml starts it beside a
// sandbox relay of its own.

const log = (message: string): void => {
  console.log(`${new Date().toISOString()} ${message}`);
};

const { env } = process;
const given = (name: string): string | undefined =>
  env[name] === undefined || env[name] === "" ? undefined : env[name];

const stateDir =
  given("RUNNER_STATE_DIR") ?? join(homedir(), ".ai-office-runner");
const keyFile = join(stateDir, "runner.json");
const workDir = given("SANDBOX_WORK_DIR") ?? join(stateDir, "sandboxes");
const network = given("SANDBOX_NETWORK") ?? "ai-office-runner-sandboxes";

/** This machine's key: kept from before, or got for the Owner's code. */
async function identity(url: string): Promise<EnrolledRunner> {
  const kept = await readFile(keyFile, "utf8").catch(() => undefined);
  if (kept !== undefined) {
    return enrolledRunnerSchema.parse(JSON.parse(kept));
  }
  const code = given("RUNNER_CODE");
  if (code === undefined) {
    throw new RefusedError(
      "This machine is not enrolled: make a code on AI Office's Runners page and set RUNNER_CODE to it.",
    );
  }
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await chmod(stateDir, 0o700);
  const enrolled = await enrol({ url, code });
  await writeFile(keyFile, JSON.stringify(enrolled), {
    mode: 0o600,
    flag: "wx",
  });
  log(`Enrolled as ${enrolled.name}.`);
  return enrolled;
}

/** What a Runner before this one, stopped at once, left behind. */
async function clearLeftovers(label: string): Promise<void> {
  const left = dockerLines(
    await dockerOutput([
      "ps",
      "--all",
      "--quiet",
      "--filter",
      `label=${label}`,
    ]),
  );
  await Promise.all(left.map(removeContainer));
  for (const name of await readdir(workDir)) {
    if (name.startsWith("lease-")) {
      await rm(join(workDir, name), { recursive: true, force: true });
    }
  }
}

async function main(): Promise<void> {
  const url = given("AI_OFFICE_URL");
  if (url === undefined) {
    throw new RefusedError("Set AI_OFFICE_URL to AI Office's address.");
  }
  const { id, key, name } = await identity(url);
  await makeWorkDir(workDir);
  const label = `ai-office.runner=${id}`;
  await clearLeftovers(label).catch((error: unknown) => {
    log(`What was left from before was not all removed: ${String(error)}`);
  });
  let readiness: RunnerReadiness = await checkMachine({ network });
  const tell = (): void => {
    log(
      readiness.problem === null
        ? `${name} is ready.`
        : `${name} is given no work: ${readiness.problem}`,
    );
  };
  tell();
  const checking = setInterval(() => {
    void checkMachine({ network }).then((found) => {
      const changed = found.problem !== readiness.problem;
      readiness = found;
      if (changed) {
        tell();
      }
    });
  }, 5 * 60_000);
  const runner = await startRunner({
    url,
    key,
    readiness: () => readiness,
    machine: createRunnerMachine({
      sandbox: (environment, tool, mounts) =>
        dockerSandbox({ network, label })(environment, tool, mounts),
      workDir,
      onError: (error) => {
        log(`A sandbox went wrong: ${String(error)}`);
      },
    }),
    gateway: {
      host: given("RUNNER_GATEWAY_HOST") ?? "127.0.0.1",
      port: Number(given("RUNNER_GATEWAY_PORT") ?? "3047"),
    },
    log,
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      log("Stopping.");
      void runner.stop();
    });
  }
  try {
    await runner.done;
  } catch (error) {
    if (error instanceof RefusedError) {
      // Its key is of no more use: a new code enrols it again.
      await rm(keyFile, { force: true });
    }
    throw error;
  } finally {
    clearInterval(checking);
  }
}

try {
  await main();
  process.exit(0);
} catch (error) {
  log(error instanceof Error ? error.message : String(error));
  if (!(error instanceof RefusedError)) {
    process.exit(1);
  }
  // Trying again would not help one AI Office refused. Compose would start
  // it again all the same, so there it waits, holding nothing.
  if (given("RUNNER_WAIT_WHEN_REFUSED") === "true") {
    log("This Runner does nothing until it is enrolled with a new code.");
    setInterval(() => undefined, 2 ** 30);
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.once(signal, () => process.exit(0));
    }
  } else {
    process.exit(0);
  }
}
