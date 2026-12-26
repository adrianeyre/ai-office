// The S3-compatible server the Backups tests run against (Backups PRD, §7):
// Versity's S3 Gateway over a folder, in a container, which checks each
// request's signature as any such service does. One is started per test
// file, with a new bucket for each test.
//
// Without Docker (the Sandcastle sandbox, for one) the tests are skipped
// with the reason. In CI (`CI` set) a missing Docker fails them instead,
// as the Postgres harness does.
import { createHash } from "node:crypto";

import { postgresTest } from "@ai-office/db/testing";
import { checkDocker } from "@ai-office/db/testing/docker";
import type { BackupS3, BackupS3Credentials } from "@ai-office/shared";
import { GenericContainer, Wait } from "testcontainers";

import { signedHeaders } from "./s3.ts";

export const s3ServerImage =
  "versity/versitygw:v1.12.0@sha256:6c597c8e9f7aa4ea25ebc1c414349949d1b385a08eac84705e1ec2a876bb8158";

/** The one account the server takes. */
export const s3ServerCredentials: BackupS3Credentials = {
  accessKeyId: "ai-office-backups",
  secretAccessKey: "s3-server-correct-horse-battery",
};

/** A bucket on the server, and a way to ask it anything. */
export interface S3TestBucket {
  readonly s3: BackupS3;
  readonly credentials: BackupS3Credentials;
  /** Sends a signed request for a key (or the bucket) of its own. */
  request(
    method: string,
    key: string,
    options?: {
      readonly query?: Readonly<Record<string, string>>;
      readonly body?: string;
    },
  ): Promise<Response>;
}

async function startServer(): Promise<{
  endpoint: string;
  stop: () => Promise<void>;
}> {
  const container = await new GenericContainer(s3ServerImage)
    .withCommand([
      "--access",
      s3ServerCredentials.accessKeyId,
      "--secret",
      s3ServerCredentials.secretAccessKey,
      "--region",
      "eu-west-2",
      "--health",
      "/health",
      "posix",
      "/data",
    ])
    .withTmpFs({ "/data": "rw" })
    .withExposedPorts(7070)
    .withWaitStrategy(Wait.forHttp("/health", 7070))
    .start();
  return {
    endpoint: `http://${container.getHost()}:${String(container.getMappedPort(7070))}`,
    stop: async () => {
      await container.stop();
    },
  };
}

let buckets = 0;

async function newBucket(endpoint: string): Promise<S3TestBucket> {
  buckets += 1;
  const s3: BackupS3 = {
    endpoint,
    region: "eu-west-2",
    bucket: `backups-${String(buckets)}`,
    folder: "office/daily",
  };
  const request: S3TestBucket["request"] = (
    method,
    key,
    { query = {}, body } = {},
  ) => {
    const path = `/${s3.bucket}${key === "" ? "" : `/${key}`}`;
    const search = new URLSearchParams(query).toString();
    return fetch(`${endpoint}${path}${search === "" ? "" : `?${search}`}`, {
      method,
      headers: signedHeaders({
        method,
        host: new URL(endpoint).host,
        path,
        query,
        bodyHash: createHash("sha256")
          .update(body ?? "")
          .digest("hex"),
        region: s3.region,
        credentials: s3ServerCredentials,
        at: new Date(),
      }),
      ...(body === undefined ? {} : { body }),
    });
  };
  const made = await request("PUT", "", {
    body: `<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><LocationConstraint>${s3.region}</LocationConstraint></CreateBucketConfiguration>`,
  });
  if (!made.ok) {
    throw new Error(`The bucket was not made: ${await made.text()}`);
  }
  return { s3, credentials: s3ServerCredentials, request };
}

/**
 * `postgresTest` with a `bucket` fixture too: a new, empty bucket on a
 * real S3-compatible server for each test that asks for one.
 */
export const s3Test = postgresTest
  .extend(
    "s3Server",
    { scope: "file" },
    // Vitest reads a fixture's dependencies from its destructuring pattern,
    // so a fixture that depends on nothing must destructure nothing.
    // eslint-disable-next-line no-empty-pattern
    async ({}, { onCleanup }): Promise<{ endpoint: string } | string> => {
      const docker = await checkDocker();
      if (!docker.available) {
        if (process.env["CI"]) {
          throw new Error(
            `${docker.reason}. CI must run the Backups tests against an S3-compatible server, so they fail here instead of skipping.`,
          );
        }
        const message = `${docker.reason}, so the Backups tests against an S3-compatible server are skipped. They run in CI and on the host.`;
        console.warn(message);
        return message;
      }
      const { endpoint, stop } = await startServer();
      onCleanup(stop);
      return { endpoint };
    },
  )
  .extend("bucket", async ({ s3Server, skip }): Promise<S3TestBucket> => {
    if (typeof s3Server === "string") {
      return skip(s3Server);
    }
    return newBucket(s3Server.endpoint);
  });
