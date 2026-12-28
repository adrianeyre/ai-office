import { createVerify, generateKeyPairSync } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

import { GitHubError } from "./errors.ts";
import { grants, type FakeGitHub, type FakeTokenScope } from "./fake.ts";
import type {
  CheckRun,
  WorkflowJob,
  Commit,
  InlineReviewComment,
  Issue,
  IssueComment,
  IssueVersion,
  LabelEvent,
  PullRequest,
  PullRequestFile,
  Release,
  Repository,
  Review,
  ReviewComment,
  SecurityAlert,
  WorkflowRun,
  TokenPermissions,
} from "./types.ts";
import { appPermissions, securityAlertPermissions } from "./types.ts";

// The fake GitHub served over HTTP, as the part of GitHub's REST API that
// AI Office calls. The real App client can then be run against it: the
// contract suite does, and so do the end-to-end tests, by pointing the
// server's GITHUB_API_URL here. Like GitHub, it accepts only JWTs signed
// with the App's key for the App's own endpoints, and only unexpired
// installation tokens for a repository they cover.

export interface FakeGitHubServer {
  /** The API's base URL, such as `http://127.0.0.1:41234`. */
  readonly url: string;
  /** Every installation token minted, in order (what it was minted for). */
  readonly mintedTokens: readonly {
    readonly installationId: number;
    readonly repositories?: readonly string[];
    readonly permissions?: TokenPermissions;
  }[];
  close(): Promise<void>;
}

/** An RSA key pair for a fake App: the private key signs, the fake checks. */
export function createAppKeys(): { privateKey: string; publicKey: string } {
  return generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const user = (login: string) => ({ login, type: "User" });

const restRepository = (repository: Repository) => ({
  id: repository.id,
  name: repository.name,
  full_name: repository.fullName,
  owner: user(repository.owner),
  private: repository.private,
  html_url: repository.htmlUrl,
  default_branch: repository.defaultBranch,
});

const restIssueFrom = (appId: string) => (issue: Issue) => ({
  number: issue.number,
  title: issue.title,
  body: issue.body,
  state: issue.state,
  labels: issue.labels.map((name) => ({ name })),
  user: user(issue.author),
  html_url: issue.htmlUrl,
  created_at: issue.createdAt,
  updated_at: issue.updatedAt,
  performed_via_github_app: issue.byApp === true ? { id: Number(appId) } : null,
  ...(issue.htmlUrl.includes("/pull/") ? { pull_request: {} } : {}),
});

const restDependencyAlert = (alert: SecurityAlert) => ({
  number: alert.number,
  state: "open",
  html_url: alert.htmlUrl,
  dependency: { package: alert.package, manifest_path: alert.path },
  security_advisory: { summary: alert.summary, severity: alert.severity },
  security_vulnerability: {
    package: alert.package,
    severity: alert.severity,
    first_patched_version:
      alert.fixedVersion === null ? null : { identifier: alert.fixedVersion },
  },
});

const restCodeScanningAlert = (alert: SecurityAlert) => ({
  number: alert.number,
  state: "open",
  html_url: alert.htmlUrl,
  rule: {
    id: alert.rule,
    severity: "warning",
    security_severity_level: alert.severity,
    description: alert.summary,
  },
  most_recent_instance: {
    location: { path: alert.path, start_line: alert.line },
    message: { text: alert.summary },
  },
});

const restPullRequest = (pull: PullRequest, mergedAt?: string) => ({
  number: pull.number,
  title: pull.title,
  body: pull.body,
  state: pull.state,
  merged: pull.merged,
  merged_at: pull.merged ? (mergedAt ?? new Date(0).toISOString()) : null,
  updated_at: mergedAt ?? new Date(0).toISOString(),
  merge_commit_sha: pull.mergeSha ?? null,
  draft: pull.draft,
  user: user(pull.author),
  head: { ref: pull.head.name, sha: pull.head.sha },
  base: { ref: pull.base, sha: pull.baseSha },
  html_url: pull.htmlUrl,
});

const restWorkflowRun = (run: WorkflowRun) => ({
  id: run.id,
  display_title: run.title,
  status: run.status,
  conclusion: run.conclusion,
  created_at: run.createdAt,
  html_url: run.htmlUrl,
});

const restComment = (comment: IssueComment) => ({
  id: comment.id,
  node_id: comment.nodeId,
  body: comment.body,
  user: user(comment.author),
  created_at: comment.createdAt,
  updated_at: comment.updatedAt,
  html_url: comment.htmlUrl,
});

const restReviewComment = (comment: InlineReviewComment) => ({
  id: comment.id,
  node_id: comment.nodeId,
  pull_request_review_id: comment.reviewId,
  path: comment.path,
  line: comment.line,
  original_line: comment.line,
  body: comment.body,
  user: user(comment.author),
  created_at: comment.createdAt,
  updated_at: comment.updatedAt,
  html_url: comment.htmlUrl,
});

const restLabelEvent = (event: LabelEvent, id: number) => ({
  id,
  event: event.action,
  label: { name: event.label },
  actor: user(event.actor),
  created_at: event.createdAt,
});

const restReview = (review: Review) => ({
  id: review.id,
  node_id: review.nodeId,
  body: review.body,
  state: review.state,
  user: user(review.author),
  submitted_at: review.submittedAt,
  commit_id: review.commitSha,
  html_url: review.htmlUrl,
});

const restPullRequestFile = (file: PullRequestFile) => ({
  filename: file.path,
  status: file.status,
  ...(file.previousPath === undefined
    ? {}
    : { previous_filename: file.previousPath }),
  ...(file.patch === null ? {} : { patch: file.patch }),
  ...(file.additions === undefined ? {} : { additions: file.additions }),
  ...(file.deletions === undefined ? {} : { deletions: file.deletions }),
});

/** A review's inline comments, as GitHub takes them. */
const reviewComments = (value: unknown): ReviewComment[] => {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new HttpError(422, "Invalid request: comments is not an array");
  }
  return value.map((comment: unknown) => {
    const { path, line, body } = (comment ?? {}) as Body;
    if (
      typeof path !== "string" ||
      typeof line !== "number" ||
      typeof body !== "string"
    ) {
      throw new HttpError(
        422,
        "Invalid request: a comment needs a path, a line and a body",
      );
    }
    return { path, line, body };
  });
};

