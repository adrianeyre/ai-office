import { redactedText } from "@ai-office/shared";

// The push guard (Steering work in flight PRD, FR-193; ADR 0023): an Agent
// at a ticked Stage can read its Floor's Secrets, so before AI Office
// pushes a branch it reads what the branch adds, and refuses the push if
// any of the Floor's Secret values is there. It looks in:
//
// - every line each new commit adds, of every file, text or not (Git is
//   asked to show binary files as text, so a value in a file Git calls
//   binary is still found);
// - each run of added lines read as one, with the whitespace and a closing
//   backslash of each line taken out, so a value split across lines (a
//   wrapped string, a key broken at 64 characters) is found too;
// - each file's path, and each new commit's message.
//
// Values shorter than 8 characters are not looked for: they would match
// ordinary text. What it finds names the secret and the file, never the
// value.

/** A Floor Secret, as the push guard looks for it. */
export interface PushSecret {
  readonly name: string;
  readonly value: string;
}

/** Where a Floor Secret's value was found. */
export interface SecretFound {
  /** The secret's name, such as `TEST_DATABASE_URL`. */
  readonly name: string;
  /** The file it is in, or null for a commit's message. */
  readonly file: string | null;
}

/** Values shorter than this are not looked for in a push. */
export const minimumScannedSecretLength = 8;

/** `text` without whitespace and without each line's closing backslash. */
const compact = (text: string): string =>
  text.replaceAll(/\\(?=\r?\n|$)/g, "").replaceAll(/\s+/g, "");

/** What the scan looks for, of one secret. */
interface Sought {
  readonly name: string;
  readonly value: string;
  /** The value without whitespace; empty when too short to look for. */
  readonly compact: string;
}

/** A file's path as a diff's header gives it: unquoted, without `b/`. */
const pathOf = (raw: string): string => {
  const unquoted =
    raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
  return unquoted.replace(/^[ab]\//, "");
};

/**
 * Where any of `secrets` is in what a push adds: `patch` is
 * `git log -p --text` of its new commits (with no commit header lines),
 * `messages` their messages. Each secret and file once, in the order
 * found; empty for a clean push.
 */
export function findSecrets(
  pushed: { readonly patch: string; readonly messages: readonly string[] },
  secrets: readonly PushSecret[],
): SecretFound[] {
  const sought: Sought[] = secrets
    .filter(({ value }) => value.length >= minimumScannedSecretLength)
    .map(({ name, value }) => {
      const compacted = compact(value);
      return {
        name,
        value,
        compact:
          compacted.length >= minimumScannedSecretLength ? compacted : "",
      };
    });
  const found: SecretFound[] = [];
  const seen = new Set<string>();
  if (sought.length === 0) {
    return found;
  }
  const add = (name: string, file: string | null): void => {
    const key = `${name}\u0000${file ?? ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      found.push({ name, file });
    }
  };
  const look = (text: string, file: string | null): void => {
    const compacted = compact(text);
    for (const secret of sought) {
      if (
        text.includes(secret.value) ||
        (secret.compact !== "" && compacted.includes(secret.compact))
      ) {
        add(secret.name, file);
      }
    }
  };

  let file: string | null = null;
  let inHeader = false;
  let run: string[] = [];
  const endRun = (): void => {
    if (run.length > 0 && file !== null) {
      // Each line alone, then the run as one, so a value split across
      // lines is found.
      for (const line of run) {
        look(line, file);
      }
      look(run.join("\n"), file);
    }
    run = [];
  };
  for (const line of pushed.patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      endRun();
      inHeader = true;
      const named = / b\/(.*)$/.exec(line);
      file = named?.[1] ?? null;
      if (file !== null) {
        look(file, file);
      }
      continue;
    }
    if (inHeader) {
      if (line.startsWith("@@")) {
        inHeader = false;
      } else if (line.startsWith("+++ ") && line !== "+++ /dev/null") {
        file = pathOf(line.slice(4));
        look(file, file);
      }
      continue;
    }
    if (line.startsWith("+")) {
      run.push(line.slice(1));
    } else {
      endRun();
    }
  }
  endRun();
  for (const message of pushed.messages) {
    look(message, null);
  }
  // A path that holds a value is named without it.
  return found.map(({ name, file: path }) => ({
    name,
    file: path === null ? null : hidden(path, secrets),
  }));
}

/** `text` with every one of `secrets`' values long enough to scan hidden. */
const hidden = (text: string, secrets: readonly PushSecret[]): string =>
  secrets
    .filter(({ value }) => value.length >= minimumScannedSecretLength)
    .reduce((shown, { value }) => shown.replaceAll(value, redactedText), text);

/** Where one secret was found, as a Notice says it. */
const placeOf = ({ file }: SecretFound): string => file ?? "a commit message";

/** The most places a refusal names, so its Notice stays readable. */
const maxNamed = 5;

/**
 * Why a push was refused, naming each secret and where it was found,
 * never a value: "Floor Secret TEST_DATABASE_URL is in
 * test/fixtures/db.json".
 */
export function secretsFoundText(found: readonly SecretFound[]): string {
  const named = found
    .slice(0, maxNamed)
    .map((each) => `Floor Secret ${each.name} is in ${placeOf(each)}`);
  const more = found.length - named.length;
  return `${named.join("; ")}${more > 0 ? `; and ${String(more)} more` : ""}`;
}

/** A push refused because the branch holds a Floor Secret's value. */
export class SecretInPushError extends Error {
  readonly found: readonly SecretFound[];

  constructor(found: readonly SecretFound[]) {
    super(`${secretsFoundText(found)}, so nothing was pushed.`);
    this.name = "SecretInPushError";
    this.found = found;
  }
}
