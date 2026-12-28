// The checks of what AI Office uses (Doctor PRD, FR-693): the server, GitHub,
// the AI Accounts, Connections and Backups. All are read from what AI Office
// keeps, except GitHub, which is asked who is signing in. No Model is called.
import {
  createEncryptor,
  type EncryptorOptions,
} from "../packages/shared/src/crypto.ts";
import { appJwt } from "../packages/github/src/jwt.ts";
import type { DatabaseReader } from "./database.ts";
import type { ServerHealth } from "./machine.ts";
import { checkOf, plain, type Check, type CheckResult } from "./results.ts";
import type { Settings } from "./settings.ts";
import type { World } from "./world.ts";

const group = "What AI Office uses";

/** After this long without a Backup that passed, AI Office raises a Notice. */
export const backupOverdueMs = 48 * 60 * 60 * 1000;

export function checkServer(server: ServerHealth | undefined): CheckResult {
  const check = checkOf(group, "server", "Server");
  return server === undefined
    ? check.skipped("AI Office to be running")
    : server.database === "up"
      ? check.ok("It is running, and healthy.")
      : check.problem(
          "It is running, but cannot reach its database.",
          "Check the database above, and the server's log.",
        );
}

interface GitHubRow {
  readonly id: string;
  readonly kind: "app" | "access-token";
  readonly name: string;
  readonly app_id: string | null;
  readonly private_key: string | null;
  readonly token: string | null;
}

