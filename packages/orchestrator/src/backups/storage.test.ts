import { randomBytes } from "node:crypto";
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { allowInternalHosts } from "@ai-office/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createS3Storage, signedHeaders } from "./s3.ts";
import { s3Test } from "./s3-server.ts";
import { createFolderStorage, type BackupStorage } from "./storage.ts";

// Where Backups are kept (issues #134 and #135): a folder, and a real
// S3-compatible server.

const one = "ai-office-20261226T020000Z-0123abcd.aiobackup";
const two = "ai-office-20261227T020000Z-4567cdef.aiobackup";

const parts = async function* (...given: Buffer[]) {
  for (const part of given) {
    yield await Promise.resolve(part);
  }
};
const cutOff = async function* (...given: Buffer[]) {
  yield* parts(...given);
  throw new Error("The database went away.");
};
const contentOf = async (storage: BackupStorage, name: string) => {
  const read: Buffer[] = [];
  for await (const part of await storage.read(name)) {
    read.push(Buffer.from(part as Buffer));
  }
  return Buffer.concat(read);
};

describe("a folder on the server", () => {
  let folder: string;
  let storage: BackupStorage;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "ai-office-backups-"));
    storage = createFolderStorage(folder);
  });
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("writes, lists, reads and deletes Backups, and no other file", async () => {
    await writeFile(join(folder, "holiday.jpg"), "the Owner's own");
    const content = randomBytes(300_000);
    await expect(
      storage.write(one, parts(content.subarray(0, 9), content.subarray(9))),
    ).resolves.toBe(300_000);
    await expect(storage.list()).resolves.toEqual([
      { name: one, sizeBytes: 300_000 },
    ]);
    expect((await contentOf(storage, one)).equals(content)).toBe(true);
    expect(() => storage.remove("holiday.jpg")).toThrow(
      /not the name of one of AI Office's Backups/,
    );
    await storage.remove(one);
    expect(await readdir(folder)).toEqual(["holiday.jpg"]);
  });

  it("keeps nothing of a Backup cut off part-way", async () => {
    await expect(
      storage.write(one, cutOff(randomBytes(500_000))),
    ).rejects.toThrow("The database went away.");
    expect(await readdir(folder)).toEqual([]);
  });

  it("removes what a stopped server left of one", async () => {
    await writeFile(join(folder, `${one}.part`), "half");
    await expect(storage.list()).resolves.toEqual([]);
    await storage.remove(one);
    expect(await readdir(folder)).toEqual([]);
  });

  it("never writes through a link", async () => {
    const other = join(folder, "other.txt");
    await writeFile(other, "kept");
    await symlink(other, join(folder, `${one}.part`));
    await expect(storage.write(one, parts(Buffer.from("x")))).rejects.toThrow();
    expect(await readFile(other, "utf8")).toBe("kept");
  });

  it("is tested with a small file, saying what is wrong", async () => {
    await expect(storage.test()).resolves.toBeUndefined();
    expect(await readdir(folder)).toEqual([]);
    await expect(
      createFolderStorage(join(folder, "missing")).test(),
    ).rejects.toThrow(/there is no such folder on the server/);
  });
});

describe("a request's signature", () => {
  it("is as AWS's own example has it", () => {
    // "GET Bucket Lifecycle" from AWS's Signature Version 4 examples.
    const headers = signedHeaders({
      method: "GET",
      host: "examplebucket.s3.amazonaws.com",
      path: "/",
      query: { lifecycle: "" },
      bodyHash:
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      region: "us-east-1",
      credentials: {
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      },
      at: new Date("2013-05-24T00:00:00.000Z"),
    });
    expect(headers["authorization"]).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543",
    );
  });
});

