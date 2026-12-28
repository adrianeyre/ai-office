import { Octokit } from "@octokit/rest";

import { GitHubError, isGitHubError } from "./errors.ts";
import { appJwt } from "./jwt.ts";
import { createTokenCache } from "./tokens.ts";
import type {
  Branch,
  BranchComparison,
  CheckRun,
  Commit,
  CommitStatus,
  ComparedFile,
  GitHubApp,
  InlineReviewComment,
  Installation,
  InstallationToken,
  Issue,
  IssueComment,
  IssueVersion,
  LabelEvent,
  LandedPullRequest,
  PullRequest,
  PullRequestFile,
  Release,
  Repository,
  RepositoryClient,
  Review,
  SecurityAlert,
  SecurityAlertKind,
  SecurityAlertSeverity,
  RecentlyMerged,
  WorkflowRun,
  TokenPermissions,
  WorkflowJob,
  ActionsRun,
} from "./types.ts";
import {
  listingPermissions,
  maxComparedCommits,
  maxListedCommits,
  readOnlyPermissions,
  securityAlertPermissions,
  writingPermissions,
} from "./types.ts";

// The AI Office GitHub App (ADR 0002): it signs a JWT with its private key
// to speak as the App, mints an installation token per repository to act on
// it, and keeps each token until shortly before it expires. Every token
// asks for the permissions its use needs and no more (W1-2), whatever the
// installation was granted: GitHub would otherwise give a token every one.
// Or a GitHub access token (ADR 0011): the same calls, made with the
// token itself, and a second, read-only token for sandboxes, as an access
// token cannot mint narrower ones.

export interface GitHubAppOptions {
  /** The App's numeric id. */
  readonly appId: string;
  /** The App's PEM private key. A credential. */
  readonly privateKey: string;
  /** GitHub's REST API; `https://api.github.com` unless GitHub Enterprise. */
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
  /** How long before expiry an installation token is replaced. */
  readonly refreshTokensBeforeMs?: number;
}

export const defaultGitHubApiUrl = "https://api.github.com";

const perPage = 100;
/** The most pushes `pusherOf` compares to find a commit among several. */
const maxComparedPushes = 20;

/** Turns whatever Octokit threw into a `GitHubError` (without credentials). */
const toGitHubError = (error: unknown): GitHubError => {
  if (error instanceof GitHubError) {
    return error;
  }
  // Octokit calls a request that got no response a 500; it was not GitHub.
  const response = (error as { response?: { status?: unknown } }).response;
  const status = typeof response?.status === "number" ? response.status : 0;
  // Octokit puts GitHub's own message first, then a documentation link.
  const message = (error instanceof Error ? error.message : String(error))
    .split(" - https://docs.github.com", 1)[0]
    ?.trim();
  return new GitHubError(
    status,
    status === 0
      ? `GitHub could not be reached: ${message ?? "unknown error"}`
      : `GitHub answered ${String(status)}: ${message ?? ""}`,
    { cause: error },
  );
};

const call = async <Result>(
  request: () => Promise<Result>,
): Promise<Result> => {
  try {
    return await request();
  } catch (error) {
    throw toGitHubError(error);
  }
};

const login = (user: { login: string } | null | undefined): string =>
  user?.login ?? "ghost";

const labelNames = (
  labels: readonly (string | { name?: string | undefined })[],
): string[] =>
  labels
    .map((label) => (typeof label === "string" ? label : (label.name ?? "")))
    .filter((name) => name !== "");

const splitFullName = (fullName: string): { owner: string; repo: string } => {
  const [owner, repo, ...rest] = fullName.split("/");
  if (
    owner === undefined ||
    owner === "" ||
    repo === undefined ||
    repo === "" ||
    rest.length > 0
  ) {
    throw new GitHubError(404, `"${fullName}" is not an owner/name.`);
  }
  return { owner, repo };
};

interface RestRepository {
  id: number;
  full_name: string;
  name: string;
  owner: { login: string };
  default_branch?: string;
  private: boolean;
  html_url: string;
}

const toRepository = (repository: RestRepository): Repository => ({
  id: repository.id,
  fullName: repository.full_name,
  owner: repository.owner.login,
  name: repository.name,
  defaultBranch: repository.default_branch ?? "main",
  private: repository.private,
  htmlUrl: repository.html_url,
});

interface RestIssue {
  number: number;
  title: string;
  body?: string | null;
  state: string;
  labels: (string | { name?: string })[];
  user: { login: string } | null;
  html_url: string;
  pull_request?: unknown;
  created_at?: string;
  updated_at?: string;
  performed_via_github_app?: { id: number } | null;
}

/** An issue; `isOwn` says whether AI Office filed it. */
const toIssueBy = (
  issue: RestIssue,
  isOwn: (issue: RestIssue) => boolean,
): Issue => ({
  number: issue.number,
  title: issue.title,
  body: issue.body ?? "",
  state: issue.state === "closed" ? "closed" : "open",
  labels: labelNames(issue.labels),
  author: login(issue.user),
  htmlUrl: issue.html_url,
  ...(isOwn(issue) ? { byApp: true } : {}),
  ...(issue.created_at === undefined ? {} : { createdAt: issue.created_at }),
  ...(issue.updated_at === undefined ? {} : { updatedAt: issue.updated_at }),
});

const severities: readonly SecurityAlertSeverity[] = [
  "critical",
  "high",
  "medium",
  "low",
];

interface RestDependencyAlert {
  number: number;
  html_url: string;
  dependency: {
    package?: { ecosystem: string; name: string };
    manifest_path?: string;
  };
  security_advisory: { summary: string };
  security_vulnerability: {
    package: { ecosystem: string; name: string };
    severity: string;
    first_patched_version: { identifier: string } | null;
  };
}

const toDependencyAlert = (alert: RestDependencyAlert): SecurityAlert => {
  const flaw = alert.security_vulnerability;
  const { ecosystem, name } = alert.dependency.package ?? flaw.package;
  return {
    kind: "dependency",
    number: alert.number,
    severity: severities.find((each) => each === flaw.severity) ?? "low",
    package: { ecosystem, name },
    rule: null,
    path: alert.dependency.manifest_path ?? null,
    line: null,
    summary: alert.security_advisory.summary,
    fixedVersion: flaw.first_patched_version?.identifier ?? null,
    htmlUrl: alert.html_url,
  };
};

interface RestCodeScanningAlert {
  number: number;
  html_url: string;
  rule: {
    id?: string | null;
    name?: string;
    severity?: string | null;
    security_severity_level?: string | null;
    description?: string;
  };
  most_recent_instance: {
    location?: { path?: string; start_line?: number };
    message?: { text?: string };
  };
}

/**
 * A code-scanning alert. A rule about quality rather than security has no
 * security severity: it is never more than medium, so that by default no
 * issue is filed for it.
 */
const toCodeScanningAlert = (alert: RestCodeScanningAlert): SecurityAlert => {
  const { rule, most_recent_instance: instance } = alert;
  return {
    kind: "code_scanning",
    number: alert.number,
    severity:
      severities.find((each) => each === rule.security_severity_level) ??
      (rule.severity === "error" ? "medium" : "low"),
    package: null,
    rule: rule.id ?? rule.name ?? "unknown",
    path: instance.location?.path ?? null,
    line: instance.location?.start_line ?? null,
    summary: rule.description ?? instance.message?.text ?? "",
    fixedVersion: null,
    htmlUrl: alert.html_url,
  };
};

interface RestPullRequest {
  number: number;
  title: string;
  body: string | null;
  state: string;
  merged?: boolean;
  merged_at: string | null;
  merge_commit_sha?: string | null;
  draft?: boolean;
  user: { login: string } | null;
  head: { ref: string; sha: string };
  base: { ref: string; sha?: string };
  html_url: string;
}

