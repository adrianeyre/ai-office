import { createReadStream } from "node:fs";
import { open, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Readable } from "node:stream";

import { backupNamePattern } from "@ai-office/shared";

// Where Backups are kept (Backups PRD, FR-270): a folder on the server, or
// S3-compatible storage (`s3.ts`). One that is only partly written is never
// listed under its name.

/** A Backup's file, as the storage has it. */
export interface StoredBackup {
  readonly name: string;
  readonly sizeBytes: number;
}

export interface BackupStorage {
  /** Where it is, in words; the same place always reads the same. */
  readonly place: string;
  /** Every whole Backup there. */
  list(): Promise<StoredBackup[]>;
  /** Writes a Backup as it is read; says how many bytes it took. */
  write(
    name: string,
    source: AsyncIterable<Buffer>,
    signal?: AbortSignal,
  ): Promise<number>;
  read(name: string): Promise<Readable>;
  /** Deletes a Backup, and anything left of an unfinished one. */
  remove(name: string): Promise<void>;
  /** Writes, reads and deletes a small file; throws what went wrong. */
  test(): Promise<void>;
}

/** What the storage said, in words for the Owner. */
export class BackupStorageError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "BackupStorageError";
  }
}

/** Refuses a name AI Office does not give its Backups. */
export const checkBackupName = (name: string): void => {
  if (!backupNamePattern.test(name)) {
    throw new Error(`${name} is not the name of one of AI Office's Backups.`);
  }
};

/** The words written by a storage's test, and read back. */
export const testFileContent = "AI Office wrote this to test its storage.\n";
export const testFileName = "ai-office-storage-test.txt";

const reasons: Readonly<Record<string, string>> = {
  ENOENT: "there is no such folder on the server: make it first",
  ENOTDIR: "it is not a folder",
  EACCES: "AI Office may not write there",
  EPERM: "AI Office may not write there",
  EROFS: "it is read-only",
  ENOSPC: "the disk is full",
};

/** A folder on the server. AI Office never makes it, so a typo is told. */
export function createFolderStorage(folder: string): BackupStorage {
  const told = async <Value>(work: () => Promise<Value>): Promise<Value> => {
    try {
      return await work();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const reason = code === undefined ? undefined : reasons[code];
      throw reason === undefined
        ? error
        : new BackupStorageError(`The folder ${folder}: ${reason}.`, {
            cause: error,
          });
    }
  };
  const pathOf = (name: string): string => join(folder, name);
  const partOf = (name: string): string => `${pathOf(name)}.part`;

  /** Writes a file whole, or not at all. */
  const write = async (
    name: string,
    source: AsyncIterable<Buffer>,
    signal?: AbortSignal,
  ): Promise<number> => {
    let bytes = 0;
    // A new file, never one a link of that name points at.
    const file = await open(partOf(name), "wx", 0o600);
    try {
      try {
        for await (const part of source) {
          signal?.throwIfAborted();
          await file.writeFile(part);
          bytes += part.length;
        }
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(partOf(name), pathOf(name));
    } catch (error) {
      await rm(partOf(name), { force: true });
      throw error;
    }
    return bytes;
  };

  return {
    place: `the folder ${folder}`,

    list: () =>
      told(async () => {
        const names = (await readdir(folder)).filter((name) =>
          backupNamePattern.test(name),
        );
        return Promise.all(
          names.map(async (name) => ({
            name,
            sizeBytes: (await stat(pathOf(name))).size,
          })),
        );
      }),

    write(name, source, signal) {
      checkBackupName(name);
      return told(() => write(name, source, signal));
    },

    read(name) {
      checkBackupName(name);
      return told(async () => {
        await stat(pathOf(name));
        return createReadStream(pathOf(name));
      });
    },

    remove(name) {
      checkBackupName(name);
      return told(async () => {
        await rm(partOf(name), { force: true });
        await rm(pathOf(name), { force: true });
      });
    },

    test: () =>
      told(async () => {
        await stat(folder);
        await rm(partOf(testFileName), { force: true });
        await write(
          testFileName,
          (async function* () {
            yield await Promise.resolve(Buffer.from(testFileContent));
          })(),
        );
        try {
          const read = createReadStream(pathOf(testFileName), "utf8");
          let content = "";
          for await (const part of read) {
            content += String(part);
          }
          if (content !== testFileContent) {
            throw new BackupStorageError(
              `The folder ${folder}: what was written did not read back.`,
            );
          }
        } finally {
          await rm(pathOf(testFileName), { force: true });
        }
      }),
  };
}