describe("S3-compatible storage", () => {
  const partBytes = 5 * 1024 * 1024;

  beforeEach(() => {
    // The server's container is on this machine (ADR 0007).
    allowInternalHosts(["localhost", "127.0.0.1"]);
  });
  afterEach(() => {
    allowInternalHosts([]);
  });

  s3Test(
    "writes, lists, reads and deletes Backups of one part and of several",
    async ({ bucket }) => {
      const storage = createS3Storage({ ...bucket, partBytes });
      await bucket.request("PUT", "office/daily/ai-office-notes.txt", {
        body: "the Owner's own",
      });
      const small = randomBytes(1000);
      const large = randomBytes(2 * partBytes + 12_345);
      await expect(storage.write(one, parts(small))).resolves.toBe(1000);
      await expect(
        storage.write(
          two,
          parts(large.subarray(0, 7_000_000), large.subarray(7_000_000)),
        ),
      ).resolves.toBe(large.length);
      const listed = await storage.list();
      expect(listed).toHaveLength(2);
      expect(listed).toContainEqual({ name: one, sizeBytes: 1000 });
      expect(listed).toContainEqual({ name: two, sizeBytes: large.length });
      expect((await contentOf(storage, one)).equals(small)).toBe(true);
      expect((await contentOf(storage, two)).equals(large)).toBe(true);
      await storage.remove(two);
      await expect(storage.list()).resolves.toEqual([
        { name: one, sizeBytes: 1000 },
      ]);
      expect(
        (await bucket.request("GET", "office/daily/ai-office-notes.txt"))
          .status,
      ).toBe(200);
    },
  );

  s3Test(
    "never lists an upload cut off part-way, and leaves none open",
    async ({ bucket }) => {
      const storage = createS3Storage({ ...bucket, partBytes });
      await expect(
        storage.write(one, cutOff(randomBytes(partBytes), randomBytes(10))),
      ).rejects.toThrow("The database went away.");
      await expect(storage.list()).resolves.toEqual([]);
      const uploads = await (
        await bucket.request("GET", "", { query: { uploads: "" } })
      ).text();
      expect(uploads).not.toContain(one);
    },
  );

  s3Test(
    "removes what a stopped server left of an upload",
    async ({ bucket }) => {
      const storage = createS3Storage({ ...bucket, partBytes });
      await bucket.request("POST", `office/daily/${one}`, {
        query: { uploads: "" },
      });
      const uploads = async () =>
        (await bucket.request("GET", "", { query: { uploads: "" } })).text();
      expect(await uploads()).toContain(one);
      await expect(storage.list()).resolves.toEqual([]);
      await storage.remove(one);
      expect(await uploads()).not.toContain(one);
    },
  );

  s3Test(
    "is tested with a small file, showing the storage's own error",
    async ({ bucket }) => {
      await expect(createS3Storage(bucket).test()).resolves.toBeUndefined();
      const left = await (
        await bucket.request("GET", "", { query: { "list-type": "2" } })
      ).text();
      expect(left).not.toContain("<Contents>");
      await expect(
        createS3Storage({
          ...bucket,
          s3: { ...bucket.s3, bucket: "nobodys" },
        }).test(),
      ).rejects.toThrow(/404: NoSuchBucket/);
      await expect(
        createS3Storage({
          ...bucket,
          credentials: {
            ...bucket.credentials,
            secretAccessKey: "not-the-right-one",
          },
        }).test(),
      ).rejects.toThrow(/403: SignatureDoesNotMatch/);
    },
  );

  s3Test("tries again when a request fails", async ({ bucket }) => {
    let failures = 2;
    const flaky = vi.fn<typeof fetch>((input, init) => {
      if (init?.method === "PUT" && failures > 0) {
        failures -= 1;
        return Promise.resolve(
          new Response("<Error><Code>SlowDown</Code></Error>", { status: 503 }),
        );
      }
      return fetch(input, init);
    });
    const storage = createS3Storage({
      ...bucket,
      partBytes,
      fetch: flaky,
      retryDelaysMs: [1, 1, 1],
    });
    await storage.write(one, parts(randomBytes(partBytes), randomBytes(5)));
    await expect(storage.list()).resolves.toEqual([
      { name: one, sizeBytes: partBytes + 5 },
    ]);
    failures = 4;
    await expect(storage.write(two, parts(randomBytes(5)))).rejects.toThrow(
      "The storage answered 503: SlowDown",
    );
  });

  it("follows no redirect", async () => {
    const storage = createS3Storage({
      s3: {
        endpoint: "https://s3.example.com",
        region: "auto",
        bucket: "backups",
        folder: "",
      },
      credentials: { accessKeyId: "id", secretAccessKey: "secret-secret" },
      fetch: (_url, init) => {
        expect(init?.redirect).toBe("manual");
        return Promise.resolve(
          new Response(null, {
            status: 307,
            headers: { location: "http://169.254.169.254/" },
          }),
        );
      },
      retryDelaysMs: [],
    });
    await expect(storage.test()).rejects.toThrow("The storage answered 307");
  });
});