/** A commit as GitHub's compare lists it: Git's view, and GitHub's. */
const restCommit = (commit: Commit, parents: readonly string[] = []) => ({
  sha: commit.sha,
  html_url: commit.htmlUrl,
  commit: {
    message: commit.message,
    author: { name: commit.author, email: "", date: commit.authoredAt },
    committer: { name: commit.author, email: "", date: commit.authoredAt },
  },
  author: null,
  parents: parents.map((sha) => ({ sha })),
});

const restJob = (job: WorkflowJob) => ({
  id: job.id,
  run_id: job.runId,
  run_attempt: job.attempt,
  name: job.name,
  status: job.conclusion === null ? "in_progress" : "completed",
  conclusion: job.conclusion,
  started_at: job.startedAt,
  completed_at: job.completedAt,
  steps: job.steps.map((step, index) => ({
    name: step.name,
    number: index + 1,
    status: "completed",
    conclusion: step.conclusion,
    completed_at: step.completedAt,
  })),
});

const restCheckRun = (run: CheckRun) => ({
  id: run.id,
  name: run.name,
  status: run.status,
  conclusion: run.conclusion,
  head_sha: run.headSha,
  html_url: run.htmlUrl,
  details_url: null,
  app: run.app === undefined ? null : { slug: run.app },
});

const restRelease = (release: Release) => ({
  tag_name: release.tag,
  name: release.name,
  body: release.body,
  html_url: release.htmlUrl,
  draft: false,
  prerelease: false,
});

/**
 * One page of `items`, as GitHub pages a list: the `Link` header names the
 * next page while there is one.
 */
const page = <Item>(
  request: IncomingMessage,
  query: URLSearchParams,
  items: readonly Item[],
): { items: readonly Item[]; headers: Record<string, string> } => {
  const size = Math.min(100, Number(query.get("per_page") ?? 30));
  const number = Math.max(1, Number(query.get("page") ?? 1));
  const next = new URL(
    request.url ?? "/",
    `http://${request.headers.host ?? "fake.github"}`,
  );
  next.searchParams.set("page", String(number + 1));
  return {
    items: items.slice((number - 1) * size, number * size),
    headers:
      number * size < items.length
        ? { link: `<${next.href}>; rel="next"` }
        : {},
  };
};

const readBody = async (request: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text === "" ? {} : (JSON.parse(text) as unknown);
};

type Body = Record<string, unknown>;

const text = (body: Body, key: string): string | undefined =>
  typeof body[key] === "string" ? body[key] : undefined;

