// The Doctor (its PRD): checks an AI Office installation, whether it is run
// with `pnpm dev` or docker compose, and says how to fix what is wrong. It
// changes nothing: it reads files, asks Docker, and reads the database in a
// read-only session. `../doctor.js` starts it.
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createRedactor } from "../packages/shared/src/redact.ts";
import { checkDatabase, findContainer, openDatabase } from "./database.ts";
import {
  checkDisk,
  checkDocker,
  checkImages,
  checkPort,
  checkTools,
  findServer,
} from "./machine.ts";
import {
  asJson,
  asText,
  checkOf,
  exitCodeOf,
  type CheckResult,
} from "./results.ts";
import {
  checkSettings,
  keyringOf,
  readSettings,
  secretsIn,
  type Mode,
} from "./settings.ts";
import { checkServer, checkUses } from "./uses.ts";
import { realWorld, type World } from "./world.ts";

const usage = `node doctor.js [--json] [--dev | --compose]

Checks this AI Office installation, and changes nothing.

  --json      print the results as JSON, for scripts
  --dev       check it as pnpm dev runs it
  --compose   check it as docker compose runs it

Without --dev or --compose, it is compose when Docker has compose's AI Office.
It exits with 1 when there is a Problem, and 0 otherwise.`;

export interface DoctorOptions {
  /** The clone it checks. */
  readonly root: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly world: World;
  /** How AI Office is run; found out when absent. */
  readonly mode?: Mode | undefined;
  /** The name of compose's AI Office, in docker-compose.yml. */
  readonly project?: string;
}

export async function examine(options: DoctorOptions): Promise<CheckResult[]> {
  const { root, env, world, project = "ai-office" } = options;
  const file = await readSettings(root, env);
  const { values } = file;
  const redactor = createRedactor({ secrets: secretsIn(values) });

  const docker = await checkDocker(world);
  const dockerRuns = docker.status === "ok";
  const mode: Mode =
    options.mode ??
    (dockerRuns && (await findContainer(world, project, "app")) !== undefined
      ? "compose"
      : "dev");
  const settings = checkSettings(file, mode);
  const server = await findServer(world, values, mode);
  const machine = [
    ...(await checkTools(root, world)),
    docker,
    dockerRuns
      ? await checkImages(world, mode)
      : checkOf(docker.group, "sandbox-images", "Sandbox images").skipped(
          "Docker",
        ),
    await checkDisk(root, world),
    await checkPort(world, values, mode, server),
  ];

  const open = await openDatabase({
    root,
    world,
    mode,
    values,
    dockerRuns,
    project,
    urlFits: !settings.some(
      ({ id, status }) => id === "setting-DATABASE_URL" && status === "problem",
    ),
  });
  try {
    const database = await checkDatabase({ root, mode, open });
    const uses = await checkUses({
      reader: database.reader,
      world,
      values,
      keyring: keyringOf(values),
      onSecret: (secret) => {
        redactor.register(secret);
      },
    });
    // The messages hold no secret: this is for one that is somehow in a
    // name the Owner chose.
    return redactor.redact([
      ...machine,
      ...settings,
      ...database.results,
      checkServer(server),
      ...uses,
    ]);
  } finally {
    if ("reader" in open) {
      await open.reader.close();
    }
  }
}

/** Runs it, prints what it finds, and gives the exit code. */
export async function main(
  args: readonly string[],
  given: Partial<Omit<DoctorOptions, "mode">> = {},
  print: (text: string) => void = console.log,
): Promise<number> {
  let options: {
    json?: boolean;
    dev?: boolean;
    compose?: boolean;
    help?: boolean;
  };
  try {
    options = parseArgs({
      args: [...args],
      options: {
        json: { type: "boolean" },
        dev: { type: "boolean" },
        compose: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    }).values;
  } catch {
    print(usage);
    return 1;
  }
  if (options.help === true) {
    print(usage);
    return 0;
  }
  const results = await examine({
    root: given.root ?? join(import.meta.dirname, ".."),
    env: given.env ?? process.env,
    world: given.world ?? realWorld(),
    mode:
      options.compose === true
        ? "compose"
        : options.dev === true
          ? "dev"
          : undefined,
  });
  print(options.json === true ? asJson(results) : asText(results));
  return exitCodeOf(results);
}