const toPullRequest = (pull: RestPullRequest): PullRequest => ({
  number: pull.number,
  title: pull.title,
  body: pull.body ?? "",
  state: pull.state === "closed" ? "closed" : "open",
  merged: pull.merged ?? pull.merged_at !== null,
  // Before the merge, GitHub gives a test merge's commit here.
  ...((pull.merged ?? pull.merged_at !== null) && pull.merge_commit_sha != null
    ? { mergeSha: pull.merge_commit_sha }
    : {}),
  draft: pull.draft ?? false,
  author: login(pull.user),
  head: { name: pull.head.ref, sha: pull.head.sha },
  base: pull.base.ref,
  ...(pull.base.sha === undefined ? {} : { baseSha: pull.base.sha }),
  htmlUrl: pull.html_url,
});

const toComment = (comment: {
  id: number;
  node_id: string;
  body?: string;
  user: { login: string } | null;
  created_at: string;
  updated_at: string;
  html_url: string;
}): IssueComment => ({
  id: comment.id,
  nodeId: comment.node_id,
  body: comment.body ?? "",
  author: login(comment.user),
  createdAt: comment.created_at,
  updatedAt: comment.updated_at,
  htmlUrl: comment.html_url,
});

const toInlineReviewComment = (comment: {
  id: number;
  node_id: string;
  pull_request_review_id: number | null;
  path: string;
  line?: number | null;
  original_line?: number | null;
  body: string;
  user: { login: string } | null;
  created_at: string;
  updated_at: string;
  html_url: string;
}): InlineReviewComment => ({
  id: comment.id,
  nodeId: comment.node_id,
  reviewId: comment.pull_request_review_id,
  path: comment.path,
  line: comment.line ?? comment.original_line ?? null,
  body: comment.body,
  author: login(comment.user),
  createdAt: comment.created_at,
  updatedAt: comment.updated_at,
  htmlUrl: comment.html_url,
});

/** A `labeled` or `unlabeled` issue event; undefined for any other kind. */
const toLabelEvent = (event: {
  event: string;
  label?: { name?: string } | null;
  actor: { login: string } | null;
  created_at: string;
}): LabelEvent | undefined =>
  (event.event === "labeled" || event.event === "unlabeled") &&
  event.label?.name !== undefined
    ? {
        action: event.event,
        label: event.label.name,
        actor: login(event.actor),
        createdAt: event.created_at,
      }
    : undefined;

/**
 * An issue's versions, from GitHub's GraphQL API: REST keeps no body but
 * the latest. A title's changes are renamed events; a body's are its
 * edits, the first of them the body as opened. GitHub gives the latest
 * hundred of each: anything older is not known (`body: null`).
 */
const issueVersionsQuery = `query ($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      title
      body
      createdAt
      viewerDidAuthor
      author { login }
      includesCreatedEdit
      userContentEdits(last: 100) {
        totalCount
        nodes { editedAt deletedAt diff editor { login } }
      }
      titles: timelineItems(itemTypes: [RENAMED_TITLE_EVENT], last: 100) {
        totalCount
        nodes {
          ... on RenamedTitleEvent {
            createdAt
            previousTitle
            currentTitle
            actor { login }
          }
        }
      }
    }
  }
}`;

interface GraphQLIssueVersions {
  readonly repository: {
    readonly issue: {
      readonly title: string;
      readonly body: string;
      readonly createdAt: string;
      readonly viewerDidAuthor: boolean;
      readonly author: { readonly login: string } | null;
      readonly includesCreatedEdit: boolean;
      readonly userContentEdits: {
        readonly totalCount: number;
        readonly nodes: readonly ({
          readonly editedAt: string;
          readonly deletedAt: string | null;
          readonly diff: string | null;
          readonly editor: { readonly login: string } | null;
        } | null)[];
      };
      readonly titles: {
        readonly totalCount: number;
        readonly nodes: readonly ({
          readonly createdAt?: string;
          readonly previousTitle?: string;
          readonly currentTitle?: string;
          readonly actor?: { readonly login: string } | null;
        } | null)[];
      };
    } | null;
  } | null;
}