/** Serves `fake` on a free loopback port as the App `appId` would see GitHub. */
export async function serveFakeGitHub(
  fake: FakeGitHub,
  options: {
    readonly appId: string;
    /** The App's public key, to check its JWTs. */
    readonly publicKey: string;
    readonly now?: () => Date;
    /**
     * Access tokens it also takes, as GitHub takes a personal access
     * token: each its user's, reaching the repositories listed, with the
     * permissions given (every one an App may have, unless it says).
     */
    readonly accessTokens?: Readonly<
      Record<
        string,
        {
          readonly login: string;
          readonly repositories: readonly string[];
          readonly permissions?: TokenPermissions;
        }
      >
    >;
  },
): Promise<FakeGitHubServer> {
  const now = options.now ?? (() => new Date());
  const mintedTokens: {
    installationId: number;
    repositories?: readonly string[];
    permissions?: TokenPermissions;
  }[] = [];

  const authorization = (request: IncomingMessage): string => {
    const header = request.headers.authorization ?? "";
    const [, credential = ""] = /^(?:Bearer|token) (.+)$/i.exec(header) ?? [];
    if (credential === "") {
      throw new HttpError(401, "Requires authentication");
    }
    return credential;
  };

  const requireApp = (request: IncomingMessage): void => {
    const [header, payload, signature, ...rest] =
      authorization(request).split(".");
    const valid =
      header !== undefined &&
      payload !== undefined &&
      signature !== undefined &&
      rest.length === 0 &&
      createVerify("RSA-SHA256")
        .update(`${header}.${payload}`)
        .verify(options.publicKey, Buffer.from(signature, "base64url"));
    if (!valid) {
      throw new HttpError(401, "A JSON web token could not be decoded");
    }
    const claims = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as { iss?: unknown; exp?: unknown; iat?: unknown };
    const seconds = now().getTime() / 1000;
    if (
      String(claims.iss) !== options.appId ||
      typeof claims.exp !== "number" ||
      typeof claims.iat !== "number" ||
      claims.exp <= seconds ||
      claims.iat > seconds + 60 ||
      claims.exp - claims.iat > 600
    ) {
      throw new HttpError(
        401,
        "'Expiration time' claim ('exp') is too far in the future, or the token is not for this App",
      );
    }
  };

  const restIssue = restIssueFrom(options.appId);

  const requireToken = (request: IncomingMessage): FakeTokenScope => {
    const scope = fake.tokenScope(authorization(request));
    if (scope === undefined) {
      throw new HttpError(401, "Bad credentials");
    }
    return scope;
  };

  const requireRepository = (
    request: IncomingMessage,
    fullName: string,
    permission: string,
    level: "read" | "write" = request.method === "GET" ? "read" : "write",
  ): void => {
    const access = options.accessTokens?.[authorization(request)];
    if (access !== undefined) {
      if (
        !access.repositories.some(
          (each) => each.toLowerCase() === fullName.toLowerCase(),
        )
      ) {
        throw new HttpError(404, "Not Found");
      }
      if (!grants(access.permissions ?? appPermissions, permission, level)) {
        throw new HttpError(
          403,
          "Resource not accessible by personal access token",
        );
      }
      return;
    }
    const scope = requireToken(request);
    const covered =
      fake.installationOf(fullName) === scope.installationId &&
      (scope.repositories === undefined ||
        scope.repositories.includes(fullName.toLowerCase()));
    // GitHub hides what a token cannot reach.
    if (!covered) {
      throw new HttpError(404, "Not Found");
    }
    // Each call needs its permission: to read it for a GET (or a GraphQL
    // query), to write it otherwise. A token minted with no permissions
    // has all its installation was granted.
    if (
      !grants(
        scope.permissions ?? fake.installationPermissions(scope.installationId),
        permission,
        level,
      )
    ) {
      throw new HttpError(403, "Resource not accessible by integration");
    }
  };

  type Handler = (context: {
    readonly request: IncomingMessage;
    readonly params: readonly string[];
    readonly query: URLSearchParams;
    readonly body: Body;
  }) => Promise<{
    status?: number;
    body?: unknown;
    headers?: Record<string, string>;
  }>;

  const routes: [string, RegExp, Handler][] = [];
  const route = (method: string, pattern: string, handler: Handler): void => {
    const source = pattern
      .replaceAll(/:rest\b/g, "(.+)")
      .replaceAll(/:\w+/g, "([^/]+)");
    routes.push([method, new RegExp(`^${source}$`), handler]);
  };
  /**
   * A route on one repository, with the token checked for it and for the
   * permission GitHub requires for the call (`issues`, `contents`, …).
   */
  const repoRoute = (
    method: string,
    pattern: string,
    permission: string,
    handler: (context: {
      readonly request: IncomingMessage;
      readonly repo: ReturnType<FakeGitHub["repository"]>;
      readonly params: readonly string[];
      readonly query: URLSearchParams;
      readonly body: Body;
    }) => ReturnType<Handler>,
  ): void => {
    route(method, `/repos/:owner/:repo${pattern}`, async (context) => {
      const [owner = "", name = "", ...params] = context.params;
      const fullName = `${owner}/${name}`;
      requireRepository(context.request, fullName, permission);
      return handler({ ...context, repo: fake.repository(fullName), params });
    });
  };
  const number = (value: string | undefined): number => Number(value);

  /** The access token the request carries, or a 401. */
  const requireAccessToken = (request: IncomingMessage) => {
    const access = options.accessTokens?.[authorization(request)];
    if (access === undefined) {
      throw new HttpError(401, "Bad credentials");
    }
    return access;
  };
  route("GET", "/user", ({ request }) => {
    const { login } = requireAccessToken(request);
    return Promise.resolve({ body: { id: login.length, login } });
  });
  route("GET", "/user/repos", async ({ request }) => {
    const { repositories } = requireAccessToken(request);
    return {
      body: await Promise.all(
        repositories.map(async (fullName) =>
          restRepository(await fake.repository(fullName).get()),
        ),
      ),
    };
  });
  route("GET", "/app/installations", async ({ request }) => {
    requireApp(request);
    return {
      body: (await fake.installations()).map((installation) => ({
        id: installation.id,
        account: user(installation.account),
        repository_selection: installation.repositorySelection,
        html_url: installation.htmlUrl,
      })),
    };
  });
  route("GET", "/repos/:owner/:repo/installation", ({ request, params }) => {
    requireApp(request);
    const id = fake.installationOf(params.join("/"));
    if (id === undefined) {
      throw new HttpError(404, "Not Found");
    }
    return Promise.resolve({
      body: { id, permissions: fake.installationPermissions(id) },
    });
  });
  route(
    "POST",
    "/app/installations/:id/access_tokens",
    ({ request, params, body }) => {
      requireApp(request);
      const installationId = number(params[0]);
      const repositories = Array.isArray(body["repositories"])
        ? (body["repositories"] as string[])
        : undefined;
      const permissions =
        typeof body["permissions"] === "object" && body["permissions"] !== null
          ? (body["permissions"] as TokenPermissions)
          : undefined;
      const token = fake.mintToken(installationId, repositories, permissions);
      mintedTokens.push({
        installationId,
        ...(repositories === undefined ? {} : { repositories }),
        ...(permissions === undefined ? {} : { permissions }),
      });
      return Promise.resolve({
        status: 201,
        body: { token: token.token, expires_at: token.expiresAt.toISOString() },
      });
    },
  );
  route("DELETE", "/installation/token", ({ request }) => {
    requireToken(request);
    fake.revokeToken(authorization(request));
    return Promise.resolve({ status: 204 });
  });
  route("GET", "/installation/repositories", ({ request }) => {
    const scope = requireToken(request);
    const repositories = fake
      .installationRepositories(scope.installationId)
      .filter(
        (repository) =>
          scope.repositories === undefined ||
          scope.repositories.includes(repository.fullName.toLowerCase()),
      );
    return Promise.resolve({
      body: {
        total_count: repositories.length,
        repositories: repositories.map(restRepository),
      },
    });
  });

  repoRoute("GET", "", "metadata", async ({ repo }) => ({
    body: restRepository(await repo.get()),
  }));

  repoRoute("POST", "/issues", "issues", async ({ repo, body }) => ({
    status: 201,
    body: restIssue(
      await repo.createIssue({
        title: text(body, "title") ?? "",
        ...(text(body, "body") === undefined
          ? {}
          : { body: text(body, "body") ?? "" }),
        ...(Array.isArray(body["labels"])
          ? { labels: body["labels"] as string[] }
          : {}),
      }),
    ),
  }));
  repoRoute("GET", "/issues", "issues", async ({ repo, query }) => {
    const labels = query.get("labels");
    const state = query.get("state");
    const since = query.get("since");
    return {
      body: (
        await repo.listIssues({
          ...(since === null ? {} : { since }),
          ...(labels === null ? {} : { labels: labels.split(",") }),
          ...(state === "open" || state === "closed" || state === "all"
            ? { state }
            : {}),
        })
      ).map(restIssue),
    };
  });
  repoRoute("GET", "/issues/:number", "issues", async ({ repo, params }) => ({
    body: restIssue(await repo.getIssue(number(params[0]))),
  }));
  repoRoute(
    "PATCH",
    "/issues/:number",
    "issues",
    async ({ repo, params, body }) => {
      if (text(body, "state") !== "closed") {
        throw new HttpError(422, "The fake only closes issues");
      }
      return { body: restIssue(await repo.closeIssue(number(params[0]))) };
    },
  );

  repoRoute(
    "GET",
    "/dependabot/alerts",
    securityAlertPermissions.dependency,
    async ({ repo }) => {
      const read = await repo.securityAlerts("dependency");
      if (read.status !== "read") {
        throw new HttpError(
          403,
          "Dependabot alerts are disabled for this repository.",
        );
      }
      return { body: read.alerts.map(restDependencyAlert) };
    },
  );
  repoRoute(
    "GET",
    "/code-scanning/alerts",
    securityAlertPermissions.code_scanning,
    async ({ repo }) => {
      const read = await repo.securityAlerts("code_scanning");
      if (read.status !== "read") {
        throw new HttpError(404, "no analysis found");
      }
      return { body: read.alerts.map(restCodeScanningAlert) };
    },
  );

  const hasLabel = (fullName: string, name: string): boolean =>
    fake
      .labels(fullName)
      .some((label) => label.name.toLowerCase() === name.toLowerCase());
  repoRoute("POST", "/labels", "issues", async ({ repo, body }) => {
    const name = text(body, "name") ?? "";
    if (hasLabel(repo.fullName, name)) {
      throw new HttpError(422, "Validation Failed: already_exists");
    }
    const description = text(body, "description");
    await repo.ensureLabel({
      name,
      color: text(body, "color") ?? "",
      ...(description === undefined ? {} : { description }),
    });
    return { status: 201, body: { name } };
  });
  repoRoute("GET", "/labels/:name", "issues", ({ repo, params }) => {
    const name = params[0] ?? "";
    if (!hasLabel(repo.fullName, name)) {
      throw new HttpError(404, "Not Found");
    }
    return Promise.resolve({ body: { name } });
  });
  repoRoute(
    "PATCH",
    "/labels/:name",
    "issues",
    async ({ repo, params, body }) => {
      const name = text(body, "new_name") ?? params[0] ?? "";
      const color = text(body, "color");
      const description = text(body, "description");
      if (
        !(await repo.renameLabel(params[0] ?? "", {
          name,
          ...(color === undefined ? {} : { color }),
          ...(description === undefined ? {} : { description }),
        }))
      ) {
        throw new HttpError(404, "Not Found");
      }
      return { body: { name } };
    },
  );
  repoRoute(
    "POST",
    "/issues/:number/labels",
    "issues",
    async ({ repo, params, body }) => ({
      body: (
        await repo.addLabels(
          number(params[0]),
          Array.isArray(body["labels"]) ? (body["labels"] as string[]) : [],
        )
      ).map((name) => ({ name })),
    }),
  );
  repoRoute(
    "DELETE",
    "/issues/:number/labels/:name",
    "issues",
    async ({ repo, params }) => {
      const issue = await repo.getIssue(number(params[0]));
      const label = params[1] ?? "";
      if (
        !issue.labels.some((name) => name.toLowerCase() === label.toLowerCase())
      ) {
        throw new HttpError(404, "Label does not exist");
      }
      await repo.removeLabel(issue.number, label);
      const after = await repo.getIssue(issue.number);
      return { body: after.labels.map((name) => ({ name })) };
    },
  );

  /**
   * GraphQL by a comment's node id (Owner Comments, ADR 0022): its text and
   * edits, or a reaction to it. Like GitHub, an id the token cannot reach
   * is not found.
   */
  const commentNode = async (
    request: IncomingMessage,
    query: string,
    variables: Record<string, unknown>,
  ): Promise<{ status?: number; body?: unknown }> => {
    const nodeId = String(variables["id"]);
    const fullName = fake.repositoryOfNode(nodeId);
    const mutation = query.includes("addReaction");
    const notFound = {
      body: {
        data: mutation ? { addReaction: null } : { node: null },
        errors: [
          {
            type: "NOT_FOUND",
            message: `Could not resolve to a node with the global id of '${nodeId}'`,
          },
        ],
      },
    };
    if (fullName === undefined) {
      return notFound;
    }
    try {
      requireRepository(
        request,
        fullName,
        nodeId.startsWith("IC_") ? "issues" : "pull_requests",
        mutation ? "write" : "read",
      );
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) {
        return notFound;
      }
      throw error;
    }
    const repo = fake.repository(fullName);
    if (mutation) {
      if (variables["content"] !== "EYES") {
        throw new HttpError(422, "Unknown reaction content");
      }
      await repo.react(nodeId, "eyes");
      return {
        body: { data: { addReaction: { reaction: { content: "EYES" } } } },
      };
    }
    const history = fake.commentHistory(fullName, nodeId);
    const edits = history.versions.length > 1 ? history.versions : [];
    return {
      body: {
        data: {
          node: {
            body: history.body,
            includesCreatedEdit: edits.length > 0,
            userContentEdits: {
              totalCount: edits.length,
              nodes: edits.map((version) => ({
                editedAt: version.at,
                deletedAt: version.body === null ? version.at : null,
                diff: version.body,
              })),
            },
          },
        },
      },
    };
  };

  // GraphQL: the query AI Office makes for an issue's versions (pen-test
  // finding P1-5). GitHub keeps a title's changes as renamed events, and a
  // body's as edits, the first of them the body as opened. And those by a
  // comment's node id (`commentNode`).
  route("POST", "/graphql", async ({ request, body }) => {
    const variables = (body["variables"] ?? {}) as Record<string, unknown>;
    const query = text(body, "query") ?? "";
    if (query.includes("node(id:") || query.includes("addReaction")) {
      return commentNode(request, query, variables);
    }
    const fullName = `${String(variables["owner"])}/${String(variables["name"])}`;
    requireRepository(request, fullName, "issues", "read");
    const versions = await fake
      .repository(fullName)
      .issueVersions(Number(variables["number"]));
    const [first] = versions;
    const current = versions.at(-1);
    if (first === undefined || current === undefined) {
      throw new HttpError(404, "Not Found");
    }
    const changes = versions.slice(1).map((version, index) => ({
      version,
      before: versions[index] ?? first,
    }));
    const edits = changes.filter(
      ({ version, before }) => version.body !== before.body,
    );
    const asEdit = (version: IssueVersion) => ({
      editedAt: version.at,
      deletedAt: version.body === null ? version.at : null,
      diff: version.body,
      editor: { login: version.author },
    });
    const renames = changes
      .filter(({ version, before }) => version.title !== before.title)
      .map(({ version, before }) => ({
        createdAt: version.at,
        previousTitle: before.title,
        currentTitle: version.title,
        actor: { login: version.author },
      }));
    return {
      body: {
        data: {
          repository: {
            issue: {
              title: current.title,
              body: current.body,
              createdAt: first.at,
              viewerDidAuthor: first.byApp,
              author: { login: first.author },
              includesCreatedEdit: edits.length > 0,
              userContentEdits: {
                totalCount: edits.length === 0 ? 0 : edits.length + 1,
                nodes:
                  edits.length === 0
                    ? []
                    : [
                        asEdit(first),
                        ...edits.map(({ version }) => asEdit(version)),
                      ],
              },
              titles: { totalCount: renames.length, nodes: renames },
            },
          },
        },
      },
    };
  });

  // GitHub lists every kind of issue event here; the fake has only these.
  repoRoute(
    "GET",
    "/issues/:number/events",
    "issues",
    async ({ repo, params }) => ({
      body: (await repo.labelEvents(number(params[0]))).map(restLabelEvent),
    }),
  );

  repoRoute(
    "POST",
    "/issues/:number/comments",
    "issues",
    async ({ repo, params, body }) => ({
      status: 201,
      body: restComment(
        await repo.createComment(number(params[0]), text(body, "body") ?? ""),
      ),
    }),
  );
  repoRoute(
    "GET",
    "/issues/:number/comments",
    "issues",
    async ({ repo, params, query }) => ({
      body: (
        await repo.listComments(number(params[0]), {
          ...(query.get("since") === null
            ? {}
            : { since: query.get("since") ?? "" }),
        })
      ).map(restComment),
    }),
  );
  repoRoute(
    "PATCH",
    "/issues/comments/:id",
    "issues",
    async ({ repo, params, body }) => ({
      body: restComment(
        await repo.updateComment(number(params[0]), text(body, "body") ?? ""),
      ),
    }),
  );

  // A protected branch's required checks come as its protection's, and
  // again as a ruleset's rule: the App reads both, as GitHub has both.
  repoRoute(
    "GET",
    "/branches/:branch",
    "contents",
    async ({ repo, params }) => {
      const branch = await repo.getBranch(params[0] ?? "");
      if (branch === undefined) {
        throw new HttpError(404, "Branch not found");
      }
      const required = await repo.requiredChecks(branch.name);
      return {
        body: {
          name: branch.name,
          commit: { sha: branch.sha },
          protected: required.length > 0,
          // As GitHub has it for every branch, protected or not.
          protection: {
            enabled: required.length > 0,
            required_status_checks: {
              enforcement_level: required.length > 0 ? "non_admins" : "off",
              contexts: required,
              checks: required.map((context) => ({ context, app_id: null })),
            },
          },
        },
      };
    },
  );
  repoRoute(
    "GET",
    "/rules/branches/:branch",
    "metadata",
    async ({ repo, params }) => {
      const required = await repo.requiredChecks(params[0] ?? "");
      return {
        body:
          required.length === 0
            ? []
            : [
                {
                  type: "required_status_checks",
                  parameters: {
                    strict_required_status_checks_policy: false,
                    required_status_checks: required.map((context) => ({
                      context,
                    })),
                  },
                },
              ],
      };
    },
  );
  repoRoute("POST", "/git/refs", "contents", async ({ repo, body }) => {
    const ref = text(body, "ref") ?? "";
    if (ref.startsWith("refs/tags/")) {
      const tag = await repo.createTag(
        ref.slice("refs/tags/".length),
        text(body, "sha") ?? "",
      );
      return { status: 201, body: { ref, object: { sha: tag.sha } } };
    }
    if (!ref.startsWith("refs/heads/")) {
      throw new HttpError(422, "The fake only creates branches and tags");
    }
    const branch = await repo.createBranch(
      ref.slice("refs/heads/".length),
      text(body, "sha") ?? "",
    );
    return { status: 201, body: { ref, object: { sha: branch.sha } } };
  });
  repoRoute(
    "DELETE",
    "/git/refs/:rest",
    "contents",
    async ({ repo, params }) => {
      const ref = params[0] ?? "";
      if (!ref.startsWith("heads/")) {
        throw new HttpError(422, "The fake only deletes branches");
      }
      await repo.deleteBranch(ref.slice("heads/".length));
      return { status: 204 };
    },
  );

  repoRoute("POST", "/pulls", "pull_requests", async ({ repo, body }) => ({
    status: 201,
    body: restPullRequest(
      await repo.createPullRequest({
        title: text(body, "title") ?? "",
        body: text(body, "body") ?? "",
        head: text(body, "head") ?? "",
        base: text(body, "base") ?? "",
        ...(typeof body["draft"] === "boolean" ? { draft: body["draft"] } : {}),
      }),
    ),
  }));
  repoRoute(
    "GET",
    "/pulls",
    "pull_requests",
    async ({ request, repo, query }) => {
      const state = query.get("state");
      // `owner:branch`, as GitHub takes it.
      const head = query.get("head")?.split(":").slice(1).join(":");
      const pulls = await repo.listPullRequests({
        ...(state === "open" || state === "closed" || state === "all"
          ? { state }
          : {}),
        ...(head === undefined ? {} : { head }),
      });
      if (query.get("direction") === "asc") {
        pulls.reverse();
      }
      const mergedAt = new Map(
        (await repo.pullRequestsMergedSince(new Date(0))).map((pull) => [
          pull.number,
          pull.mergedAt,
        ]),
      );
      if (query.get("sort") === "updated") {
        const updated = ({ number: at }: PullRequest) => mergedAt.get(at) ?? "";
        pulls.sort((a, b) => updated(b).localeCompare(updated(a)));
      }
      const { items, headers } = page(request, query, pulls);
      return {
        headers,
        body: items.map((pull) =>
          restPullRequest(pull, mergedAt.get(pull.number)),
        ),
      };
    },
  );
  repoRoute("GET", "/tags", "contents", async ({ request, repo, query }) => {
    const { items, headers } = page(request, query, await repo.listTags());
    return {
      headers,
      body: items.map(({ name, sha }) => ({ name, commit: { sha } })),
    };
  });
  repoRoute("GET", "/git/ref/:rest", "contents", async ({ repo, params }) => {
    const ref = params[0] ?? "";
    if (!ref.startsWith("tags/")) {
      throw new HttpError(422, "The fake only reads tags");
    }
    const tag = await repo.getTag(ref.slice("tags/".length));
    if (tag === undefined) {
      throw new HttpError(404, "Not Found");
    }
    return {
      body: {
        ref: `refs/tags/${tag.name}`,
        object: { type: "commit", sha: tag.sha },
      },
    };
  });
  repoRoute(
    "GET",
    "/releases/tags/:rest",
    "contents",
    async ({ repo, params }) => {
      const release = await repo.getRelease(params[0] ?? "");
      if (release === undefined) {
        throw new HttpError(404, "Not Found");
      }
      return { body: restRelease(release) };
    },
  );
  repoRoute("POST", "/releases", "contents", async ({ repo, body }) => {
    const tag = text(body, "tag_name") ?? "";
    return {
      status: 201,
      body: restRelease(
        await repo.createRelease({
          tag,
          name: text(body, "name") ?? tag,
          body: text(body, "body") ?? "",
          sha: text(body, "target_commitish") ?? "",
        }),
      ),
    };
  });
  repoRoute(
    "GET",
    "/commits/:ref/statuses",
    "statuses",
    ({ request, repo, params, query }) => {
      const { items, headers } = page(
        request,
        query,
        fake.statuses(repo.fullName, params[0] ?? ""),
      );
      return Promise.resolve({
        headers,
        body: items.map(({ context, state, url }) => ({
          context,
          state,
          target_url: url,
        })),
      });
    },
  );
  repoRoute(
    "GET",
    "/pulls/:number",
    "pull_requests",
    async ({ repo, params }) => {
      const pullRequest = number(params[0]);
      const merger = fake.mergerOf(repo.fullName, pullRequest);
      return {
        body: {
          ...restPullRequest(await repo.getPullRequest(pullRequest)),
          merged_by: merger === null ? null : user(merger),
        },
      };
    },
  );
  repoRoute(
    "PATCH",
    "/pulls/:number",
    "pull_requests",
    async ({ repo, params, body }) => {
      const title = text(body, "title");
      const changed = text(body, "body");
      if (body["state"] === "closed") {
        return {
          body: restPullRequest(await repo.closePullRequest(number(params[0]))),
        };
      }
      return {
        body: restPullRequest(
          await repo.updatePullRequest(number(params[0]), {
            ...(title === undefined ? {} : { title }),
            ...(changed === undefined ? {} : { body: changed }),
          }),
        ),
      };
    },
  );
  repoRoute(
    "GET",
    "/pulls/:number/files",
    "pull_requests",
    async ({ repo, params }) => ({
      body: (await repo.listPullRequestFiles(number(params[0]))).map(
        restPullRequestFile,
      ),
    }),
  );
  // The commits come a page at a time, oldest first, as GitHub pages them;
  // the files, from base to head, on every page.
  repoRoute(
    "GET",
    "/compare/:basehead",
    "contents",
    async ({ repo, params, query }) => {
      const [base = "", head = ""] = (params[0] ?? "").split("...");
      const comparison = fake.compare(repo.fullName, base, head);
      const commitSha = async (ref: string): Promise<string> =>
        (await repo.getBranch(ref))?.sha ?? ref;
      const perPage = Math.min(250, Number(query.get("per_page") ?? 250));
      const page = Math.max(1, Number(query.get("page") ?? 1));
      const commits = comparison.commits.slice(
        (page - 1) * perPage,
        page * perPage,
      );
      return {
        body: {
          status:
            comparison.aheadBy === 0
              ? comparison.behindBy === 0
                ? "identical"
                : "behind"
              : comparison.behindBy === 0
                ? "ahead"
                : "diverged",
          ahead_by: comparison.aheadBy,
          behind_by: comparison.behindBy,
          total_commits: comparison.aheadBy,
          merge_base_commit: restCommit(comparison.mergeBase),
          commits: commits.map((commit) =>
            restCommit(commit, fake.parentsOf(repo.fullName, commit.sha)),
          ),
          files: (
            await repo.compareCommits(
              await commitSha(base),
              await commitSha(head),
            )
          ).map((file) => ({
            filename: file.path,
            status: file.status,
            additions: file.additions,
            deletions: file.deletions,
            changes: file.additions + file.deletions,
            ...(file.patch === null ? {} : { patch: file.patch }),
          })),
        },
      };
    },
  );
  // GitHub lists every ref that starts with the one asked for.
  repoRoute(
    "GET",
    "/git/matching-refs/:rest",
    "contents",
    async ({ repo, params }) => {
      const ref = params[0] ?? "";
      if (!ref.startsWith("heads/")) {
        throw new HttpError(422, "The fake only lists branches");
      }
      if (await repo.isEmpty()) {
        throw new HttpError(409, "Git Repository is empty.");
      }
      return {
        body: (await repo.listBranches(ref.slice("heads/".length))).map(
          (branch) => ({
            ref: `refs/heads/${branch.name}`,
            url: "",
            object: { sha: branch.sha, type: "commit", url: "" },
          }),
        ),
      };
    },
  );
  repoRoute(
    "GET",
    "/git/trees/:rest",
    "contents",
    async ({ repo, params }) => ({
      body: {
        sha: params[0] ?? "",
        truncated: false,
        tree: (await repo.listFiles(decodeURIComponent(params[0] ?? ""))).map(
          (path) => ({ path, mode: "100644", type: "blob" }),
        ),
      },
    }),
  );
  repoRoute(
    "PUT",
    "/contents/(.*)",
    "contents",
    async ({ repo, params, body }) => {
      await repo.createFirstFile({
        path: params[0] ?? "",
        content: Buffer.from(String(body["content"]), "base64").toString(),
        message: String(body["message"]),
      });
      return { status: 201, body: { content: null, commit: {} } };
    },
  );
  // The repository's top is `/contents/`, with no path.
  repoRoute(
    "GET",
    "/contents/(.*)",
    "contents",
    async ({ repo, params, query }) => {
      const path = params[0] ?? "";
      const ref = query.get("ref") ?? (await repo.get()).defaultBranch;
      const content = await repo.getFileContent(path, ref);
      if (content === undefined) {
        const entries = await repo.listDirectory(path, ref);
        if (entries === undefined) {
          throw new HttpError(404, "Not Found");
        }
        return {
          body: entries.map((entry) => ({
            type: entry.type,
            name: entry.name,
            path: entry.path,
          })),
        };
      }
      return {
        body: {
          type: "file",
          encoding: "base64",
          path,
          content: Buffer.from(content).toString("base64"),
        },
      };
    },
  );
  repoRoute(
    "POST",
    "/pulls/:number/reviews",
    "pull_requests",
    async ({ repo, params, body }) => {
      const pull = await repo.getPullRequest(number(params[0]));
      const event = text(body, "event") ?? "COMMENT";
      if (event !== "COMMENT" && pull.author === fake.botLogin) {
        throw new HttpError(
          422,
          event === "APPROVE"
            ? "Can not approve your own pull request"
            : "Can not request changes on your own pull request",
        );
      }
      return {
        body: restReview(
          await repo.createReview(pull.number, {
            body: text(body, "body") ?? "",
            comments: reviewComments(body["comments"]),
            ...(text(body, "commit_id") === undefined
              ? {}
              : { commitSha: text(body, "commit_id") ?? "" }),
          }),
        ),
      };
    },
  );
  repoRoute(
    "GET",
    "/pulls/:number/reviews",
    "pull_requests",
    async ({ repo, params }) => ({
      body: (await repo.listReviews(number(params[0]))).map(restReview),
    }),
  );
  repoRoute(
    "GET",
    "/pulls/:number/comments",
    "pull_requests",
    async ({ repo, params, query }) => ({
      body: (
        await repo.listReviewComments(number(params[0]), {
          ...(query.get("since") === null
            ? {}
            : { since: query.get("since") ?? "" }),
        })
      ).map(restReviewComment),
    }),
  );
  repoRoute(
    "PUT",
    "/pulls/:number/merge",
    "contents",
    async ({ repo, params, body }) => {
      const method = text(body, "merge_method") ?? "merge";
      if (method !== "merge" && method !== "squash" && method !== "rebase") {
        throw new HttpError(422, "Invalid merge_method");
      }
      const { sha } = await repo.mergePullRequest(number(params[0]), {
        method,
        ...(text(body, "sha") === undefined
          ? {}
          : { sha: text(body, "sha") ?? "" }),
      });
      return {
        body: {
          sha,
          merged: true,
          message: "Pull Request successfully merged",
        },
      };
    },
  );

  // A branch's or commit's history, newest first; of a path's, the fake
  // lists only the newest commit that changed it.
  repoRoute("GET", "/commits", "contents", async ({ request, repo, query }) => {
    const path = query.get("path");
    const ref = query.get("sha") ?? (await repo.get()).defaultBranch;
    if (path === null) {
      const { items, headers } = page(
        request,
        query,
        fake.log(repo.fullName, ref),
      );
      return {
        headers,
        body: items.map((commit) =>
          restCommit(commit, fake.parentsOf(repo.fullName, commit.sha)),
        ),
      };
    }
    if (query.get("per_page") !== "1") {
      throw new HttpError(
        422,
        "The fake lists only the newest commit that changed a path",
      );
    }
    const commit = await repo.lastCommitChanging(path, ref);
    return { body: commit === undefined ? [] : [restCommit(commit)] };
  });
  repoRoute(
    "GET",
    "/commits/:ref/pulls",
    "pull_requests",
    async ({ repo, params }) => {
      const merged = await repo.mergedPullRequestOf(params[0] ?? "");
      return {
        body:
          merged === undefined
            ? []
            : [
                {
                  ...restPullRequest(await repo.getPullRequest(merged.number)),
                  merged_at: new Date(0).toISOString(),
                },
              ],
      };
    },
  );
  // A branch's pushes and merges, newest first.
  repoRoute("GET", "/activity", "contents", ({ repo, query }) => {
    const ref = query.get("ref") ?? "";
    const branch = ref.replace(/^refs\/heads\//, "");
    const perPage = Math.min(100, Number(query.get("per_page") ?? 30));
    return Promise.resolve({
      body: fake
        .activity(repo.fullName)
        .filter((change) => ref === "" || change.branch === branch)
        .slice(0, perPage)
        .map((change) => ({
          id: change.id,
          node_id: `RA_${String(change.id)}`,
          before: change.before,
          after: change.after,
          ref: `refs/heads/${change.branch}`,
          timestamp: change.at,
          activity_type: change.type,
          actor: user(change.actor),
        })),
    });
  });
  repoRoute(
    "GET",
    "/commits/:ref/check-runs",
    "checks",
    async ({ repo, params }) => {
      const runs = await repo.listCheckRuns(params[0] ?? "");
      return {
        body: { total_count: runs.length, check_runs: runs.map(restCheckRun) },
      };
    },
  );

  repoRoute("GET", "/check-runs/:id", "checks", async ({ repo, params }) => {
    const output = await repo.checkOutput(number(params[0]));
    return {
      body: {
        id: number(params[0]),
        output: {
          title: output.title === "" ? null : output.title,
          summary: output.summary === "" ? null : output.summary,
          text: output.text === "" ? null : output.text,
          annotations_count: output.annotations.length,
        },
      },
    };
  });
  repoRoute(
    "GET",
    "/check-runs/:id/annotations",
    "checks",
    async ({ repo, params }) => ({
      body: (await repo.checkOutput(number(params[0]))).annotations.map(
        ({ path, line, title, message }) => ({
          path,
          start_line: line,
          end_line: line,
          annotation_level: "failure",
          title,
          message,
        }),
      ),
    }),
  );
  repoRoute(
    "GET",
    "/actions/jobs/:id",
    "actions",
    async ({ repo, params }) => ({
      body: restJob(await repo.workflowJob(number(params[0]))),
    }),
  );
  repoRoute("GET", "/actions/runs", "actions", async ({ repo, query }) => {
    const since = /^>=(.+)$/.exec(query.get("created") ?? "")?.[1];
    if (since === undefined) {
      throw new HttpError(422, "The fake only lists runs since a time");
    }
    const runs = await repo.listWorkflowRuns(new Date(since));
    const perPage = Number(query.get("per_page") ?? 30);
    const from = (Number(query.get("page") ?? 1) - 1) * perPage;
    return {
      body: {
        total_count: runs.length,
        workflow_runs: runs.slice(from, from + perPage).map((run) => ({
          id: run.id,
          head_sha: run.headSha,
          run_attempt: run.attempt,
          status: run.completed ? "completed" : "in_progress",
          html_url: run.htmlUrl,
          updated_at: run.updatedAt,
        })),
      },
    };
  });
  repoRoute(
    "GET",
    "/actions/runs/:id/jobs",
    "actions",
    async ({ repo, params, query }) => {
      const jobs = await repo.listWorkflowJobs(number(params[0]));
      const latest = Math.max(...jobs.map(({ attempt }) => attempt));
      const listed =
        query.get("filter") === "all"
          ? jobs
          : jobs.filter(({ attempt }) => attempt === latest);
      return {
        body: { total_count: listed.length, jobs: listed.map(restJob) },
      };
    },
  );
  repoRoute(
    "GET",
    "/actions/runs/:id/artifacts",
    "actions",
    async ({ repo, params }) => {
      const artifacts = await repo.listArtifacts(number(params[0]));
      return {
        body: {
          total_count: artifacts.length,
          artifacts: artifacts.map((artifact) => ({
            id: artifact.id,
            name: artifact.name,
            size_in_bytes: artifact.bytes,
            expired: artifact.expired,
            created_at: artifact.createdAt,
          })),
        },
      };
    },
  );
  repoRoute(
    "GET",
    "/actions/artifacts/:id/zip",
    "actions",
    async ({ repo, params }) => ({
      body: await repo.downloadArtifact(number(params[0])),
      headers: { "content-type": "application/zip" },
    }),
  );
  repoRoute(
    "POST",
    "/actions/workflows/:file/dispatches",
    "actions",
    async ({ repo, params, body }) => {
      await repo.runWorkflow(params[0] ?? "", {
        ref: text(body, "ref") ?? "",
        inputs: (body["inputs"] ?? {}) as Record<string, string>,
      });
      return { status: 204 };
    },
  );
  repoRoute(
    "GET",
    "/actions/workflows/:file/runs",
    "actions",
    async ({ repo, params, query }) => {
      const created = query.get("created");
      const headSha = query.get("head_sha");
      const runs = await repo.workflowRuns(params[0] ?? "", {
        ...(created === null
          ? {}
          : { since: new Date(created.replace(/^>=/, "")) }),
        ...(headSha === null ? {} : { headSha }),
      });
      return {
        body: {
          total_count: runs.length,
          workflow_runs: runs.map(restWorkflowRun),
        },
      };
    },
  );
  repoRoute(
    "GET",
    "/actions/runs/:id",
    "actions",
    async ({ repo, params }) => ({
      body: restWorkflowRun(await repo.workflowRun(number(params[0]))),
    }),
  );
  repoRoute(
    "POST",
    "/actions/runs/:id/rerun-failed-jobs",
    "actions",
    async ({ repo, params }) => {
      const last = (await repo.listWorkflowJobs(number(params[0]))).at(-1);
      if (last === undefined || !fake.rerunCheck(repo.fullName, last.id)) {
        throw new HttpError(404, "Not Found");
      }
      return { status: 201, body: {} };
    },
  );

  const respond = (
    response: ServerResponse,
    status: number,
    body?: unknown,
    headers: Record<string, string> = {},
  ): void => {
    if (body === undefined) {
      response.writeHead(status).end();
      return;
    }
    response
      .writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        ...headers,
      })
      .end(body instanceof Uint8Array ? body : JSON.stringify(body));
  };

  const handle = async (
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> => {
    const url = new URL(request.url ?? "/", "http://fake.github");
    for (const [method, pattern, handler] of routes) {
      const match = pattern.exec(url.pathname);
      if (method !== request.method || match === null) {
        continue;
      }
      try {
        const result = await handler({
          request,
          params: match.slice(1).map((part) => decodeURIComponent(part)),
          query: url.searchParams,
          body: (await readBody(request)) as Body,
        });
        respond(response, result.status ?? 200, result.body, result.headers);
      } catch (error) {
        const status =
          error instanceof HttpError || error instanceof GitHubError
            ? error.status
            : 500;
        respond(response, status, {
          message: error instanceof Error ? error.message : String(error),
          documentation_url: "https://docs.github.com/rest",
        });
      }
      return;
    }
    respond(response, 404, { message: "Not Found" });
  };

  const server = createServer((request, response) => {
    void handle(request, response);
  });
  server.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    mintedTokens,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => {
          if (error === undefined) {
            resolve();
          } else {
            reject(error);
          }
        });
      }),
  };
}