async function checkGitHub(options: {
  readonly reader: DatabaseReader;
  readonly world: World;
  readonly values: Settings;
  readonly keyring: EncryptorOptions | undefined;
  readonly onSecret: (secret: string) => void;
}): Promise<CheckResult[]> {
  const { reader, world, values, keyring, onSecret } = options;
  const none = checkOf(group, "github", "GitHub");
  const rows = await reader.rows<GitHubRow>(
    "SELECT id, kind, name, app_id, private_key, token FROM github_connections WHERE enabled ORDER BY created_at",
  );
  if (rows.length === 0) {
    return [
      none.warning(
        "There is no GitHub App or access token, so Agents cannot work.",
        "Add one in Floor Settings, under GitHub: docs/processes/setting-up-a-floor.md",
      ),
    ];
  }
  if (keyring === undefined) {
    return [none.skipped("a good ENCRYPTION_KEY")];
  }
  const encryptor = createEncryptor(keyring);
  const api = (values["GITHUB_API_URL"] ?? "https://api.github.com").replace(
    /\/+$/,
    "",
  );
  return Promise.all(
    rows.map(async (row): Promise<CheckResult> => {
      const isApp = row.kind === "app";
      const check = checkOf(
        group,
        "github",
        `${isApp ? "GitHub App" : "GitHub access token"} ${plain(row.name)}`,
      );
      let bearer: string;
      try {
        const secret = encryptor.decrypt(
          (isApp ? row.private_key : row.token) ?? "",
          // `githubConnectionSecretContext`, which needs what is installed.
          `github_connections.${isApp ? "private_key" : "token"}:${row.id}`,
        );
        onSecret(secret);
        bearer = isApp
          ? appJwt({
              appId: row.app_id ?? "",
              privateKey: secret,
              now: world.now(),
            })
          : secret;
        onSecret(bearer);
      } catch {
        return check.problem(
          "Its credential cannot be read with this ENCRYPTION_KEY.",
          'Put back the key it was sealed with, or follow "Replacing ENCRYPTION_KEY" in docs/guide/running.md. Or add it again in Floor Settings, under GitHub.',
        );
      }
      const answer = await world.get(`${api}/${isApp ? "app" : "user"}`, {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${bearer}`,
        "user-agent": "ai-office",
      });
      return answer === undefined
        ? check.warning(
            "GitHub could not be reached, so its sign-in is not known.",
            "Check this machine's network, and GITHUB_API_URL in .env.",
          )
        : answer.status === 200
          ? check.ok("GitHub accepts its sign-in.")
          : answer.status === 401 || answer.status === 404
            ? check.problem(
                "GitHub refuses its sign-in.",
                isApp
                  ? "Check that the App still exists and its private key was not deleted, and that this machine's clock is right. Then add it again in Floor Settings, under GitHub."
                  : "It has expired or was revoked: make another, and add it in Floor Settings, under GitHub.",
              )
            : check.warning(
                `GitHub answered with ${String(answer.status)}, so its sign-in is not known.`,
                "Try again later: https://www.githubstatus.com",
              );
    }),
  );
}

interface AccountRow {
  readonly name: string;
  readonly ai_provider: string;
  readonly paused: boolean;
  readonly reauthentication_needed: boolean;
  readonly limit_reason: string | null;
  readonly limited_until: string | null;
}

const limits: Readonly<Record<string, string>> = {
  rate_limited: "its limit is reached",
  overloaded: "its AI Provider is overloaded",
  circuit_open: "its last calls failed",
  extra_usage: "only extra usage is left",
};

async function checkAccounts(
  reader: DatabaseReader,
  now: Date,
): Promise<CheckResult[]> {
  const rows = await reader.rows<AccountRow>(
    "SELECT name, ai_provider, paused, reauthentication_needed, limit_reason, limited_until FROM ai_accounts ORDER BY priority, created_at",
  );
  const where = "AI Settings, AI Accounts";
  if (rows.length === 0) {
    return [
      checkOf(group, "ai-account", "AI Accounts").warning(
        "There are none, so nothing can use a Model.",
        `Add one in ${where}.`,
      ),
    ];
  }
  return rows.map((row) => {
    const check = checkOf(
      group,
      "ai-account",
      `AI Account ${plain(row.name)} (${plain(row.ai_provider)})`,
    );
    const until =
      row.limited_until === null ? undefined : new Date(row.limited_until);
    return row.reauthentication_needed
      ? check.problem(
          "It must be signed in to again, and is not used until then.",
          `Sign in to it again in ${where}.`,
        )
      : row.paused
        ? check.ok("You paused it.")
        : until !== undefined && until > now
          ? check.warning(
              `It is held back until ${until.toISOString()}: ${limits[row.limit_reason ?? ""] ?? "it is limited"}.`,
              `Wait, or add another in ${where}.`,
            )
          : check.ok("It was working when last used.");
  });
}

async function checkConnections(
  reader: DatabaseReader,
): Promise<CheckResult[]> {
  const rows = await reader.rows<{
    name: string;
    paused: boolean;
    status: string;
    consecutive_failures: number;
  }>(
    "SELECT name, paused, status, consecutive_failures FROM connections ORDER BY created_at",
  );
  const failing = rows.filter(
    ({ paused, status }) => !paused && status === "failing",
  );
  return failing.length === 0
    ? [
        checkOf(group, "connection", "Connections").ok(
          rows.length === 0 ? "There are none." : "None is failing.",
        ),
      ]
    : failing.map(({ name, consecutive_failures: failures }) =>
        checkOf(group, "connection", `Connection ${plain(name)}`).warning(
          `It is failing: its last ${failures === 1 ? "message was" : `${String(failures)} messages were`} not delivered.`,
          "See why, and test it, in Connections.",
        ),
      );
}

const agoOf = (ms: number): string => {
  const hours = Math.floor(ms / 3_600_000);
  return hours < 1
    ? "less than an hour ago"
    : hours < 48
      ? `${String(hours)} ${hours === 1 ? "hour" : "hours"} ago`
      : `${String(Math.floor(hours / 24))} days ago`;
};

async function checkBackups(
  reader: DatabaseReader,
  now: Date,
): Promise<CheckResult[]> {
  const check = checkOf(group, "backup", "Backups");
  const where = "General Settings, Backups";
  const [state] = await reader.rows<{
    enabled: boolean;
    passed: string | null;
    last_status: string | null;
    last_started: string | null;
  }>(
    `SELECT coalesce((SELECT enabled FROM backup_settings LIMIT 1), false) AS enabled,
      (SELECT max(started_at) FROM backups WHERE status = 'passed') AS passed,
      (SELECT status FROM backups WHERE status IN ('passed', 'failed', 'interrupted') ORDER BY started_at DESC LIMIT 1) AS last_status,
      (SELECT max(started_at) FROM backups WHERE status IN ('passed', 'failed', 'interrupted')) AS last_started`,
  );
  const age = (at: string) => now.getTime() - new Date(at).getTime();
  if (state?.passed == null) {
    return [
      state?.last_started == null
        ? check.warning(
            state?.enabled === true
              ? "They are on, but none has been made yet."
              : "They are off, and there is none.",
            `Set them up, or make one now, in ${where}.`,
          )
        : check.warning(
            `None has passed its restore test. The last was ${agoOf(age(state.last_started))}, and failed.`,
            `See why in ${where}.`,
          ),
    ];
  }
  const passed = `The last to pass its restore test was ${agoOf(age(state.passed))}.`;
  return [
    state.last_status !== "passed"
      ? check.warning(`The last one failed. ${passed}`, `See why in ${where}.`)
      : age(state.passed) >= backupOverdueMs
        ? check.warning(
            passed,
            state.enabled
              ? `See why none has been made since, in ${where}.`
              : `They are off. Turn them on in ${where}.`,
          )
        : check.ok(passed),
  ];
}

/** Everything that is read from the database; null when it cannot be. */
export async function checkUses(options: {
  readonly reader: DatabaseReader | null;
  readonly world: World;
  readonly values: Settings;
  readonly keyring: EncryptorOptions | undefined;
  readonly onSecret: (secret: string) => void;
}): Promise<CheckResult[]> {
  const { reader, world } = options;
  const parts: [Check, (reader: DatabaseReader) => Promise<CheckResult[]>][] = [
    [
      checkOf(group, "github", "GitHub"),
      (from) => checkGitHub({ ...options, reader: from }),
    ],
    [
      checkOf(group, "ai-account", "AI Accounts"),
      (from) => checkAccounts(from, world.now()),
    ],
    [checkOf(group, "connection", "Connections"), checkConnections],
    [
      checkOf(group, "backup", "Backups"),
      (from) => checkBackups(from, world.now()),
    ],
  ];
  const results: CheckResult[] = [];
  for (const [check, read] of parts) {
    if (reader === null) {
      results.push(check.skipped("the database, with this version's schema"));
      continue;
    }
    try {
      results.push(...(await read(reader)));
    } catch {
      // An older schema may lack what it reads; why is above.
      results.push(check.skipped("the database, with this version's schema"));
    }
  }
  return results;
}