/** The versions of an issue, oldest first, from what GraphQL answered. */
export function toIssueVersions(
  answer: GraphQLIssueVersions,
): IssueVersion[] | undefined {
  const issue = answer.repository?.issue;
  if (issue === null || issue === undefined) {
    return undefined;
  }
  const author = login(issue.author);
  const edits = issue.userContentEdits.nodes
    .filter((edit) => edit !== null)
    .sort((a, b) => Date.parse(a.editedAt) - Date.parse(b.editedAt));
  const renames = issue.titles.nodes
    .filter(
      (rename) =>
        rename?.createdAt !== undefined &&
        rename.currentTitle !== undefined &&
        rename.previousTitle !== undefined,
    )
    .map((rename) => ({
      at: rename?.createdAt ?? "",
      previous: rename?.previousTitle ?? "",
      title: rename?.currentTitle ?? "",
      author: login(rename?.actor),
    }))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  // The body as opened is the first edit's, when GitHub has it.
  const createdKnown =
    edits.length === 0 ||
    (issue.includesCreatedEdit &&
      issue.userContentEdits.totalCount <= edits.length);
  const bodyAt = (edit: (typeof edits)[number]): string | null =>
    edit.deletedAt === null ? edit.diff : null;
  // Older renames than GitHub gives leave the issue as opened unknown.
  const titlesKnown = issue.titles.totalCount <= renames.length;
  const firstEdit = edits[0];
  const opened: IssueVersion = {
    title: renames[0]?.previous ?? issue.title,
    body: !titlesKnown
      ? null
      : firstEdit === undefined
        ? issue.body
        : createdKnown
          ? bodyAt(firstEdit)
          : null,
    author,
    byApp: issue.viewerDidAuthor,
    at: issue.createdAt,
  };
  const changes = [
    ...(createdKnown ? edits.slice(1) : edits).map((edit) => ({
      at: edit.editedAt,
      author: login(edit.editor),
      body: bodyAt(edit),
    })),
    ...renames.map(({ at, title, author: by }) => ({ at, author: by, title })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const versions: IssueVersion[] = [opened];
  for (const change of changes) {
    const before = versions.at(-1) ?? opened;
    versions.push({
      title: "title" in change ? change.title : before.title,
      body: "body" in change ? change.body : before.body,
      author: change.author,
      byApp: false,
      at: change.at,
    });
  }
  // What the issue says now is its last version; if the history does not
  // end there, nobody known wrote what it says now.
  const last = versions.at(-1) ?? opened;
  if (last.title !== issue.title || last.body !== issue.body) {
    versions.push({
      title: issue.title,
      body: issue.body,
      author: "ghost",
      byApp: false,
      at: last.at,
    });
  }
  return versions;
}

/**
 * A comment's text and its edits, from GitHub's GraphQL API, by its global
 * id: an issue or pull request comment, a review or an inline review
 * comment, each a `Comment` there. GitHub gives the latest hundred edits.
 */
const commentEditsQuery = `query ($id: ID!) {
  node(id: $id) {
    ... on Comment {
      body
      includesCreatedEdit
      userContentEdits(last: 100) {
        totalCount
        nodes { editedAt deletedAt diff }
      }
    }
  }
}`;

interface GraphQLCommentEdits {
  readonly node: {
    readonly body?: string;
    readonly includesCreatedEdit?: boolean;
    readonly userContentEdits?: {
      readonly totalCount: number;
      readonly nodes: readonly ({
        readonly editedAt: string;
        readonly deletedAt: string | null;
        readonly diff: string | null;
      } | null)[];
    };
  } | null;
}

/**
 * A comment's text as created, from what GraphQL answered (ADR 0022): its
 * text now when it was never edited; otherwise the first edit's, which is
 * the text as created, when GitHub still has it. Undefined when there is
 * no such comment; null when its text as created is not known.
 */
export function toCommentAsCreated(
  answer: GraphQLCommentEdits,
): string | null | undefined {
  const { node } = answer;
  if (node?.body === undefined || node.userContentEdits === undefined) {
    return undefined;
  }
  const edits = node.userContentEdits.nodes
    .filter((edit) => edit !== null)
    .sort((a, b) => Date.parse(a.editedAt) - Date.parse(b.editedAt));
  const [first] = edits;
  if (first === undefined) {
    return node.userContentEdits.totalCount === 0 ? node.body : null;
  }
  const known =
    node.includesCreatedEdit === true &&
    node.userContentEdits.totalCount <= edits.length;
  return known && first.deletedAt === null ? first.diff : null;
}

const addReactionMutation = `mutation ($id: ID!, $content: ReactionContent!) {
  addReaction(input: { subjectId: $id, content: $content }) {
    reaction { content }
  }
}`;

/** Whether GraphQL answered that what was asked for does not exist. */
const notFoundInGraphQL = (error: unknown): boolean => {
  const errors = (error as { cause?: { errors?: unknown } }).cause?.errors;
  return (
    Array.isArray(errors) &&
    errors.some(
      (failure) => (failure as { type?: unknown } | null)?.type === "NOT_FOUND",
    )
  );
};

const toReview = (review: {
  id: number;
  node_id: string;
  body: string;
  state: string;
  user: { login: string } | null;
  submitted_at?: string | null;
  commit_id: string | null;
  html_url: string;
}): Review => ({
  id: review.id,
  nodeId: review.node_id,
  body: review.body,
  state: review.state,
  author: login(review.user),
  submittedAt: review.submitted_at ?? null,
  commitSha: review.commit_id ?? "",
  htmlUrl: review.html_url,
});

const fileStatuses: readonly PullRequestFile["status"][] = [
  "added",
  "removed",
  "modified",
  "renamed",
  "copied",
  "changed",
  "unchanged",
];

const toPullRequestFile = (file: {
  filename: string;
  status: string;
  previous_filename?: string;
  patch?: string;
  additions?: number;
  deletions?: number;
}): PullRequestFile => ({
  path: file.filename,
  status: fileStatuses.find((status) => status === file.status) ?? "changed",
  ...(file.previous_filename === undefined
    ? {}
    : { previousPath: file.previous_filename }),
  patch: file.patch ?? null,
  ...(file.additions === undefined ? {} : { additions: file.additions }),
  ...(file.deletions === undefined ? {} : { deletions: file.deletions }),
});

const toComparedFile = (file: {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
}): ComparedFile => ({
  path: file.filename,
  status: fileStatuses.find((status) => status === file.status) ?? "changed",
  additions: file.additions,
  deletions: file.deletions,
  patch: file.patch ?? null,
});

const toCommit = (commit: {
  sha: string;
  html_url: string;
  commit: {
    message: string;
    author: { name?: string; date?: string } | null;
    committer: { date?: string } | null;
  };
}): Commit => ({
  sha: commit.sha,
  message: commit.commit.message,
  author: commit.commit.author?.name ?? "",
  authoredAt: commit.commit.author?.date ?? commit.commit.committer?.date ?? "",
  htmlUrl: commit.html_url,
});

const toCheckRun = (run: {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  head_sha: string;
  html_url: string | null;
  details_url: string | null;
  app?: { slug?: string } | null;
}): CheckRun => ({
  id: run.id,
  name: run.name,
  status:
    run.status === "completed" || run.status === "in_progress"
      ? run.status
      : "queued",
  conclusion: run.conclusion as CheckRun["conclusion"],
  headSha: run.head_sha,
  htmlUrl: run.html_url ?? run.details_url ?? "",
  ...(run.app?.slug === undefined ? {} : { app: run.app.slug }),
});

const toWorkflowJob = (job: {
  id: number;
  run_id: number;
  run_attempt?: number;
  name: string;
  conclusion: string | null;
  started_at: string;
  completed_at: string | null;
  steps?: {
    name: string;
    conclusion: string | null;
    completed_at?: string | null;
  }[];
}): WorkflowJob => ({
  id: job.id,
  runId: job.run_id,
  attempt: job.run_attempt ?? 1,
  name: job.name,
  conclusion: job.conclusion as WorkflowJob["conclusion"],
  startedAt: job.started_at,
  completedAt: job.completed_at,
  steps: (job.steps ?? []).map((step) => ({
    name: step.name,
    conclusion: step.conclusion as WorkflowJob["conclusion"],
    completedAt: step.completed_at ?? null,
  })),
});

const toRelease = (release: {
  tag_name: string;
  name: string | null;
  body?: string | null;
  html_url: string;
}): Release => ({
  tag: release.tag_name,
  name: release.name ?? release.tag_name,
  body: release.body ?? "",
  htmlUrl: release.html_url,
});

const toWorkflowRun = (run: {
  id: number;
  display_title: string;
  status: string | null;
  conclusion: string | null;
  created_at: string;
  html_url: string;
}): WorkflowRun => ({
  id: run.id,
  title: run.display_title,
  status:
    run.status === "completed" ||
    run.status === "in_progress" ||
    run.status === "waiting"
      ? run.status
      : "queued",
  conclusion: run.conclusion,
  createdAt: run.created_at,
  htmlUrl: run.html_url,
});

const statusStates: readonly CommitStatus["state"][] = [
  "success",
  "pending",
  "failure",
  "error",
];

/** The GitHub App client, acting through GitHub's REST API. */
/** An Octokit that authenticates each request with `authorization()`. */
type OctokitFor = (authorization: () => Promise<string>) => Octokit;

const octokitFor =
  (options: {
    readonly baseUrl?: string | undefined;
    readonly fetch?: typeof fetch | undefined;
  }): OctokitFor =>
  (authorization) => {
    const client = new Octokit({
      baseUrl: options.baseUrl ?? defaultGitHubApiUrl,
      userAgent: "ai-office",
      ...(options.fetch === undefined
        ? {}
        : { request: { fetch: options.fetch } }),
      // Octokit would log failed requests' warnings to the console.
      log: {
        debug: () => undefined,
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
      },
    });
    client.hook.before("request", async (request) => {
      request.headers.authorization = await authorization();
    });
    return client;
  };

/**
 * The commits a branch itself went through to reach `head`: from it, each
 * one's first parent, as far as `commits` (each with its first parent)
 * goes. A pull request's own commits are on the other side of its merge.
 */
export function firstParents(
  commits: ReadonlyMap<string, string | undefined>,
  head: string,
): Set<string> {
  const chain = new Set<string>();
  for (
    let sha: string | undefined = head;
    sha !== undefined && commits.has(sha) && !chain.has(sha);
    sha = commits.get(sha)
  ) {
    chain.add(sha);
  }
  return chain;
}

/**
 * How a connection speaks to GitHub: a GitHub App's installation tokens,
 * minted per repository, or an access token's own.
 */
interface Credentials {
  /** The token that pushes, merges, labels and comments on a repository. */
  readonly writingToken: (fullName: string) => Promise<InstallationToken>;
  /** A token that reads a repository and changes nothing, for a sandbox. */
  readonly readOnlyToken: (fullName: string) => Promise<InstallationToken>;
  readonly revokeToken: (token: string) => Promise<void>;
  /**
   * A token that reads alerts of `kind` and nothing else; undefined when
   * the connection was not granted it. An access token is tried as it is.
   */
  readonly alertsToken: (
    fullName: string,
    kind: SecurityAlertKind,
  ) => Promise<InstallationToken | undefined>;
  /** Whether it may start workflows; undefined when it does not say. */
  readonly mayRunWorkflows: (fullName: string) => Promise<boolean | undefined>;
  /** Who AI Office files issues as, to know its own. */
  readonly filesAs: () => Promise<(issue: RestIssue) => boolean>;
  readonly installations: () => Promise<Installation[]>;
  readonly repositories: () => Promise<Repository[]>;
}

/** A connection to GitHub: AI Office's calls on each repository, with `credentials`. */
function connection(octokit: OctokitFor, credentials: Credentials): GitHubApp {
  const {
    writingToken: repositoryToken,
    readOnlyToken,
    revokeToken,
  } = credentials;

  const repository = (fullName: string): RepositoryClient => {
    const { owner, repo } = splitFullName(fullName);
    const client = octokit(
      async () => `token ${(await repositoryToken(fullName)).token}`,
    );
    const rest = client.rest;
    const toIssue = async (issue: RestIssue): Promise<Issue> =>
      toIssueBy(issue, await credentials.filesAs());
    const head = async (number: number): Promise<string> =>
      (await rest.pulls.get({ owner, repo, pull_number: number })).data.head
        .sha;

    return {
      fullName,
      get: async () =>
        toRepository((await call(() => rest.repos.get({ owner, repo }))).data),
      installationToken: () => repositoryToken(fullName),
      readOnlyToken: () => readOnlyToken(fullName),
      revokeToken,

      createIssue: async ({ title, body, labels }) =>
        toIssue(
          (
            await call(() =>
              rest.issues.create({
                owner,
                repo,
                title,
                ...(body === undefined ? {} : { body }),
                ...(labels === undefined ? {} : { labels: [...labels] }),
              }),
            )
          ).data,
        ),
      getIssue: async (number) =>
        toIssue(
          (
            await call(() =>
              rest.issues.get({ owner, repo, issue_number: number }),
            )
          ).data,
        ),
      listIssues: async ({ labels, state, since } = {}) => {
        const isOwn = await credentials.filesAs();
        return (
          await call(() =>
            client.paginate(rest.issues.listForRepo, {
              owner,
              repo,
              state: state ?? "open",
              ...(since === undefined ? {} : { since }),
              ...(labels === undefined || labels.length === 0
                ? {}
                : { labels: labels.join(",") }),
              per_page: perPage,
            }),
          )
        )
          .filter((issue) => issue.pull_request === undefined)
          .map((issue) => toIssueBy(issue, isOwn));
      },
      closeIssue: async (number) =>
        toIssue(
          (
            await call(() =>
              rest.issues.update({
                owner,
                repo,
                issue_number: number,
                state: "closed",
              }),
            )
          ).data,
        ),

      ensureLabel: async ({ name, color, description }) => {
        try {
          await rest.issues.createLabel({
            owner,
            repo,
            name,
            color,
            ...(description === undefined ? {} : { description }),
          });
        } catch (error) {
          // 422 `already_exists`: the repository has it.
          const failure = toGitHubError(error);
          if (failure.status !== 422) {
            throw failure;
          }
          await call(() => rest.issues.getLabel({ owner, repo, name }));
        }
      },
      renameLabel: async (name, label) => {
        try {
          await rest.issues.updateLabel({
            owner,
            repo,
            name,
            new_name: label.name,
            ...(label.color === undefined ? {} : { color: label.color }),
            ...(label.description === undefined
              ? {}
              : { description: label.description }),
          });
          return true;
        } catch (error) {
          const failure = toGitHubError(error);
          if (failure.status === 404) {
            return false;
          }
          throw failure;
        }
      },
      addLabels: async (issue, labels) =>
        labelNames(
          (
            await call(() =>
              rest.issues.addLabels({
                owner,
                repo,
                issue_number: issue,
                labels: [...labels],
              }),
            )
          ).data,
        ),
      removeLabel: async (issue, label) => {
        try {
          await rest.issues.removeLabel({
            owner,
            repo,
            issue_number: issue,
            name: label,
          });
        } catch (error) {
          const failure = toGitHubError(error);
          // 404: the issue does not have it, which is what was wanted.
          if (failure.status !== 404) {
            throw failure;
          }
          await call(() =>
            rest.issues.get({ owner, repo, issue_number: issue }),
          );
        }
      },

      issueVersions: async (issue) => {
        let answer: GraphQLIssueVersions;
        try {
          answer = await call(() =>
            client.graphql<GraphQLIssueVersions>(issueVersionsQuery, {
              owner,
              name: repo,
              number: issue,
            }),
          );
        } catch (error) {
          // GraphQL answers a missing issue with an error, not a 404.
          const errors = (error as { cause?: { errors?: unknown } }).cause
            ?.errors;
          if (
            Array.isArray(errors) &&
            errors.some(
              (failure) =>
                (failure as { type?: unknown } | null)?.type === "NOT_FOUND",
            )
          ) {
            throw new GitHubError(404, `There is no issue #${String(issue)}.`);
          }
          throw error;
        }
        const versions = toIssueVersions(answer);
        if (versions === undefined) {
          throw new GitHubError(404, `There is no issue #${String(issue)}.`);
        }
        return versions;
      },

      labelEvents: async (issue) =>
        (
          await call(() =>
            client.paginate(rest.issues.listEvents, {
              owner,
              repo,
              issue_number: issue,
              per_page: perPage,
            }),
          )
        )
          .map(toLabelEvent)
          .filter((event) => event !== undefined),

      createComment: async (issue, body) =>
        toComment(
          (
            await call(() =>
              rest.issues.createComment({
                owner,
                repo,
                issue_number: issue,
                body,
              }),
            )
          ).data,
        ),
      listComments: async (issue, { since } = {}) =>
        (
          await call(() =>
            client.paginate(rest.issues.listComments, {
              owner,
              repo,
              issue_number: issue,
              per_page: perPage,
              ...(since === undefined ? {} : { since }),
            }),
          )
        ).map(toComment),

      updateComment: async (commentId, body) =>
        toComment(
          (
            await call(() =>
              rest.issues.updateComment({
                owner,
                repo,
                comment_id: commentId,
                body,
              }),
            )
          ).data,
        ),

      getBranch: async (name): Promise<Branch | undefined> => {
        try {
          const { data } = await rest.repos.getBranch({
            owner,
            repo,
            branch: name,
          });
          return { name: data.name, sha: data.commit.sha };
        } catch (error) {
          const failure = toGitHubError(error);
          if (failure.status === 404) {
            return undefined;
          }
          throw failure;
        }
      },
      createBranch: async (name, sha) => {
        const { data } = await call(() =>
          rest.git.createRef({ owner, repo, ref: `refs/heads/${name}`, sha }),
        );
        return { name, sha: data.object.sha };
      },
      deleteBranch: async (name) => {
        await call(() =>
          rest.git.deleteRef({ owner, repo, ref: `heads/${name}` }),
        );
      },
      listBranches: async (prefix = "") =>
        (
          await call(() =>
            rest.git.listMatchingRefs({ owner, repo, ref: `heads/${prefix}` }),
          )
        ).data
          .filter(({ ref }) => ref.startsWith("refs/heads/"))
          .map(({ ref, object }) => ({
            name: ref.slice("refs/heads/".length),
            sha: object.sha,
          }))
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
      isEmpty: async () => {
        try {
          const { data } = await rest.git.listMatchingRefs({
            owner,
            repo,
            ref: "heads/",
          });
          return data.length === 0;
        } catch (error) {
          const failure = toGitHubError(error);
          // "Git Repository is empty."
          if (failure.status === 409) {
            return true;
          }
          throw failure;
        }
      },
      createFirstFile: async ({ path, content, message }) => {
        await call(() =>
          rest.repos.createOrUpdateFileContents({
            owner,
            repo,
            path,
            message,
            content: Buffer.from(content).toString("base64"),
          }),
        );
      },
      listCommits: async (ref, limit = maxListedCommits) =>
        (
          await call(() =>
            rest.repos.listCommits({
              owner,
              repo,
              sha: ref,
              per_page: Math.min(limit, maxListedCommits),
            }),
          )
        ).data.map((commit) => ({
          ...toCommit(commit),
          parents: commit.parents.map(({ sha }) => sha),
        })),
      compareBranches: async (base, head): Promise<BranchComparison> => {
        // GitHub pages the commits oldest first: a branch with more than a
        // page's has its newest on the last pages.
        const page = (number: number) =>
          call(() =>
            rest.repos.compareCommitsWithBasehead({
              owner,
              repo,
              basehead: `${base}...${head}`,
              per_page: maxComparedCommits,
              page: number,
            }),
          );
        const { data } = await page(1);
        let commits = data.commits;
        const pages = Math.ceil(data.total_commits / maxComparedCommits);
        if (pages > 1) {
          const [before, last] = await Promise.all([
            pages > 2 ? page(pages - 1) : Promise.resolve({ data }),
            page(pages),
          ]);
          commits = [...before.data.commits, ...last.data.commits].slice(
            -maxComparedCommits,
          );
        }
        return {
          aheadBy: data.ahead_by,
          behindBy: data.behind_by,
          mergeBase: toCommit(data.merge_base_commit),
          commits: commits.map(toCommit),
        };
      },

      lastCommitChanging: async (path, ref) => {
        const { data } = await call(() =>
          rest.repos.listCommits({ owner, repo, sha: ref, path, per_page: 1 }),
        );
        const [commit] = data;
        return commit === undefined ? undefined : toCommit(commit);
      },
      mergedPullRequestOf: async (sha) => {
        const { data } = await call(() =>
          rest.repos.listPullRequestsAssociatedWithCommit({
            owner,
            repo,
            commit_sha: sha,
            per_page: perPage,
          }),
        );
        // For a commit on the default branch, GitHub lists the merged pull
        // request that brought it there; the list leaves out who merged.
        const [merged] = data
          .filter(({ merged_at }) => merged_at !== null)
          .sort((a, b) => a.number - b.number);
        if (merged === undefined) {
          return undefined;
        }
        const pull = (
          await call(() =>
            rest.pulls.get({ owner, repo, pull_number: merged.number }),
          )
        ).data;
        return {
          number: pull.number,
          base: pull.base.ref,
          mergedBy: pull.merged_by?.login ?? null,
          htmlUrl: pull.html_url,
        };
      },
      pusherOf: async (sha, branch) => {
        // The branch's newest pushes, newest first.
        const pushes = (
          await call(() =>
            rest.repos.listActivities({
              owner,
              repo,
              ref: `refs/heads/${branch}`,
              per_page: perPage,
            }),
          )
        ).data.filter(
          ({ activity_type }) =>
            activity_type === "push" || activity_type === "force_push",
        );
        const exact = pushes.find(({ after }) => after === sha);
        if (exact !== undefined) {
          return exact.actor?.login;
        }
        // A push of several commits: the one whose commits include it.
        // Only so many are compared; one that made the branch says nothing
        // of where it split off.
        for (const push of pushes.slice(0, maxComparedPushes)) {
          if (/^0+$/.test(push.before)) {
            continue;
          }
          try {
            const { data } = await call(() =>
              rest.repos.compareCommitsWithBasehead({
                owner,
                repo,
                basehead: `${push.before}...${push.after}`,
                per_page: maxComparedCommits,
              }),
            );
            if (data.commits.some((commit) => commit.sha === sha)) {
              return push.actor?.login;
            }
          } catch (error) {
            // A force push's old commit GitHub no longer has.
            if (!isGitHubError(error, 404)) {
              throw error;
            }
          }
        }
        return undefined;
      },

      createPullRequest: async ({ title, body, head, base, draft }) =>
        toPullRequest(
          (
            await call(() =>
              rest.pulls.create({
                owner,
                repo,
                title,
                body,
                head,
                base,
                ...(draft === undefined ? {} : { draft }),
              }),
            )
          ).data,
        ),
      getPullRequest: async (number) =>
        toPullRequest(
          (
            await call(() =>
              rest.pulls.get({ owner, repo, pull_number: number }),
            )
          ).data,
        ),
      updatePullRequest: async (number, { title, body }) =>
        toPullRequest(
          (
            await call(() =>
              rest.pulls.update({
                owner,
                repo,
                pull_number: number,
                ...(title === undefined ? {} : { title }),
                ...(body === undefined ? {} : { body }),
              }),
            )
          ).data,
        ),
      closePullRequest: async (number) =>
        toPullRequest(
          (
            await call(() =>
              rest.pulls.update({
                owner,
                repo,
                pull_number: number,
                state: "closed",
              }),
            )
          ).data,
        ),
      listPullRequestFiles: async (pullRequest) =>
        (
          await call(() =>
            client.paginate(rest.pulls.listFiles, {
              owner,
              repo,
              pull_number: pullRequest,
              per_page: perPage,
            }),
          )
        ).map(toPullRequestFile),
      compareCommits: async (base, head) =>
        (
          (
            await call(() =>
              rest.repos.compareCommitsWithBasehead({
                owner,
                repo,
                basehead: `${base}...${head}`,
              }),
            )
          ).data.files ?? []
        ).map(toComparedFile),
      listPullRequests: async ({ state, head } = {}) =>
        (
          await call(() =>
            client.paginate(rest.pulls.list, {
              owner,
              repo,
              state: state ?? "open",
              // GitHub filters by `user:branch`.
              ...(head === undefined ? {} : { head: `${owner}:${head}` }),
              per_page: perPage,
            }),
          )
        ).map(toPullRequest),

      getFileContent: async (path, ref) => {
        try {
          const { data } = await rest.repos.getContent({
            owner,
            repo,
            path,
            ref,
          });
          // A directory is a list; a file too large for this call has no
          // content.
          return !Array.isArray(data) &&
            data.type === "file" &&
            data.encoding === "base64"
            ? Buffer.from(data.content, "base64").toString("utf8")
            : undefined;
        } catch (error) {
          const failure = toGitHubError(error);
          if (failure.status === 404) {
            return undefined;
          }
          throw failure;
        }
      },

      listDirectory: async (path, ref) => {
        try {
          const { data } = await rest.repos.getContent({
            owner,
            repo,
            path,
            ref,
          });
          if (!Array.isArray(data)) {
            return undefined;
          }
          return data
            .map((entry) => ({
              name: entry.name,
              path: entry.path,
              type:
                entry.type === "dir" ||
                entry.type === "symlink" ||
                entry.type === "submodule"
                  ? entry.type
                  : ("file" as const),
            }))
            .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        } catch (error) {
          const failure = toGitHubError(error);
          if (failure.status === 404) {
            return undefined;
          }
          throw failure;
        }
      },

      listFiles: async (ref) => {
        const { data } = await call(() =>
          rest.git.getTree({ owner, repo, tree_sha: ref, recursive: "true" }),
        );
        return data.tree
          .flatMap((entry) => (entry.type === "blob" ? [entry.path] : []))
          .sort();
      },

      createReview: async (pullRequest, { body, comments, commitSha }) => {
        const commit = commitSha ?? (await call(() => head(pullRequest)));
        return toReview(
          (
            await call(() =>
              rest.pulls.createReview({
                owner,
                repo,
                pull_number: pullRequest,
                commit_id: commit,
                body,
                event: "COMMENT",
                ...(comments === undefined || comments.length === 0
                  ? {}
                  : {
                      comments: comments.map(({ path, line, body: text }) => ({
                        path,
                        line,
                        side: "RIGHT",
                        body: text,
                      })),
                    }),
              }),
            )
          ).data,
        );
      },
      listReviews: async (pullRequest) =>
        (
          await call(() =>
            client.paginate(rest.pulls.listReviews, {
              owner,
              repo,
              pull_number: pullRequest,
              per_page: perPage,
            }),
          )
        ).map(toReview),
      listReviewComments: async (pullRequest, { since } = {}) =>
        (
          await call(() =>
            client.paginate(rest.pulls.listReviewComments, {
              owner,
              repo,
              pull_number: pullRequest,
              per_page: perPage,
              ...(since === undefined ? {} : { since }),
            }),
          )
        ).map(toInlineReviewComment),

      commentAsCreated: async (nodeId) => {
        let answer: GraphQLCommentEdits;
        try {
          answer = await call(() =>
            client.graphql<GraphQLCommentEdits>(commentEditsQuery, {
              id: nodeId,
            }),
          );
        } catch (error) {
          if (notFoundInGraphQL(error)) {
            throw new GitHubError(404, `There is no comment ${nodeId}.`);
          }
          throw error;
        }
        const text = toCommentAsCreated(answer);
        if (text === undefined) {
          throw new GitHubError(404, `There is no comment ${nodeId}.`);
        }
        return text;
      },
      react: async (nodeId, reaction) => {
        try {
          await call(() =>
            client.graphql(addReactionMutation, {
              id: nodeId,
              content: reaction.toUpperCase(),
            }),
          );
        } catch (error) {
          if (notFoundInGraphQL(error)) {
            throw new GitHubError(404, `There is no comment ${nodeId}.`);
          }
          throw error;
        }
      },

      mergePullRequest: async (pullRequest, { method, sha, title }) => {
        const { data } = await call(() =>
          rest.pulls.merge({
            owner,
            repo,
            pull_number: pullRequest,
            merge_method: method,
            ...(sha === undefined ? {} : { sha }),
            ...(title === undefined ? {} : { commit_title: title }),
          }),
        );
        return { sha: data.sha };
      },

      listCheckRuns: async (ref) =>
        (
          await call(() =>
            client.paginate(rest.checks.listForRef, {
              owner,
              repo,
              ref,
              per_page: perPage,
            }),
          )
        ).map(toCheckRun),

      checkOutput: async (checkRun) => {
        const { output } = (
          await call(() =>
            rest.checks.get({ owner, repo, check_run_id: checkRun }),
          )
        ).data;
        const annotations =
          output.annotations_count === 0
            ? []
            : (
                await call(() =>
                  rest.checks.listAnnotations({
                    owner,
                    repo,
                    check_run_id: checkRun,
                    per_page: perPage,
                  }),
                )
              ).data;
        return {
          title: output.title ?? "",
          summary: output.summary ?? "",
          text: output.text ?? "",
          annotations: annotations.map((annotation) => ({
            path: annotation.path,
            line: annotation.start_line,
            title: annotation.title ?? "",
            message: annotation.message ?? "",
          })),
        };
      },
      rerunFailedChecks: async (checkRuns) => {
        // A job's id is its check run's. GitHub re-runs every failed job
        // of a workflow run at once, so each run is asked once.
        const jobs = new Map<number, number[]>();
        const refused = (error: unknown): boolean =>
          error instanceof GitHubError &&
          (error.status === 404 ||
            (error.status === 403 && !/already running/i.test(error.message)));
        for (const id of checkRuns) {
          try {
            const { run_id } = (
              await call(() =>
                rest.actions.getJobForWorkflowRun({ owner, repo, job_id: id }),
              )
            ).data;
            jobs.set(run_id, [...(jobs.get(run_id) ?? []), id]);
          } catch (error) {
            if (!refused(error)) {
              throw error;
            }
          }
        }
        const rerun: number[] = [];
        for (const [run_id, ids] of jobs) {
          try {
            await call(() =>
              rest.actions.reRunWorkflowFailedJobs({ owner, repo, run_id }),
            );
            rerun.push(...ids);
          } catch (error) {
            if (!refused(error)) {
              throw error;
            }
          }
        }
        return rerun;
      },

      listWorkflowRuns: async (since) => {
        const runs: ActionsRun[] = [];
        // GitHub answers 1,000 at most, however many pages are asked for.
        for (let page = 1; page <= 1000 / perPage; page += 1) {
          const { workflow_runs } = (
            await call(() =>
              rest.actions.listWorkflowRunsForRepo({
                owner,
                repo,
                created: `>=${since.toISOString().slice(0, 19)}Z`,
                per_page: perPage,
                page,
              }),
            )
          ).data;
          runs.push(
            ...workflow_runs.map((run) => ({
              id: run.id,
              headSha: run.head_sha,
              attempt: run.run_attempt ?? 1,
              completed: run.status === "completed",
              htmlUrl: run.html_url,
              updatedAt: run.updated_at,
            })),
          );
          if (workflow_runs.length < perPage) {
            break;
          }
        }
        return runs;
      },
      workflowJob: async (checkRun) =>
        toWorkflowJob(
          (
            await call(() =>
              rest.actions.getJobForWorkflowRun({
                owner,
                repo,
                job_id: checkRun,
              }),
            )
          ).data,
        ),
      listWorkflowJobs: async (workflowRun) =>
        (
          await call(() =>
            client.paginate(rest.actions.listJobsForWorkflowRun, {
              owner,
              repo,
              run_id: workflowRun,
              filter: "all",
              per_page: perPage,
            }),
          )
        ).map(toWorkflowJob),
      listArtifacts: async (workflowRun) =>
        (
          await call(() =>
            client.paginate(rest.actions.listWorkflowRunArtifacts, {
              owner,
              repo,
              run_id: workflowRun,
              per_page: perPage,
            }),
          )
        ).map((artifact) => ({
          id: artifact.id,
          name: artifact.name,
          bytes: artifact.size_in_bytes,
          expired: artifact.expired,
          createdAt: artifact.created_at ?? "",
        })),
      downloadArtifact: async (artifact) => {
        const { data } = await call(() =>
          rest.actions.downloadArtifact({
            owner,
            repo,
            artifact_id: artifact,
            archive_format: "zip",
          }),
        );
        return new Uint8Array(data as ArrayBuffer);
      },

      requiredChecks: async (branch) => {
        const { data } = await call(() =>
          rest.repos.getBranch({ owner, repo, branch }),
        );
        // GitHub sends `protection` for every branch, but not every version
        // of GitHub Enterprise Server does.
        const { protection } = data as Partial<Pick<typeof data, "protection">>;
        const required = protection?.required_status_checks;
        const names = [
          ...(required?.contexts ?? []),
          ...(required?.checks ?? []).map(({ context }) => context),
        ];
        const rules = await call(() =>
          client.paginate(rest.repos.getBranchRules, {
            owner,
            repo,
            branch,
            per_page: perPage,
          }),
        );
        for (const rule of rules) {
          if (rule.type === "required_status_checks") {
            names.push(
              ...(rule.parameters?.required_status_checks ?? []).map(
                ({ context }) => context,
              ),
            );
          }
        }
        return [...new Set(names)];
      },
      listCommitStatuses: async (sha) => {
        let statuses;
        try {
          // Newest first.
          statuses = await call(() =>
            client.paginate(rest.repos.listCommitStatusesForRef, {
              owner,
              repo,
              ref: sha,
              per_page: perPage,
            }),
          );
        } catch (error) {
          if (
            isGitHubError(error, 403) &&
            /not accessible/i.test(error.message)
          ) {
            return undefined;
          }
          throw error;
        }
        const latest = new Map<string, CommitStatus>();
        for (const { context, state, target_url } of statuses) {
          if (!latest.has(context)) {
            latest.set(context, {
              context,
              state: statusStates.find((each) => each === state) ?? "pending",
              url: target_url === "" ? null : target_url,
            });
          }
        }
        return [...latest.values()];
      },

      listTags: async () =>
        (
          await call(() =>
            client.paginate(rest.repos.listTags, {
              owner,
              repo,
              per_page: perPage,
            }),
          )
        ).map(({ name, commit }) => ({ name, sha: commit.sha })),
      getTag: async (name) => {
        try {
          let { object } = (
            await call(() =>
              rest.git.getRef({ owner, repo, ref: `tags/${name}` }),
            )
          ).data;
          // An annotated tag is an object of its own, marking the commit
          // (or, rarely, another tag).
          while (object.type === "tag") {
            const { sha } = object;
            object = (
              await call(() => rest.git.getTag({ owner, repo, tag_sha: sha }))
            ).data.object;
          }
          return { name, sha: object.sha };
        } catch (error) {
          if (isGitHubError(error, 404)) {
            return undefined;
          }
          throw error;
        }
      },
      createTag: async (name, sha) => {
        const { data } = await call(() =>
          rest.git.createRef({ owner, repo, ref: `refs/tags/${name}`, sha }),
        );
        return { name, sha: data.object.sha };
      },
      getRelease: async (tag) => {
        try {
          return toRelease(
            (await call(() => rest.repos.getReleaseByTag({ owner, repo, tag })))
              .data,
          );
        } catch (error) {
          if (isGitHubError(error, 404)) {
            return undefined;
          }
          throw error;
        }
      },
      createRelease: async ({ tag, name, body, sha }) =>
        toRelease(
          (
            await call(() =>
              rest.repos.createRelease({
                owner,
                repo,
                tag_name: tag,
                target_commitish: sha,
                name,
                body,
              }),
            )
          ).data,
        ),
      pullRequestsLanded: async (since, head) => {
        /** Each commit in the range, with its first parent. */
        const commits = new Map<string, string | undefined>();
        const add = (
          list: readonly {
            sha: string;
            parents: readonly { sha: string }[];
          }[],
        ): void => {
          for (const { sha, parents } of list) {
            commits.set(sha, parents[0]?.sha);
          }
        };
        if (since === null) {
          await call(() =>
            client.paginate(
              rest.repos.listCommits,
              { owner, repo, sha: head, per_page: perPage },
              ({ data }) => {
                add(data);
                return [];
              },
            ),
          );
        } else {
          for (let page = 1, pages = 1; page <= pages; page += 1) {
            const { data } = await call(() =>
              rest.repos.compareCommitsWithBasehead({
                owner,
                repo,
                basehead: `${since}...${head}`,
                per_page: perPage,
                page,
              }),
            );
            add(data.commits);
            pages = Math.ceil(data.total_commits / perPage);
            if (page >= pages && commits.size !== data.total_commits) {
              throw new GitHubError(
                502,
                `GitHub gave ${String(commits.size)} of the ${String(data.total_commits)} commits since ${since.slice(0, 7)}.`,
              );
            }
          }
        }
        if (commits.size === 0) {
          return [];
        }
        const chain = firstParents(commits, head);
        const { default_branch: defaultBranch } = (
          await call(() => rest.repos.get({ owner, repo }))
        ).data;
        // Oldest first and in every state, so one opened, merged or closed
        // while the pages are read moves none of the others off a page.
        const landed: LandedPullRequest[] = [];
        await call(() =>
          client.paginate(
            rest.pulls.list,
            {
              owner,
              repo,
              state: "all",
              sort: "created",
              direction: "asc",
              per_page: perPage,
            },
            ({ data }) => {
              for (const pull of data) {
                const merge = pull.merge_commit_sha;
                if (
                  pull.merged_at !== null &&
                  merge !== null &&
                  commits.has(merge) &&
                  // One merged before the default branch was renamed has
                  // its old name, but its merge is on the branch itself.
                  (pull.base.ref === defaultBranch || chain.has(merge))
                ) {
                  landed.push({
                    number: pull.number,
                    title: pull.title,
                    body: pull.body ?? "",
                    htmlUrl: pull.html_url,
                  });
                }
              }
              return [];
            },
          ),
        );
        return [
          ...new Map(landed.map((pull) => [pull.number, pull])).values(),
        ].sort((a, b) => a.number - b.number);
      },

      pullRequestsMergedSince: async (since) => {
        const { default_branch: defaultBranch } = (
          await call(() => rest.repos.get({ owner, repo }))
        ).data;
        const merged = new Map<number, RecentlyMerged>();
        // A merge updates its pull request, so once a page's last was
        // updated before `since` no later page has one merged after it.
        await call(() =>
          client.paginate(
            rest.pulls.list,
            {
              owner,
              repo,
              state: "closed",
              base: defaultBranch,
              sort: "updated",
              direction: "desc",
              per_page: perPage,
            },
            ({ data }, done) => {
              for (const pull of data) {
                if (
                  pull.merged_at !== null &&
                  pull.merge_commit_sha !== null &&
                  Date.parse(pull.merged_at) >= since.getTime()
                ) {
                  merged.set(pull.number, {
                    number: pull.number,
                    title: pull.title,
                    body: pull.body ?? "",
                    htmlUrl: pull.html_url,
                    mergedAt: pull.merged_at,
                    mergeSha: pull.merge_commit_sha,
                  });
                }
              }
              const last = data.at(-1);
              if (
                last !== undefined &&
                Date.parse(last.updated_at) < since.getTime()
              ) {
                done();
              }
              return [];
            },
          ),
        );
        return [...merged.values()].sort((a, b) =>
          a.mergedAt.localeCompare(b.mergedAt),
        );
      },

      mayRunWorkflows: () => credentials.mayRunWorkflows(fullName),
      runWorkflow: async (file, { ref, inputs }) => {
        await call(() =>
          rest.actions.createWorkflowDispatch({
            owner,
            repo,
            workflow_id: file,
            ref,
            inputs: { ...inputs },
          }),
        );
      },
      workflowRuns: async (file, { since, headSha }) =>
        (
          await call(() =>
            rest.actions.listWorkflowRuns({
              owner,
              repo,
              workflow_id: file,
              event: "workflow_dispatch",
              ...(since === undefined
                ? {}
                : { created: `>=${since.toISOString().slice(0, 19)}Z` }),
              ...(headSha === undefined ? {} : { head_sha: headSha }),
              per_page: perPage,
            }),
          )
        ).data.workflow_runs.map(toWorkflowRun),
      workflowRun: async (id) =>
        toWorkflowRun(
          (
            await call(() =>
              rest.actions.getWorkflowRun({ owner, repo, run_id: id }),
            )
          ).data,
        ),

      securityAlerts: async (kind) => {
        const token = await credentials.alertsToken(fullName, kind);
        if (token === undefined) {
          return { status: "not_permitted" };
        }
        const reader = octokit(() => Promise.resolve(`token ${token.token}`));
        const which = {
          owner,
          repo,
          state: "open",
          per_page: perPage,
        } as const;
        try {
          return {
            status: "read",
            alerts:
              kind === "dependency"
                ? (
                    await call(() =>
                      reader.paginate(
                        reader.rest.dependabot.listAlertsForRepo,
                        which,
                      ),
                    )
                  ).map(toDependencyAlert)
                : (
                    await call(() =>
                      reader.paginate(
                        reader.rest.codeScanning.listAlertsForRepo,
                        which,
                      ),
                    )
                  ).map(toCodeScanningAlert),
          };
        } catch (error) {
          const failure = toGitHubError(error);
          if (
            failure.status === 403 &&
            /not accessible by/i.test(failure.message)
          ) {
            return { status: "not_permitted" };
          }
          // GitHub refuses (403) what is turned off for the repository,
          // and finds nothing (404) where no scan has ever run. It also
          // answers 403 to too many calls, which says nothing of either.
          if (
            failure.status === 404 ||
            (failure.status === 403 && !/rate limit/i.test(failure.message))
          ) {
            return { status: "turned_off" };
          }
          throw failure;
        }
      },
    };
  };

  return {
    installations: credentials.installations,
    repositories: credentials.repositories,
    repository,
  };
}

export function createGitHubApp(options: GitHubAppOptions): GitHubApp {
  const now = options.now ?? (() => new Date());
  const tokens = createTokenCache({
    now,
    ...(options.refreshTokensBeforeMs === undefined
      ? {}
      : { refreshBeforeMs: options.refreshTokensBeforeMs }),
  });

  const octokit = octokitFor(options);

  // Speaks as the App itself, with a fresh JWT for each request.
  const asApp = octokit(() =>
    Promise.resolve(
      `Bearer ${appJwt({ appId: options.appId, privateKey: options.privateKey, now: now() })}`,
    ),
  );

  const mint = async (
    installationId: number,
    repository?: string,
    permissions?: TokenPermissions,
  ): Promise<InstallationToken> => {
    const { data } = await call(() =>
      asApp.rest.apps.createInstallationAccessToken({
        installation_id: installationId,
        ...(repository === undefined ? {} : { repositories: [repository] }),
        ...(permissions === undefined
          ? {}
          : { permissions: { ...permissions } }),
      }),
    );
    return { token: data.token, expiresAt: new Date(data.expires_at) };
  };

  /** Each repository's installation, once looked up. */
  const installationIds = new Map<string, Promise<number>>();
  const installationOf = (fullName: string): Promise<number> => {
    const key = fullName.toLowerCase();
    let id = installationIds.get(key);
    if (id === undefined) {
      id = call(() =>
        asApp.rest.apps.getRepoInstallation(splitFullName(fullName)),
      ).then(({ data }) => data.id);
      installationIds.set(key, id);
      id.catch(() => installationIds.delete(key));
    }
    return id;
  };

  const repositoryToken = (fullName: string): Promise<InstallationToken> => {
    const key = `repository:${fullName.toLowerCase()}`;
    return tokens.get(key, async () => {
      // Read at each mint: what the installation was granted may change.
      const { data } = await call(() =>
        asApp.rest.apps.getRepoInstallation(splitFullName(fullName)),
      );
      return mint(
        data.id,
        splitFullName(fullName).repo,
        writingPermissions(data.permissions as TokenPermissions),
      );
    });
  };

  // Its own token, with the one permission, read afresh so that one the
  // Owner grants later is noticed.
  const alertsToken = async (
    fullName: string,
    kind: SecurityAlertKind,
  ): Promise<InstallationToken | undefined> => {
    const permission = securityAlertPermissions[kind];
    const { data } = await call(() =>
      asApp.rest.apps.getRepoInstallation(splitFullName(fullName)),
    );
    if ((data.permissions as TokenPermissions)[permission] === undefined) {
      return undefined;
    }
    return tokens.get(`${kind}:${fullName.toLowerCase()}`, () =>
      mint(data.id, splitFullName(fullName).repo, { [permission]: "read" }),
    );
  };

  // Never kept: each sandbox, session or run gets its own, which it
  // revokes when it stops (W1-3).
  const readOnlyToken = async (fullName: string): Promise<InstallationToken> =>
    mint(
      await installationOf(fullName),
      splitFullName(fullName).repo,
      readOnlyPermissions,
    );

  /** Revokes `token`, speaking as it: GitHub needs no more. */
  const revokeToken = async (token: string): Promise<void> => {
    const asToken = octokit(() => Promise.resolve(`token ${token}`));
    try {
      await call(() => asToken.rest.apps.revokeInstallationAccessToken());
    } catch (error) {
      // Expired, or revoked already: it works no more either way.
      if (!(error instanceof GitHubError && error.status === 401)) {
        throw error;
      }
    }
  };

  const installations = async (): Promise<Installation[]> => {
    const list = await call(() =>
      asApp.paginate(asApp.rest.apps.listInstallations, { per_page: perPage }),
    );
    return list.map((installation) => ({
      id: installation.id,
      account: installation.account?.login ?? "",
      repositorySelection: installation.repository_selection,
      htmlUrl: installation.html_url,
    }));
  };

  return connection(octokit, {
    writingToken: repositoryToken,
    readOnlyToken,
    revokeToken,
    alertsToken,
    // Read afresh, so that one the Owner grants later is noticed.
    mayRunWorkflows: async (fullName) => {
      const { data } = await call(() =>
        asApp.rest.apps.getRepoInstallation(splitFullName(fullName)),
      );
      return (data.permissions as TokenPermissions)["actions"] === "write";
    },
    // A user acting through the App is not the App: only a bot is.
    filesAs: () =>
      Promise.resolve(
        (issue) =>
          String(issue.performed_via_github_app?.id) === options.appId &&
          login(issue.user).endsWith("[bot]"),
      ),
    installations,
    async repositories() {
      const repositories: Repository[] = [];
      for (const installation of await installations()) {
        const token = () =>
          tokens.get(`installation:${String(installation.id)}`, () =>
            mint(installation.id, undefined, listingPermissions),
          );
        const asInstallation = octokit(
          async () => `token ${(await token()).token}`,
        );
        const list = await call(() =>
          asInstallation.paginate(
            asInstallation.rest.apps.listReposAccessibleToInstallation,
            { per_page: perPage },
          ),
        );
        repositories.push(...list.map(toRepository));
      }
      return repositories;
    },
  });
}

export interface GitHubTokenOptions {
  /**
   * An access token (a fine-grained personal access token, or a classic
   * one) that can read and write the repositories' contents, issues and
   * pull requests, and read their checks. A credential.
   */
  readonly token: string;
  /**
   * A second token that can only read them: what sandboxes get (PRD
   * FR-19), as an access token cannot mint narrower ones. A credential.
   */
  readonly readOnlyToken: string;
  /** GitHub's REST API; `https://api.github.com` unless GitHub Enterprise. */
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
}

/** An access token never expires as far as AI Office knows: its owner revokes it. */
const neverExpires = new Date(8.64e15);

/**
 * GitHub through an access token rather than an App: the repositories the
 * token's user can reach, each acted on with the token itself, and
 * sandboxes given the read-only token. AI Office never revokes either:
 * they are the Owner's, and outlive any one sandbox.
 */
export function createGitHubTokenConnection(
  options: GitHubTokenOptions,
): GitHubApp {
  const octokit = octokitFor(options);
  const asToken = octokit(() => Promise.resolve(`token ${options.token}`));
  let user: Promise<string> | undefined;
  const ownLogin = (): Promise<string> => {
    user ??= call(() => asToken.rest.users.getAuthenticated()).then(
      ({ data }) => data.login,
    );
    user.catch(() => {
      user = undefined;
    });
    return user;
  };
  return connection(octokit, {
    writingToken: () =>
      Promise.resolve({ token: options.token, expiresAt: neverExpires }),
    readOnlyToken: () =>
      Promise.resolve({
        token: options.readOnlyToken,
        expiresAt: neverExpires,
      }),
    revokeToken: () => Promise.resolve(),
    alertsToken: () =>
      Promise.resolve({ token: options.token, expiresAt: neverExpires }),
    mayRunWorkflows: () => Promise.resolve(undefined),
    filesAs: async () => {
      const own = await ownLogin().catch(() => undefined);
      return (issue) => own !== undefined && login(issue.user) === own;
    },
    // The token's user stands in for an installation: there is one.
    installations: async () => {
      const { data } = await call(() => asToken.rest.users.getAuthenticated());
      return [
        { id: data.id, account: data.login, repositorySelection: "selected" },
      ];
    },
    repositories: async () =>
      (
        await call(() =>
          asToken.paginate(asToken.rest.repos.listForAuthenticatedUser, {
            affiliation: "owner,collaborator,organization_member",
            per_page: perPage,
          }),
        )
      ).map(toRepository),
  });
}
