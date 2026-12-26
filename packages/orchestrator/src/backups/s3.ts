import { createHash, createHmac } from "node:crypto";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { setTimeout as delay } from "node:timers/promises";

import {
  backupNamePattern,
  internalHostProblem,
  type BackupS3,
  type BackupS3Credentials,
} from "@ai-office/shared";
import {
  InternalHostError,
  ownerFetch,
} from "@ai-office/shared/internal-hosts-guard";

import {
  BackupStorageError,
  checkBackupName,
  testFileContent,
  testFileName,
  type BackupStorage,
  type StoredBackup,
} from "./storage.ts";

// S3-compatible storage (Backups PRD, FR-270): the few requests Backups
// need, signed with AWS Signature Version 4, which every such service
// takes. The bucket is in the path, not the host name, as more of them take
// that. The endpoint is one the Owner gave, so every connection is held to
// ADR 0007 (`ownerFetch`), and no redirect is followed.
//
// A Backup larger than one part is a multipart upload, sent as it is read
// and held in memory a part at a time. The storage lists it only once it is
// completed, so one cut off part-way is never taken for a Backup. Each
// request that fails is tried again.

const sha256 = (data: string | Buffer): string =>
  createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string): Buffer =>
  createHmac("sha256", key).update(data).digest();

/** As Signature Version 4 encodes a path's part or a query's value. */
const encode = (text: string): string =>
  encodeURIComponent(text).replaceAll(
    /[!'()*]/g,
    (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  );

/** What a request is signed from. */
export interface SignedRequest {
  readonly method: string;
  readonly host: string;
  /** Already encoded. */
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly bodyHash: string;
  readonly region: string;
  readonly credentials: BackupS3Credentials;
  readonly at: Date;
}

const queryText = (query: Readonly<Record<string, string>>): string =>
  Object.entries(query)
    .map(([key, value]) => [encode(key), encode(value)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");

/** The headers that sign a request (AWS Signature Version 4). */
export function signedHeaders(request: SignedRequest): Record<string, string> {
  const { credentials, region, bodyHash } = request;
  const time = request.at
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replaceAll(/[-:]/g, "");
  const day = time.slice(0, 8);
  const names = "host;x-amz-content-sha256;x-amz-date";
  const canonical = [
    request.method,
    request.path,
    queryText(request.query),
    `host:${request.host}`,
    `x-amz-content-sha256:${bodyHash}`,
    `x-amz-date:${time}`,
    "",
    names,
    bodyHash,
  ].join("\n");
  const scope = `${day}/${region}/s3/aws4_request`;
  const text = ["AWS4-HMAC-SHA256", time, scope, sha256(canonical)].join("\n");
  const key = hmac(
    hmac(
      hmac(hmac(`AWS4${credentials.secretAccessKey}`, day), region),
      "s3",
    ),
    "aws4_request",
  );
  return {
    "x-amz-content-sha256": bodyHash,
    "x-amz-date": time,
    authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${names}, Signature=${hmac(key, text).toString("hex")}`,
  };
}

const entities: Readonly<Record<string, string>> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};
const unescapeXml = (text: string): string =>
  text.replaceAll(
    /&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi,
    (whole, decimal?: string, hex?: string, named?: string) =>
      decimal !== undefined
        ? String.fromCodePoint(Number(decimal))
        : hex !== undefined
          ? String.fromCodePoint(parseInt(hex, 16))
          : (entities[named ?? ""] ?? whole),
  );
/** The text of each `<name>` in S3's answers, which never nest one. */
const elements = (xml: string, name: string): string[] =>
  [...xml.matchAll(new RegExp(`<${name}(?: [^>]*)?>([^]*?)</${name}>`, "g"))].map(
    ([, content]) => content ?? "",
  );
const element = (xml: string, name: string): string | undefined => {
  const [content] = elements(xml, name);
  return content === undefined ? undefined : unescapeXml(content);
};

export interface S3StorageOptions {
  readonly s3: BackupS3;
  readonly credentials: BackupS3Credentials;
  /** `ownerFetch()` unless given (tests). */
  readonly fetch?: typeof fetch;
  /** The size of a part; at least 5 MiB, as S3 asks. */
  readonly partBytes?: number;
  /** How long to wait before each further try. */
  readonly retryDelaysMs?: readonly number[];
  readonly now?: () => Date;
}

interface S3Request {
  readonly key?: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: Buffer;
  readonly signal?: AbortSignal | undefined;
  /** A status, beside the 2xx ones, that is an answer and no failure. */
  readonly accept?: number;
}

export function createS3Storage(options: S3StorageOptions): BackupStorage {
  const { s3, credentials } = options;
  const send = options.fetch ?? ownerFetch();
  const now = options.now ?? (() => new Date());
  const partBytes = options.partBytes ?? 16 * 1024 * 1024;
  const retryDelaysMs = options.retryDelaysMs ?? [1000, 5000, 20_000];
  const endpoint = new URL(s3.endpoint);
  const keyOf = (name: string): string =>
    s3.folder === "" ? name : `${s3.folder}/${name}`;

  const once = async (
    method: string,
    { key, query = {}, body, signal, accept }: S3Request,
  ): Promise<Response> => {
    const path = `/${[s3.bucket, ...(key ?? "").split("/")]
      .filter((part) => part !== "")
      .map(encode)
      .join("/")}`;
    const search = queryText(query);
    let response: Response;
    try {
      response = await send(
        `${endpoint.origin}${path}${search === "" ? "" : `?${search}`}`,
        {
          method,
          headers: signedHeaders({
            method,
            host: endpoint.host,
            path,
            query,
            bodyHash: sha256(body ?? ""),
            region: s3.region,
            credentials,
            at: now(),
          }),
          redirect: "manual",
          ...(body === undefined ? {} : { body: new Uint8Array(body) }),
          ...(signal === undefined ? {} : { signal }),
        },
      );
    } catch (error) {
      signal?.throwIfAborted();
      const cause = (error as { cause?: unknown }).cause;
      const refused =
        error instanceof InternalHostError
          ? error
          : cause instanceof InternalHostError
            ? cause
            : undefined;
      const code = (cause as { code?: unknown } | undefined)?.code;
      throw refused === undefined
        ? new BackupStorageError(
            `The storage could not be reached${typeof code === "string" ? ` (${code})` : ""}.`,
            { cause: error },
          )
        : new BackupStorageError(
            internalHostProblem("The storage's endpoint", refused.host),
            { cause: refused },
          );
    }
    if (response.ok || response.status === accept) {
      return response;
    }
    const text = await response.text().catch(() => "");
    const said = [element(text, "Code"), element(text, "Message")]
      .filter((part) => part !== undefined && part !== "")
      .join(": ")
      .slice(0, 500);
    throw new BackupStorageError(
      `The storage answered ${String(response.status)}${said === "" ? "" : `: ${said}`}`,
    );
  };

  /** A request, tried again when it fails, unless its host is refused. */
  const ask = async (
    method: string,
    request: S3Request,
  ): Promise<Response> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await once(method, request);
      } catch (error) {
        const wait = retryDelaysMs[attempt];
        if (
          wait === undefined ||
          !(error instanceof BackupStorageError) ||
          error.cause instanceof InternalHostError
        ) {
          throw error;
        }
        await delay(wait, undefined, { signal: request.signal });
      }
    }
  };
  /** Takes an answer to its end, so its connection can be used again. */
  const done = async (response: Response): Promise<string> => response.text();

  const upload = async (
    key: string,
    source: AsyncIterable<Buffer>,
    signal?: AbortSignal,
  ): Promise<number> => {
    let held: Buffer[] = [];
    let waiting = 0;
    let bytes = 0;
    let uploadId: string | undefined;
    const tags: string[] = [];
    const sendPart = async (body: Buffer) => {
      if (uploadId === undefined) {
        const begun = await done(
          await ask("POST", { key, query: { uploads: "" }, signal }),
        );
        uploadId = element(begun, "UploadId");
        if (uploadId === undefined) {
          throw new BackupStorageError(
            "The storage did not begin the upload: it gave no UploadId.",
          );
        }
      }
      const response = await ask("PUT", {
        key,
        query: { partNumber: String(tags.length + 1), uploadId },
        body,
        signal,
      });
      await done(response);
      tags.push(response.headers.get("etag") ?? "");
    };
    try {
      for await (const part of source) {
        signal?.throwIfAborted();
        held.push(part);
        waiting += part.length;
        bytes += part.length;
        if (waiting >= partBytes) {
          const body = Buffer.concat(held);
          held = [];
          waiting = 0;
          await sendPart(body);
        }
      }
      if (uploadId === undefined) {
        await done(
          await ask("PUT", { key, body: Buffer.concat(held), signal }),
        );
        return bytes;
      }
      if (waiting > 0) {
        await sendPart(Buffer.concat(held));
      }
      const parts = tags
        .map(
          (tag, index) =>
            `<Part><PartNumber>${String(index + 1)}</PartNumber><ETag>${tag.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</ETag></Part>`,
        )
        .join("");
      const answer = await done(
        await ask("POST", {
          key,
          query: { uploadId },
          body: Buffer.from(
            `<CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${parts}</CompleteMultipartUpload>`,
          ),
          signal,
        }),
      );
      // S3 may answer 200 and then fail.
      if (/<Error[ >]/.test(answer)) {
        throw new BackupStorageError(
          `The storage could not finish the upload: ${element(answer, "Message") ?? "it gave no reason"}`,
        );
      }
      return bytes;
    } catch (error) {
      if (uploadId !== undefined) {
        // Left to be removed later if this fails: it is never listed.
        await once("DELETE", { key, query: { uploadId } }).then(done).catch(
          () => undefined,
        );
      }
      throw error;
    }
  };

  /** Removes what is left of uploads of `key` that were cut off. */
  const abandonUploads = async (key: string): Promise<void> => {
    const answer = await done(
      await once("GET", { query: { uploads: "", prefix: key } }),
    );
    for (const found of elements(answer, "Upload")) {
      const uploadId = element(found, "UploadId");
      if (element(found, "Key") === key && uploadId !== undefined) {
        await done(
          await once("DELETE", { key, query: { uploadId }, accept: 404 }),
        );
      }
    }
  };

  const read = async (key: string): Promise<Readable> => {
    const { body } = await ask("GET", { key });
    return body === null
      ? Readable.from([])
      : Readable.fromWeb(body as ReadableStream);
  };

  return {
    place: `${s3.bucket}${s3.folder === "" ? "" : `/${s3.folder}`} at ${endpoint.host}`,

    async list() {
      const found: StoredBackup[] = [];
      const start = keyOf("");
      let after: string | undefined;
      do {
        const answer = await done(
          await ask("GET", {
            query: {
              "list-type": "2",
              prefix: `${start}ai-office-`,
              ...(after === undefined ? {} : { "continuation-token": after }),
            },
          }),
        );
        for (const item of elements(answer, "Contents")) {
          const name = (element(item, "Key") ?? "").slice(start.length);
          if (backupNamePattern.test(name)) {
            found.push({ name, sizeBytes: Number(element(item, "Size") ?? 0) });
          }
        }
        after =
          element(answer, "IsTruncated") === "true"
            ? element(answer, "NextContinuationToken")
            : undefined;
      } while (after !== undefined);
      return found;
    },

    async write(name, source, signal) {
      checkBackupName(name);
      return upload(keyOf(name), source, signal);
    },

    async read(name) {
      checkBackupName(name);
      return read(keyOf(name));
    },

    async remove(name) {
      checkBackupName(name);
      const key = keyOf(name);
      await done(await ask("DELETE", { key, accept: 404 }));
      // Some storage cannot list uploads, or may not be asked to: what is
      // left of one is then the bucket's own rule's to remove.
      await abandonUploads(key).catch(() => undefined);
    },

    async test() {
      const key = keyOf(testFileName);
      // Once each, so the Owner is told what is wrong at once.
      await done(
        await once("PUT", { key, body: Buffer.from(testFileContent) }),
      );
      const content = await done(await once("GET", { key }));
      await done(await once("DELETE", { key }));
      if (content !== testFileContent) {
        throw new BackupStorageError(
          "What was written to the storage did not read back.",
        );
      }
      // Backups are listed too, which a bucket allows separately.
      await done(
        await once("GET", {
          query: { "list-type": "2", "max-keys": "1", prefix: key },
        }),
      );
    },
  };
}
