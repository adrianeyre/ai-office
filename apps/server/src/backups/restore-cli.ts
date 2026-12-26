// `pnpm restore <file>`: puts a Backup back, replacing everything in the
// database (Backups PRD, FR-274; ADR 0026). See `restore.ts` for what it
// checks first, and the guide's Running AI Office for how to use it, under
// docker compose too.
//
// It asks for the backup passphrase, never taking it as an argument, which
// other users of the machine could see and the shell would remember. Without
// a terminal it reads the passphrase and each answer from its input, a line
// each. AI_OFFICE_BACKUP_DIR says where the database there now is dumped to
// first: ~/ai-office-backups by default.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

import { createEncryptor } from "@ai-office/shared/crypto";

import { loadConfig } from "../config.ts";
import { appVersion } from "./app-version.ts";
import { restore } from "./restore.ts";

/** Reads lines from the terminal, or from whatever is piped in. */
function createPrompt() {
  const { stdin, stdout } = process;
  let hidden = false;
  const lines = createInterface({
    input: stdin,
    // Echoes what is typed, but for the passphrase.
    output: new Writable({
      write(chunk: Buffer, _encoding, done) {
        if (!hidden) {
          stdout.write(chunk);
        }
        done();
      },
    }),
    terminal: stdin.isTTY,
  });
  const waiting: ((line: string | undefined) => void)[] = [];
  const read: string[] = [];
  let ended = false;
  lines.on("line", (line) => {
    const next = waiting.shift();
    if (next === undefined) {
      read.push(line);
    } else {
      next(line);
    }
  });
  lines.on("close", () => {
    ended = true;
    for (const next of waiting.splice(0)) {
      next(undefined);
    }
  });
  const line = () =>
    new Promise<string | undefined>((done) => {
      const [first] = read.splice(0, 1);
      if (first !== undefined || ended) {
        done(first);
      } else {
        waiting.push(done);
      }
    });
  return {
    async secret(question: string): Promise<string | undefined> {
      stdout.write(question);
      hidden = true;
      const answer = await line();
      hidden = false;
      stdout.write("\n");
      return answer;
    },
    async yes(question: string): Promise<boolean> {
      stdout.write(`\n${question}\nType yes to go on: `);
      const answer = await line();
      if (!stdin.isTTY) {
        stdout.write("\n");
      }
      return answer?.trim().toLowerCase() === "yes";
    },
    close() {
      lines.close();
    },
  };
}

const [given, ...rest] = process.argv.slice(2);
if (given === undefined || rest.length > 0 || given.startsWith("-")) {
  console.error(
    "Usage: pnpm restore <file>\n\nThe file is one of AI Office's Backups, such as ai-office-20261226T020000Z-0123abcd.aiobackup. Stop AI Office first.",
  );
  process.exit(2);
}

const prompt = createPrompt();
try {
  const config = loadConfig(process.env);
  const file = resolve(given);
  const found = await stat(file).catch(() => undefined);
  if (found?.isFile() !== true) {
    throw new Error(`There is no file ${file}.`);
  }
  const passphrase = await prompt.secret("Backup passphrase: ");
  if (passphrase === undefined || passphrase === "") {
    throw new Error("No passphrase was given.");
  }
  const { differentKey, migrates, dumpedTo } = await restore({
    databaseUrl: config.databaseUrl,
    open: () => createReadStream(file) as AsyncIterable<Buffer>,
    passphrase,
    encryptor: createEncryptor(config.encryptionKeyring),
    appVersion: await appVersion(),
    dumpFolder:
      process.env["AI_OFFICE_BACKUP_DIR"] ??
      join(homedir(), "ai-office-backups"),
    confirm: (question) => prompt.yes(question),
    say: (line) => {
      console.log(line);
    },
  });
  console.log(
    [
      "\nThe Backup is restored. Start AI Office, and sign in again.",
      ...(migrates
        ? ["It is from an older version: AI Office migrates it as it starts."]
        : []),
      ...(differentKey
        ? ["Then add each credential again, and set Backups up again."]
        : []),
      ...(dumpedTo === undefined
        ? []
        : [`What was there before is in ${dumpedTo}.`]),
    ].join("\n"),
  );
} catch (error) {
  console.error(`\n${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  prompt.close();
}
