import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  BackupFileError,
  backupFileOf,
  dumpIn,
  openBackup,
  sealBackup,
} from "./file.ts";

// A Backup's file (ADR 0026): opened only with its passphrase, and refused
// when anything about it was changed (issue #134, AC3).

const passphrase = "correct horse battery staple";

const all = async (source: AsyncIterable<Buffer>): Promise<Buffer> => {
  const parts: Buffer[] = [];
  for await (const part of source) {
    parts.push(part);
  }
  return Buffer.concat(parts);
};

/** `bytes` in parts of an awkward size. */
const inParts = async function* (bytes: Buffer, size = 700_001) {
  for (let at = 0; at < bytes.length; at += size) {
    yield await Promise.resolve(bytes.subarray(at, at + size));
  }
};

const problem = (name: BackupFileError["problem"]): unknown =>
  expect.objectContaining({ name: "BackupFileError", problem: name });

const chunk = 1024 * 1024;

describe("a Backup's file", () => {
  it.each([0, 1, chunk - 1, chunk, chunk + 1, 3 * chunk])(
    "holds %i bytes and gives them back",
    async (length) => {
      const content = randomBytes(length);
      const file = await all(sealBackup(inParts(content), passphrase));
      expect(
        (await all(openBackup(inParts(file), passphrase))).equals(content),
      ).toBe(true);
    },
  );

  it("is different each time, and shows nothing of what it holds", async () => {
    const content = Buffer.from("a secret worth keeping".repeat(100));
    const [one, two] = await Promise.all([
      all(sealBackup(inParts(content), passphrase)),
      all(sealBackup(inParts(content), passphrase)),
    ]);
    expect(one.equals(two)).toBe(false);
    expect(one.includes("a secret")).toBe(false);
    expect(one.includes(passphrase)).toBe(false);
  });

  it("is refused with a wrong passphrase, before any of it is read", async () => {
    const file = await all(
      sealBackup(inParts(Buffer.from("rows")), passphrase),
    );
    await expect(
      all(openBackup(inParts(file), `${passphrase}.`)),
    ).rejects.toEqual(problem("wrong_passphrase"));
  });

  it("is refused when it is not a Backup", async () => {
    await expect(
      all(openBackup(inParts(Buffer.from("PGDMP something else")), passphrase)),
    ).rejects.toEqual(problem("not_a_backup"));
    await expect(
      all(openBackup(inParts(Buffer.alloc(0)), passphrase)),
    ).rejects.toEqual(problem("not_a_backup"));
  });

  describe("of several chunks", () => {
    const content = randomBytes(2 * chunk + 500);
    const sealed = all(sealBackup(inParts(content), passphrase));
    const refused = async (change: (file: Buffer) => Buffer) => {
      const file = change(Buffer.from(await sealed));
      await expect(
        all(openBackup(inParts(file), passphrase)),
      ).rejects.toBeInstanceOf(BackupFileError);
    };
    /** Where the chunks begin. */
    const body = async () => {
      const file = await sealed;
      return 8 + 2 + file.readUInt16BE(8) + 32;
    };
    const sealedChunk = chunk + 16;

    it("is refused when a byte of any part was changed", async () => {
      const start = await body();
      for (const at of [12, start - 5, start + 10, start + sealedChunk + 9]) {
        await refused((file) => {
          file.writeUInt8(file.readUInt8(at) ^ 1, at);
          return file;
        });
      }
      await refused((file) => {
        file.writeUInt8(file.readUInt8(file.length - 1) ^ 1, file.length - 1);
        return file;
      });
    });

    it("is refused when it was cut short, between two chunks too", async () => {
      const start = await body();
      for (const length of [
        5,
        start - 40,
        start,
        start + sealedChunk,
        start + 2 * sealedChunk,
        start + 2 * sealedChunk + 100,
      ]) {
        await refused((file) => file.subarray(0, length));
      }
    });

    it("is refused when chunks were moved, dropped or added", async () => {
      const start = await body();
      const [one, two] = [start + sealedChunk, start + 2 * sealedChunk];
      await refused((file) =>
        Buffer.concat([
          file.subarray(0, start),
          file.subarray(one, two),
          file.subarray(start, one),
          file.subarray(two),
        ]),
      );
      await refused((file) =>
        Buffer.concat([file.subarray(0, start), file.subarray(one)]),
      );
      await refused((file) => Buffer.concat([file, Buffer.from("more")]));
    });
  });

  it("asks for no more memory than it may, whatever its header says", async () => {
    const file = await all(
      sealBackup(inParts(Buffer.from("rows")), passphrase),
    );
    const length = file.readUInt16BE(8);
    const header = JSON.parse(file.toString("utf8", 10, 10 + length)) as {
      key: { N: number };
    };
    header.key.N = 2 ** 40;
    const changed = Buffer.from(JSON.stringify(header));
    const size = Buffer.alloc(2);
    size.writeUInt16BE(changed.length);
    await expect(
      all(
        openBackup(
          inParts(
            Buffer.concat([
              file.subarray(0, 8),
              size,
              changed,
              file.subarray(10 + length),
            ]),
          ),
          passphrase,
        ),
      ),
    ).rejects.toEqual(problem("changed"));
  });
});

describe("a dump as a Backup's file", () => {
  it("is compressed, and comes back whole", async () => {
    const content = Buffer.from(
      "the same words again and again. ".repeat(9999),
    );
    const file = await all(backupFileOf(inParts(content, 10_000), passphrase));
    expect(file.length).toBeLessThan(content.length / 10);
    expect((await all(dumpIn(inParts(file), passphrase))).equals(content)).toBe(
      true,
    );
  });

  it("fails when reading the database does", async () => {
    const failing = async function* (): AsyncGenerator<Buffer> {
      yield await Promise.resolve(Buffer.from("some rows"));
      throw new Error("The database went away.");
    };
    await expect(all(backupFileOf(failing(), passphrase))).rejects.toThrow(
      "The database went away.",
    );
  });

  it("fails as the file does", async () => {
    const file = await all(
      backupFileOf(inParts(randomBytes(5000)), passphrase),
    );
    await expect(
      all(dumpIn(inParts(file.subarray(0, -1)), passphrase)),
    ).rejects.toEqual(problem("changed"));
    await expect(all(dumpIn(inParts(file), "another one"))).rejects.toEqual(
      problem("wrong_passphrase"),
    );
  });
});
