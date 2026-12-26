import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  timingSafeEqual,
  type ScryptOptions,
} from "node:crypto";
import { PassThrough, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";

// A Backup's file (ADR 0026): the database's dump, compressed, then
// encrypted and authenticated with a key made from the Owner's backup
// passphrase, as it is read, so nothing unencrypted is ever on disk.
//
//   "AIOBACK1"  what it is
//   2 bytes     the header's length
//   the header  JSON: how the key is made (scrypt, its settings and salt)
//   32 bytes    the header's HMAC, with half of what the passphrase makes:
//               a wrong passphrase is known before anything is read
//   chunks      of 1 MiB, the last one shorter, each sealed with
//               AES-256-GCM by the other half
//
// Each chunk's nonce is its number and whether it is the last, and the
// header is authenticated with it. So chunks cannot be changed, moved,
// dropped or added, and a file cut short between two is refused too. The
// salt, and so the key, is new for each file, so no nonce is used twice.

const magic = Buffer.from("AIOBACK1", "latin1");
const chunkLength = 1024 * 1024;
const tagLength = 16;
const macLength = 32;

/**
 * How the key is made: slow, so a stolen Backup's passphrase is costly to
 * guess. Kept in the header, so they can be raised later.
 */
const keySettings = { N: 2 ** 17, r: 8, p: 1 } as const;
/** The most a file may ask for, as a file can say anything. */
const mostKeySettings = { N: 2 ** 20, r: 16, p: 4 } as const;

/** Why a file is not opened. */
export type BackupFileProblem = "not_a_backup" | "wrong_passphrase" | "changed";

const messages: Readonly<Record<BackupFileProblem, string>> = {
  not_a_backup: "This file is not one of AI Office's Backups.",
  wrong_passphrase:
    "The passphrase is not this Backup's, or the file was changed.",
  changed: "The Backup was changed or cut short, so it is refused.",
};

export class BackupFileError extends Error {
  readonly problem: BackupFileProblem;

  constructor(problem: BackupFileProblem) {
    super(messages[problem]);
    this.name = "BackupFileError";
    this.problem = problem;
  }
}

interface Keys {
  readonly encryption: Buffer;
  readonly header: Buffer;
}

const keysFrom = (
  passphrase: string,
  salt: Buffer,
  settings: ScryptOptions,
): Promise<Keys> =>
  new Promise((resolve, reject) => {
    // The same characters, however a keyboard or terminal composed them.
    scrypt(
      passphrase.normalize("NFC"),
      salt,
      64,
      { ...settings, maxmem: 2 ** 31 },
      (error, bytes) => {
        if (error === null) {
          resolve({
            encryption: bytes.subarray(0, 32),
            header: bytes.subarray(32),
          });
        } else {
          reject(error);
        }
      },
    );
  });

const nonceOf = (chunk: number, last: boolean): Buffer => {
  const nonce = Buffer.alloc(12);
  nonce.writeBigUInt64BE(BigInt(chunk), 0);
  nonce.writeUInt8(last ? 1 : 0, 11);
  return nonce;
};

/** Chunks of exactly `length`, but for the last, which may be empty. */
async function* inChunks(
  source: AsyncIterable<Buffer>,
  length: number,
): AsyncGenerator<{ chunk: Buffer; last: boolean }> {
  let held: Buffer[] = [];
  let bytes = 0;
  for await (const part of source) {
    held.push(part);
    bytes += part.length;
    // One more byte than a chunk, so it is known not to be the last.
    while (bytes > length) {
      const all = Buffer.concat(held);
      yield { chunk: all.subarray(0, length), last: false };
      held = [all.subarray(length)];
      bytes -= length;
    }
  }
  yield { chunk: Buffer.concat(held), last: true };
}

/** Encrypts `source` as a Backup's file, with `passphrase`. */
export async function* sealBackup(
  source: AsyncIterable<Buffer>,
  passphrase: string,
): AsyncGenerator<Buffer> {
  const salt = randomBytes(32);
  const keys = await keysFrom(passphrase, salt, keySettings);
  const header = Buffer.from(
    JSON.stringify({
      cipher: "aes-256-gcm",
      chunk: chunkLength,
      key: { kind: "scrypt", ...keySettings, salt: salt.toString("base64") },
    }),
    "utf8",
  );
  const length = Buffer.alloc(2);
  length.writeUInt16BE(header.length);
  const start = Buffer.concat([magic, length, header]);
  yield start;
  yield createHmac("sha256", keys.header).update(start).digest();
  const about = createHash("sha256").update(start).digest();
  let number = 0;
  for await (const { chunk, last } of inChunks(source, chunkLength)) {
    const cipher = createCipheriv(
      "aes-256-gcm",
      keys.encryption,
      nonceOf(number, last),
      { authTagLength: tagLength },
    );
    cipher.setAAD(about);
    yield Buffer.concat([
      cipher.update(chunk),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    number += 1;
  }
}

/** The header's settings, or undefined when they are not ones to use. */
const settingsIn = (
  header: Buffer,
): { salt: Buffer; settings: ScryptOptions; chunk: number } | undefined => {
  let value: unknown;
  try {
    value = JSON.parse(header.toString("utf8"));
  } catch {
    return undefined;
  }
  const { cipher, chunk, key } = (value ?? {}) as {
    cipher?: unknown;
    chunk?: unknown;
    key?: Partial<Record<"kind" | "N" | "r" | "p" | "salt", unknown>>;
  };
  const within = (given: unknown, most: number): given is number =>
    typeof given === "number" &&
    Number.isInteger(given) &&
    given >= 1 &&
    given <= most;
  if (
    cipher !== "aes-256-gcm" ||
    key?.kind !== "scrypt" ||
    typeof key.salt !== "string" ||
    !within(key.N, mostKeySettings.N) ||
    !within(key.r, mostKeySettings.r) ||
    !within(key.p, mostKeySettings.p) ||
    !within(chunk, 16 * chunkLength)
  ) {
    return undefined;
  }
  return {
    salt: Buffer.from(key.salt, "base64"),
    settings: { N: key.N, r: key.r, p: key.p },
    chunk,
  };
};

/**
 * Decrypts a Backup's file. Each part is checked before it is given, and
 * the file's end before it ends; a `BackupFileError` otherwise.
 */
export async function* openBackup(
  source: AsyncIterable<Buffer>,
  passphrase: string,
): AsyncGenerator<Buffer> {
  const parts = source[Symbol.asyncIterator]();
  let held = Buffer.alloc(0);
  /** The next `length` bytes, or undefined when the file ends first. */
  const take = async (length: number): Promise<Buffer | undefined> => {
    while (held.length < length) {
      const { value, done } = await parts.next();
      if (done === true) {
        return undefined;
      }
      held = Buffer.concat([held, value]);
    }
    const taken = held.subarray(0, length);
    held = held.subarray(length);
    return taken;
  };
  try {
    const first = await take(magic.length + 2);
    if (first?.subarray(0, magic.length).equals(magic) !== true) {
      throw new BackupFileError("not_a_backup");
    }
    const header = await take(first.readUInt16BE(magic.length));
    const mac = await take(macLength);
    if (header === undefined || mac === undefined) {
      throw new BackupFileError("changed");
    }
    const found = settingsIn(header);
    if (found === undefined) {
      throw new BackupFileError("changed");
    }
    const keys = await keysFrom(passphrase, found.salt, found.settings);
    const start = Buffer.concat([first, header]);
    if (
      !timingSafeEqual(
        mac,
        createHmac("sha256", keys.header).update(start).digest(),
      )
    ) {
      throw new BackupFileError("wrong_passphrase");
    }
    const about = createHash("sha256").update(start).digest();
    const rest = (async function* () {
      if (held.length > 0) {
        yield held;
      }
      for (;;) {
        const { value, done } = await parts.next();
        if (done === true) {
          return;
        }
        yield value;
      }
    })();
    let number = 0;
    for await (const { chunk, last } of inChunks(
      rest,
      found.chunk + tagLength,
    )) {
      if (chunk.length < tagLength) {
        throw new BackupFileError("changed");
      }
      const decipher = createDecipheriv(
        "aes-256-gcm",
        keys.encryption,
        nonceOf(number, last),
        { authTagLength: tagLength },
      );
      decipher.setAAD(about);
      decipher.setAuthTag(chunk.subarray(chunk.length - tagLength));
      let opened: Buffer;
      try {
        opened = Buffer.concat([
          decipher.update(chunk.subarray(0, chunk.length - tagLength)),
          decipher.final(),
        ]);
      } catch {
        throw new BackupFileError("changed");
      }
      number += 1;
      if (opened.length > 0) {
        yield opened;
      }
    }
  } finally {
    await parts.return?.().catch(() => undefined);
  }
}

/** The last of a chain of streams, which fails when any of them does. */
const ending = (run: (last: PassThrough) => Promise<void>): Readable => {
  const last = new PassThrough();
  // `pipeline` destroys `last` with the error, so its reader sees it.
  run(last).catch(() => undefined);
  return last;
};

/** A dump as a Backup's file: compressed, then encrypted. */
export const backupFileOf = (
  dump: AsyncIterable<Buffer>,
  passphrase: string,
): Readable =>
  ending((last) =>
    pipeline(
      Readable.from(dump, { objectMode: false }),
      createGzip(),
      (source: AsyncIterable<Buffer>) => sealBackup(source, passphrase),
      last,
    ),
  );

/** The dump in a Backup's file. */
export const dumpIn = (
  file: AsyncIterable<Buffer>,
  passphrase: string,
): Readable =>
  ending((last) =>
    pipeline(
      Readable.from(openBackup(file, passphrase), { objectMode: false }),
      createGunzip(),
      last,
    ),
  );
