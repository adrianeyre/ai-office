import { createHash, randomBytes } from "node:crypto";

import { firstParents } from "./app.ts";
import { GitHubError } from "./errors.ts";
import type {
  Branch,
  BranchComparison,
  CheckRun,
  CheckOutput,
  CheckRunConclusion,
  Commit,
  CommitStatus,
  DirectoryEntry,
  GitHubApp,
  HistoryCommit,
  InlineReviewComment,
  Installation,
  InstallationToken,
  Issue,
  IssueComment,
  IssueVersion,
  LabelEvent,
  MergedPullRequest,
  MergeMethod,
  PullRequest,
  PullRequestFile,
  Reaction,
  Release,
  Repository,
  RepositoryClient,
  Review,
  ReviewComment,
  Tag,
  SecurityAlert,
  SecurityAlertKind,
  SecurityAlertsRead,
  RecentlyMerged,
  WorkflowRun,
  TokenPermissions,
  WorkflowArtifact,
  WorkflowJob,
} from "./types.ts";
import {
  actionsAppSlug,
  appPermissions,
  maxComparedCommits,
  maxListedCommits,
  readOnlyPermissions,
  securityAlertPermissions,
  writingPermissions,
} from "./types.ts";

// An in-memory GitHub for tests across the codebase. It implements
// `GitHubApp` as the App would see GitHub (the contract suite holds it to
// the real App's behaviour), plus a scenario API for what happens on
// GitHub without the App: the Owner opens an issue or labels it, a branch
// gets a commit, CI finishes.

export interface FakeGitHubOptions {
  /** The App's slug; it acts as `<slug>[bot]`. */
  readonly appSlug?: string;
  readonly now?: () => Date;
}

/** A token the fake minted, and what it may reach. */
export interface FakeTokenScope {
  readonly installationId: number;
  /** Lower-cased `owner/name`s; every repository of the installation if absent. */
  readonly repositories?: readonly string[];
  /** What it may do; all the App may do if absent. */
  readonly permissions?: TokenPermissions;
  readonly expiresAt: Date;
}

/**
 * A change to a branch, as GitHub's record of a repository's activity
 * keeps it: who moved the branch from `before` to `after`, and how.
 */
export interface FakeActivity {
  readonly id: number;
  readonly branch: string;
  /** The branch's commit before; forty zeros for a branch made by it. */
  readonly before: string;
  readonly after: string;
  /** The login of whoever pushed or merged. */
  readonly actor: string;
  readonly type: "push" | "pr_merge";
  readonly at: string;
}

export interface FakeLabel {
  readonly name: string;
  readonly color: string;
  readonly description: string;
}

export interface FakeGitHub extends GitHubApp {
  /** The login the App acts as, such as `ai-office[bot]`. */
  readonly botLogin: string;

  // The scenario API
  /**
   * Installs the App on `owner/name`, creating the repository with one
   * commit on its default branch. The owner's installation is created with
   * its first repository.
   */
  installRepository(
    fullName: string,
    options?: {
      readonly defaultBranch?: string;
      readonly private?: boolean;
      /** With no commit and so no branch, as a new one on GitHub. */
      readonly empty?: boolean;
    },
  ): Repository;
  /** Removes the repository from the App's installation. */
  uninstallRepository(fullName: string): void;
  /** Someone (the repository's owner unless `author` says) opens an issue. */
  createIssue(
    fullName: string,
    issue: {
      readonly title: string;
      readonly body?: string;
      readonly labels?: readonly string[];
      readonly author?: string;
    },
  ): Issue;
  /**
   * Someone (the issue's author unless `actor` says) edits an issue's (or
   * pull request's) title or body: a new version of it.
   */
  editIssue(
    fullName: string,
    issue: number,
    changes: { readonly title?: string; readonly body?: string },
    options?: { readonly actor?: string },
  ): Issue;
  /**
   * Someone deletes a version's body from the issue's history, as GitHub
   * lets an issue's author and maintainers do: GitHub no longer has it.
   */
  forgetIssueVersion(fullName: string, issue: number, index: number): void;
  /**
   * Someone (the repository's owner unless `actor` says) adds a label to an
   * issue or pull request.
   */
  setLabel(
    fullName: string,
    issue: number,
    label: string,
    options?: { readonly actor?: string },
  ): void;
  /**
   * Someone (the repository's owner unless `actor` says) removes a label
   * from an issue or pull request.
   */
  removeLabel(
    fullName: string,
    issue: number,
    label: string,
    options?: { readonly actor?: string },
  ): void;
  /** The repository's labels. */
  labels(fullName: string): FakeLabel[];
  /**
   * A commit is pushed to `branch`, which is created from the default
   * branch if it does not exist. Returns the new commit's sha: `sha` if
   * given (a commit pushed to a real Git remote standing in for GitHub's).
   * `files` are what it changes: each path's new text, or null to remove
   * it; every other file is as it was on the branch. Its parent is the
   * branch's head; its message, author (the repository's owner, as AI
   * Office authors commits, ADR 0002) and time may be given. GitHub
   * records who pushed it (`pusher`, the repository's owner unless it
   * says), whatever the commit's author.
   */
  pushCommit(
    fullName: string,
    branch: string,
    options?: {
      readonly sha?: string;
      readonly files?: Readonly<Record<string, string | null>>;
      readonly message?: string;
      readonly author?: string;
      readonly authoredAt?: Date;
      readonly pusher?: string;
    },
  ): string;
  /**
   * Someone (the repository's owner unless `pusher` says) pushes `branch`
   * to a commit the repository has, such as another branch's head: one
   * push of every commit it brings, as `git push origin topic:main` makes.
   */
  pushBranch(
    fullName: string,
    branch: string,
    sha: string,
    options?: { readonly pusher?: string },
  ): void;
  /**
   * Someone (the repository's owner unless `actor` says) merges a pull
   * request on GitHub, by `method` (`merge` unless it says). Returns the
   * merge commit's sha: `sha` if given, with those `files`, for a merge
   * made on a real Git remote standing in for GitHub's.
   */
  mergePullRequest(
    fullName: string,
    pullRequest: number,
    options?: {
      readonly actor?: string;
      readonly method?: MergeMethod;
      readonly sha?: string;
      readonly files?: Readonly<Record<string, string>>;
    },
  ): string;
  /**
   * Someone (the repository's owner unless `author` says) comments on an
   * issue or pull request.
   */
  comment(
    fullName: string,
    issue: number,
    body: string,
    options?: { readonly author?: string },
  ): IssueComment;
  /**
   * Someone (the repository's owner unless `author` says) submits a review
   * of a pull request, `COMMENTED` unless `state` says, with a body, inline
   * comments on lines of its diff, or both.
   */
  review(
    fullName: string,
    pullRequest: number,
    review: {
      readonly body?: string;
      readonly comments?: readonly ReviewComment[];
      readonly author?: string;
      readonly state?: string;
    },
  ): Review & { readonly comments: readonly InlineReviewComment[] };
  /**
   * Someone (the comment's author unless `actor` says) edits a comment, a
   * review's body or an inline review comment, by its node id: GitHub
   * keeps the text before as an edit.
   */
  editComment(
    fullName: string,
    nodeId: string,
    body: string,
    options?: { readonly actor?: string },
  ): void;
  /**
   * Someone deletes a version of a comment's text from its history, as
   * GitHub lets a comment's author and maintainers do.
   */
  forgetCommentVersion(fullName: string, nodeId: string, index: number): void;
  /** The reactions on a comment, a review or an inline review comment. */
  reactions(
    fullName: string,
    nodeId: string,
  ): { readonly content: Reaction; readonly user: string }[];
  /** The inline comments of a pull request's reviews, oldest first. */
  reviewComments(
    fullName: string,
    pullRequest: number,
  ): (ReviewComment & { readonly reviewId: number })[];
  /** CI starts on a commit, or on a branch's head commit. */
  startCI(
    fullName: string,
    ref: string,
    options?: {
      readonly name?: string;
      /** The App that reports it; GitHub Actions unless it says. */
      readonly app?: string;
    },
  ): CheckRun;
  /**
   * CI finishes on a commit, or on a branch's head commit: the check run
   * of that name (`CI` by default) completes, started first if need be.
   */
  finishCI(
    fullName: string,
    ref: string,
    options?: {
      readonly conclusion?: CheckRunConclusion;
      readonly name?: string;
      /** The App that reports it; GitHub Actions unless it says. */
      readonly app?: string;
      /** What it says of its result; nothing unless it says. */
      readonly output?: Partial<CheckOutput>;
      /** The job's steps, in turn; one that ran the tests unless it says. */
      readonly steps?: readonly {
        readonly name: string;
        readonly conclusion: CheckRunConclusion;
      }[];
      /** What it uploaded once they had run: each one's zip, by name. */
      readonly artifacts?: Readonly<Record<string, Uint8Array>>;
    },
  ): CheckRun;
  /**
   * Re-runs a failed GitHub Actions check by its id, as GitHub's own page
   * does; false when it is no such check.
   */
  rerunCheck(fullName: string, checkRun: number): boolean;
  /**
   * The Owner protects a branch: the checks named must pass before
   * anything merges into it (none, to lift it).
   */
  requireChecks(
    fullName: string,
    branch: string,
    names: readonly string[],
  ): void;

  /** Someone pushes a tag marking the commit `sha`. */
  pushTag(fullName: string, name: string, sha: string): void;
  /** The repository's tags. */
  tags(fullName: string): Tag[];
  /** The releases published on it, oldest first. */
  releases(fullName: string): Release[];
  /** CI reports a commit status on a commit, or on a branch's head commit. */
  setStatus(
    fullName: string,
    ref: string,
    status: {
      readonly context: string;
      readonly state: CommitStatus["state"];
    },
  ): void;

  /** The runs of its workflows, oldest first, with what each was given. */
  workflowRunsOn(fullName: string): FakeWorkflowRun[];
  /** GitHub Actions moves a run on, or ends it with a conclusion. */
  moveWorkflowRun(
    fullName: string,
    id: number,
    to: { readonly status: WorkflowRun["status"] } | { conclusion: string },
  ): void;

  /**
   * The Owner grants the App more permissions on `fullName`'s installation,
   * which accepts them: such as **Workflows**, or anything granted by
   * mistake. It starts with `appPermissions`.
   */
  grantPermissions(fullName: string, permissions: TokenPermissions): void;

  /** GitHub raises a Security Alert, numbered among those of its kind. */
  openAlert(
    fullName: string,
    alert: Partial<Omit<SecurityAlert, "number" | "htmlUrl">> &
      Pick<SecurityAlert, "kind">,
  ): SecurityAlert;
  /** GitHub closes an alert, as fixed or dismissed; `reopenAlert` undoes it. */
  closeAlert(fullName: string, kind: SecurityAlertKind, number: number): void;
  reopenAlert(fullName: string, kind: SecurityAlertKind, number: number): void;
  /** The repository's Owner turns a kind of alert off, or on again. */
  setAlertsEnabled(
    fullName: string,
    kind: SecurityAlertKind,
    enabled: boolean,
  ): void;

  // For serving the fake over HTTP (`serveFakeGitHub`)
  /** The installation covering `fullName`, if the App is installed there. */
  installationOf(fullName: string): number | undefined;
  /**
   * The repository (`owner/name`) a comment, review or inline review
   * comment is on, by its node id; undefined when there is none.
   */
  repositoryOfNode(nodeId: string): string | undefined;
  /**
   * A comment's text now, and as written then after each edit (null once
   * deleted from its history), by its node id.
   */
  commentHistory(
    fullName: string,
    nodeId: string,
  ): {
    readonly body: string;
    readonly versions: readonly {
      readonly body: string | null;
      readonly at: string;
    }[];
  };
  /**
   * `base...head` on `fullName` as GitHub's compare pages it: with every
   * one of `head`'s own commits, oldest first.
   */
  compare(fullName: string, base: string, head: string): BranchComparison;
  /**
   * GitHub's record of who moved `fullName`'s branches, and how: newest
   * first, as GitHub lists a repository's activity.
   */
  activity(fullName: string): FakeActivity[];
  /** Who merged a pull request, as GitHub records it; null until merged. */
  mergerOf(fullName: string, pullRequest: number): string | null;
  /** `sha` and every commit it descends from, newest first. */
  log(fullName: string, sha: string): Commit[];
  /** A commit's parents. */
  parentsOf(fullName: string, sha: string): readonly string[];
  /**
   * A commit's statuses, newest first; `listCommitStatuses` gives them
   * only once the App is granted **Commit statuses**.
   */
  statuses(fullName: string, sha: string): CommitStatus[];
  /** What an installation was granted: a token minted with none has these. */
  installationPermissions(installationId: number): TokenPermissions;
  /** The repositories an installation covers. */
  installationRepositories(installationId: number): Repository[];
  /**
   * Mints an hour-long installation token, optionally for some repositories
   * and with fewer permissions.
   */
  mintToken(
    installationId: number,
    repositories?: readonly string[],
    permissions?: TokenPermissions,
  ): InstallationToken;
  /**
   * What a token may reach, if the fake minted it and it has neither
   * expired nor been revoked.
   */
  tokenScope(token: string): FakeTokenScope | undefined;
  /** Revokes a token the fake minted: it reaches nothing from now on. */
  revokeToken(token: string): void;
}

/** A workflow's run, with the file, branch and inputs it was started with. */
export interface FakeWorkflowRun extends WorkflowRun {
  readonly file: string;
  readonly ref: string;
  /** The branch's commit when it was started. */
  readonly headSha: string;
  readonly inputs: Readonly<Record<string, string>>;
}

interface PullState {
  readonly head: string;
  headSha: string;
  readonly base: string;
  /** The base branch's commit when it was opened. */
  readonly baseSha: string;
  readonly draft: boolean;
  merged: boolean;
  /** Who merged it, as GitHub records it; null until merged. */
  mergedBy: string | null;
  /** The commit its merge made; undefined until merged. */
  mergeSha?: string;
  /** What it changed, as it was when it merged. */
  mergedFiles?: PullRequestFile[];
  mergedAt?: string;
  /** The commits its merge brought into its base, the merge's own too. */
  brought: ReadonlySet<string>;
  readonly reviews: ReviewRecord[];
}

/** What a comment, a review or an inline review comment keeps. */
interface WrittenRecord {
  readonly id: number;
  /** `IC_…`, `PRR_…` or `PRRC_…`, as GitHub's GraphQL ids are. */
  readonly nodeId: string;
  /** Whoever wrote it: an edit by someone else keeps it. */
  readonly author: string;
  readonly createdAt: string;
  updatedAt: string;
  body: string;
  /** Its text as written, then after each edit; null once deleted. */
  readonly versions: {
    body: string | null;
    readonly editor: string;
    readonly at: string;
  }[];
  readonly reactions: { readonly content: Reaction; readonly user: string }[];
  readonly htmlUrl: string;
}

interface InlineRecord extends WrittenRecord {
  readonly reviewId: number;
  readonly path: string;
  readonly line: number;
}

interface ReviewRecord extends WrittenRecord {
  readonly state: string;
  readonly commitSha: string;
  readonly submittedAt: string;
  readonly comments: InlineRecord[];
}

interface IssueRecord {
  readonly number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  labels: string[];
  readonly author: string;
  readonly comments: WrittenRecord[];
  readonly labelEvents: LabelEvent[];
  /** Its title and body as opened, then after each edit. */
  readonly versions: IssueVersion[];
  updatedAt: string;
  readonly pull?: PullState;
}

/** A commit's place in the history, and what `git log` says of it. */
interface CommitRecord {
  readonly parents: readonly string[];
  readonly message: string;
  readonly author: string;
  readonly authoredAt: string;
  /** Made after every commit with a lower one: the history's order. */
  readonly order: number;
}

/** A workflow run with one job, and all its attempts. */
interface FakeActionsRun {
  readonly id: number;
  readonly headSha: string;
  readonly jobs: WorkflowJob[];
  readonly artifacts: (WorkflowArtifact & { readonly content: Uint8Array })[];
}

interface RepositoryState {
  repository: Repository;
  installationId: number;
  readonly branches: Map<string, string>;
  readonly commits: Set<string>;
  /** Each commit's parents, message, author and time. */
  readonly history: Map<string, CommitRecord>;
  /** Each commit's files: path to text. */
  readonly trees: Map<string, ReadonlyMap<string, string>>;
  /** By lower-cased name. */
  readonly labels: Map<string, FakeLabel>;
  readonly issues: Map<number, IssueRecord>;
  readonly checkRuns: CheckRun[];
  /** GitHub Actions' runs: each fake check is one job of a run of its own. */
  readonly actionsRuns: FakeActionsRun[];
  /** Each commit's statuses, oldest first. */
  readonly statuses: Map<string, CommitStatus[]>;
  /** Each tag's commit. */
  readonly tags: Map<string, string>;
  /** Each release, by its tag. */
  readonly releases: Map<string, Release>;
  /** What each check run says of its result, by its id. */
  readonly checkOutputs: Map<number, CheckOutput>;
  /** Each protected branch's required checks, by branch. */
  readonly requiredChecks: Map<string, readonly string[]>;
  /** The runs of its workflows, oldest first. */
  readonly workflowRuns: FakeWorkflowRun[];
  readonly alerts: { readonly alert: SecurityAlert; open: boolean }[];
  /** The kinds of alert turned off. */
  readonly alertsOff: Set<SecurityAlertKind>;
  /**
   * Who moved each branch, and how, oldest first, with the commits each
   * change brought to it.
   */
  readonly activity: (FakeActivity & {
    readonly brought: ReadonlySet<string>;
  })[];
  nextNumber: number;
}

const noOutput: CheckOutput = {
  title: "",
  summary: "",
  text: "",
  annotations: [],
};

const tokenLifetimeMs = 60 * 60 * 1000;

const notFound = (what: string): GitHubError =>
  new GitHubError(404, `Not Found: ${what}`);
/**
 * Whether `permissions` let a token `level` `permission`, as GitHub grants
 * them: write includes read, and every token may read metadata.
 */
export const grants = (
  permissions: TokenPermissions,
  permission: string,
  level: "read" | "write",
): boolean =>
  (permission === "metadata" && level === "read") ||
  permissions[permission] === "write" ||
  (level === "read" && permissions[permission] === "read");

const unprocessable = (message: string): GitHubError =>
  new GitHubError(422, message);

const linesOf = (text: string): string[] => {
  const lines = text.split("\n");
  return text.endsWith("\n") ? lines.slice(0, -1) : lines;
};

/**
 * The change from `before` to `after` as one hunk replacing every line:
 * not the smallest diff, as GitHub's is, but one of the same form, on
 * whose new lines a review can comment.
 */
const wholeFilePatch = (
  before: string | undefined,
  after: string | undefined,
): string => {
  const old = before === undefined ? [] : linesOf(before);
  const next = after === undefined ? [] : linesOf(after);
  const range = (lines: readonly string[]) =>
    `${String(lines.length === 0 ? 0 : 1)},${String(lines.length)}`;
  return [
    `@@ -${range(old)} +${range(next)} @@`,
    ...old.map((line) => `-${line}`),
    ...next.map((line) => `+${line}`),
  ].join("\n");
};

/**
 * How many lines go and come from `before` to `after`, by their longest
 * common run of lines, as a smallest diff counts them.
 */
const lineChanges = (
  before: string | undefined,
  after: string | undefined,
): { readonly additions: number; readonly deletions: number } => {
  const old = before === undefined ? [] : linesOf(before);
  const next = after === undefined ? [] : linesOf(after);
  let row = new Array<number>(next.length + 1).fill(0);
  for (const line of old) {
    const current = [0];
    next.forEach((other, index) => {
      current.push(
        line === other
          ? (row[index] ?? 0) + 1
          : Math.max(row[index + 1] ?? 0, current[index] ?? 0),
      );
    });
    row = current;
  }
  const common = row[next.length] ?? 0;
  return { additions: next.length - common, deletions: old.length - common };
};

/** `Closes #4`, `fixes #4`, `resolved #4` and the like. */
const closingReferences = (body: string): number[] =>
  [
    ...body.matchAll(
      /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)\b/gi,
    ),
  ].map((match) => Number(match[1]));

export function createFakeGitHub(options: FakeGitHubOptions = {}): FakeGitHub {
  const now = options.now ?? (() => new Date());
  const botLogin = `${options.appSlug ?? "ai-office"}[bot]`;
  /**
   * When something happens to an issue: now, but always after the last,
   * so its labels and versions keep their order however fast they come.
   */
  let lastStamp = 0;
  const stamp = (): string => {
    lastStamp = Math.max(now().getTime(), lastStamp + 1);
    return new Date(lastStamp).toISOString();
  };
  const repositories = new Map<string, RepositoryState>();
  const installations = new Map<string, Installation>();
  const tokens = new Map<string, FakeTokenScope>();
  /** What each installation was granted beyond `appPermissions`. */
  const granted = new Map<number, TokenPermissions>();
  const grantedTo = (installationId: number): TokenPermissions => ({
    ...appPermissions,
    ...granted.get(installationId),
  });
  let nextId = 1;
  const id = (): number => nextId++;
  const newSha = (): string =>
    createHash("sha1")
      .update(`commit ${String(id())}`)
      .digest("hex");

  const stateOf = (fullName: string): RepositoryState => {
    const state = repositories.get(fullName.toLowerCase());
    if (state === undefined) {
      throw notFound(`repository ${fullName}`);
    }
    return state;
  };

  const issueOf = (state: RepositoryState, number: number): IssueRecord => {
    const issue = state.issues.get(number);
    if (issue === undefined) {
      throw notFound(`issue #${String(number)}`);
    }
    return issue;
  };

  const pullOf = (
    state: RepositoryState,
    number: number,
  ): IssueRecord & { pull: PullState } => {
    const issue = state.issues.get(number);
    if (issue?.pull === undefined) {
      throw notFound(`pull request #${String(number)}`);
    }
    return issue as IssueRecord & { pull: PullState };
  };

  /** A branch's head, or the commit itself. */
  const resolveRef = (state: RepositoryState, ref: string): string => {
    const sha = state.branches.get(ref) ?? (state.commits.has(ref) ? ref : "");
    if (sha === "") {
      throw unprocessable(`No commit found for ref ${ref}`);
    }
    return sha;
  };

  const treeOf = (
    state: RepositoryState,
    ref: string,
  ): ReadonlyMap<string, string> =>
    state.trees.get(resolveRef(state, ref)) ?? new Map<string, string>();

  /** The files a pull request changes: its base's files against its head's. */
  const pullFiles = (
    state: RepositoryState,
    pull: PullState,
  ): PullRequestFile[] => {
    const base = treeOf(state, pull.base);
    const head = treeOf(state, pull.headSha);
    return [...new Set([...base.keys(), ...head.keys()])]
      .sort()
      .filter((path) => base.get(path) !== head.get(path))
      .map((path) => ({
        path,
        status: !base.has(path)
          ? "added"
          : !head.has(path)
            ? "removed"
            : "modified",
        patch: wholeFilePatch(base.get(path), head.get(path)),
        ...lineChanges(base.get(path), head.get(path)),
      }));
  };

  const htmlUrl = (state: RepositoryState, path: string): string =>
    `${state.repository.htmlUrl}/${path}`;

  let nextOrder = 0;
  /** Records a commit with its parents and files. */
  const addCommit = (
    state: RepositoryState,
    sha: string,
    commit: Omit<CommitRecord, "order">,
    tree: ReadonlyMap<string, string>,
  ): void => {
    state.commits.add(sha);
    state.trees.set(sha, tree);
    if (!state.history.has(sha)) {
      state.history.set(sha, { ...commit, order: nextOrder++ });
    }
  };

  const toCommit = (state: RepositoryState, sha: string): Commit => {
    const record = state.history.get(sha);
    return {
      sha,
      message: record?.message ?? "",
      author: record?.author ?? state.repository.owner,
      authoredAt: record?.authoredAt ?? new Date(0).toISOString(),
      htmlUrl: htmlUrl(state, `commit/${sha}`),
    };
  };

  /** `sha` and every commit it descends from. */
  const ancestry = (state: RepositoryState, sha: string): Set<string> => {
    const seen = new Set<string>();
    const pending = [sha];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      if (!seen.has(next)) {
        seen.add(next);
        pending.push(...(state.history.get(next)?.parents ?? []));
      }
    }
    return seen;
  };

  /** A branch's head, or the commit itself; a 404 when it is neither. */
  const commitOf = (state: RepositoryState, ref: string): string => {
    const sha = state.branches.get(ref) ?? (state.commits.has(ref) ? ref : "");
    if (sha === "") {
      throw notFound(`No commit found for ${ref}`);
    }
    return sha;
  };

  const tagsOf = (state: RepositoryState): Tag[] =>
    [...state.tags].map(([name, sha]) => ({ name, sha }));

  /** The latest status of each context. */
  const latestStatuses = (
    statuses: readonly CommitStatus[],
  ): CommitStatus[] => [
    ...new Map(statuses.map((status) => [status.context, status])).values(),
  ];

  const byOrder =
    (state: RepositoryState) =>
    (a: string, b: string): number =>
      (state.history.get(a)?.order ?? 0) - (state.history.get(b)?.order ?? 0);

  /** `base...head`, with every one of `head`'s own commits. */
  const compare = (
    state: RepositoryState,
    base: string,
    head: string,
  ): BranchComparison => {
    const from = ancestry(state, commitOf(state, base));
    const to = ancestry(state, commitOf(state, head));
    const shared = [...from].filter((sha) => to.has(sha));
    // The common ancestor no other common ancestor descends from: in these
    // histories, the newest.
    const [mergeBase] = shared.sort(byOrder(state)).slice(-1);
    if (mergeBase === undefined) {
      throw notFound(`No common ancestor between ${base} and ${head}`);
    }
    const ahead = [...to].filter((sha) => !from.has(sha));
    return {
      aheadBy: ahead.length,
      behindBy: [...from].filter((sha) => !to.has(sha)).length,
      mergeBase: toCommit(state, mergeBase),
      commits: ahead.sort(byOrder(state)).map((sha) => toCommit(state, sha)),
    };
  };

  const addLabel = (state: RepositoryState, name: string): string => {
    const known = state.labels.get(name.toLowerCase());
    if (known !== undefined) {
      return known.name;
    }
    // GitHub creates a label that is added before it exists.
    state.labels.set(name.toLowerCase(), {
      name,
      color: "ededed",
      description: "",
    });
    return name;
  };

  const labelIssue = (
    state: RepositoryState,
    number: number,
    labels: readonly string[],
    actor: string,
  ): string[] => {
    const issue = issueOf(state, number);
    for (const label of labels) {
      const name = addLabel(state, label);
      if (!issue.labels.includes(name)) {
        issue.labels.push(name);
        issue.labelEvents.push({
          action: "labeled",
          label: name,
          actor,
          createdAt: stamp(),
        });
      }
    }
    return [...issue.labels];
  };

  const unlabelIssue = (
    state: RepositoryState,
    number: number,
    label: string,
    actor: string,
  ): void => {
    const issue = issueOf(state, number);
    const removed = issue.labels.find(
      (name) => name.toLowerCase() === label.toLowerCase(),
    );
    if (removed === undefined) {
      return;
    }
    issue.labels = issue.labels.filter((name) => name !== removed);
    issue.labelEvents.push({
      action: "unlabeled",
      label: removed,
      actor,
      createdAt: stamp(),
    });
  };

  const toIssue = (state: RepositoryState, issue: IssueRecord): Issue => ({
    number: issue.number,
    title: issue.title,
    body: issue.body,
    state: issue.state,
    labels: [...issue.labels],
    author: issue.author,
    htmlUrl: htmlUrl(
      state,
      `${issue.pull === undefined ? "issues" : "pull"}/${String(issue.number)}`,
    ),
    ...(issue.author === botLogin ? { byApp: true } : {}),
    createdAt: issue.versions[0]?.at ?? "",
    updatedAt: issue.updatedAt,
  });

  /** A new comment, review or inline review comment, written now. */
  const written = (
    kind: "IC" | "PRR" | "PRRC",
    author: string,
    body: string,
    url: (id: number) => string,
  ): WrittenRecord => {
    const writtenId = id();
    const at = stamp();
    return {
      id: writtenId,
      nodeId: `${kind}_${String(writtenId)}`,
      author,
      createdAt: at,
      updatedAt: at,
      body,
      versions: [{ body, editor: author, at }],
      reactions: [],
      htmlUrl: url(writtenId),
    };
  };

  /** Someone edits what was written: GitHub keeps each version. */
  const rewrite = (
    record: WrittenRecord,
    body: string,
    editor: string,
  ): void => {
    if (record.body === body) {
      return;
    }
    const at = stamp();
    record.body = body;
    record.updatedAt = at;
    record.versions.push({ body, editor, at });
  };

  /** Every comment, review and inline review comment on the repository. */
  const writtenOn = (state: RepositoryState): WrittenRecord[] =>
    [...state.issues.values()].flatMap((issue) => [
      ...issue.comments,
      ...(issue.pull?.reviews ?? []).flatMap((review) => [
        review,
        ...review.comments,
      ]),
    ]);

  const nodeOf = (state: RepositoryState, nodeId: string): WrittenRecord => {
    const record = writtenOn(state).find((each) => each.nodeId === nodeId);
    if (record === undefined) {
      throw notFound(`comment ${nodeId}`);
    }
    return record;
  };

  const toComment = (record: WrittenRecord): IssueComment => ({
    id: record.id,
    nodeId: record.nodeId,
    body: record.body,
    author: record.author,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    htmlUrl: record.htmlUrl,
  });

  const toReview = (record: ReviewRecord): Review => ({
    id: record.id,
    nodeId: record.nodeId,
    body: record.body,
    state: record.state,
    author: record.author,
    submittedAt: record.submittedAt,
    commitSha: record.commitSha,
    htmlUrl: record.htmlUrl,
  });

  const toInline = (record: InlineRecord): InlineReviewComment => ({
    id: record.id,
    nodeId: record.nodeId,
    reviewId: record.reviewId,
    path: record.path,
    line: record.line,
    body: record.body,
    author: record.author,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    htmlUrl: record.htmlUrl,
  });

  /** Whether `record`'s text was written or edited at or after `since`. */
  const changedSince = (
    record: WrittenRecord,
    since: string | undefined,
  ): boolean =>
    since === undefined || Date.parse(record.updatedAt) >= Date.parse(since);

  /**
   * A review of a pull request, by `author`: GitHub takes inline comments
   * only on lines of the diff.
   */
  const submitReview = (
    repo: RepositoryState,
    pullRequest: number,
    input: {
      readonly body: string;
      readonly comments: readonly ReviewComment[];
      readonly author: string;
      readonly state: string;
      readonly commitSha?: string | undefined;
    },
  ): ReviewRecord => {
    const issue = pullOf(repo, pullRequest);
    const pull = toPullRequest(repo, issue);
    const files = pullFiles(repo, issue.pull);
    const head = treeOf(repo, issue.pull.headSha);
    for (const comment of input.comments) {
      const file = files.find(({ path }) => path === comment.path);
      const lines = linesOf(head.get(comment.path) ?? "").length;
      if (
        file === undefined ||
        file.status === "removed" ||
        !Number.isInteger(comment.line) ||
        comment.line < 1 ||
        comment.line > lines
      ) {
        throw unprocessable(
          "Unprocessable Entity: Pull request review thread line must be part of the diff",
        );
      }
    }
    const base = written(
      "PRR",
      input.author,
      input.body,
      (reviewId) => `${pull.htmlUrl}#pullrequestreview-${String(reviewId)}`,
    );
    const review: ReviewRecord = {
      ...base,
      state: input.state,
      commitSha: input.commitSha ?? pull.head.sha,
      submittedAt: base.createdAt,
      comments: input.comments.map((comment) => ({
        ...written(
          "PRRC",
          input.author,
          comment.body,
          (commentId) => `${pull.htmlUrl}#discussion_r${String(commentId)}`,
        ),
        reviewId: base.id,
        path: comment.path,
        line: comment.line,
      })),
    };
    issue.pull.reviews.push(review);
    return review;
  };

  const toPullRequest = (
    state: RepositoryState,
    issue: IssueRecord & { pull: PullState },
  ): PullRequest => {
    const { pull } = issue;
    // An open pull request follows its branch.
    const branchHead = state.branches.get(pull.head);
    if (issue.state === "open" && branchHead !== undefined) {
      pull.headSha = branchHead;
    }
    return {
      number: issue.number,
      title: issue.title,
      body: issue.body,
      state: issue.state,
      merged: pull.merged,
      ...(pull.mergeSha === undefined ? {} : { mergeSha: pull.mergeSha }),
      draft: pull.draft,
      author: issue.author,
      head: { name: pull.head, sha: pull.headSha },
      base: pull.base,
      baseSha: pull.baseSha,
      htmlUrl: htmlUrl(state, `pull/${String(issue.number)}`),
    };
  };

  const alertOf = (
    state: RepositoryState,
    kind: SecurityAlertKind,
    number: number,
  ) => {
    const found = state.alerts.find(
      ({ alert }) => alert.kind === kind && alert.number === number,
    );
    if (found === undefined) {
      throw notFound(`alert ${String(number)}`);
    }
    return found;
  };

  /** No commit: the `before` of a push that made its branch. */
  const noCommit = "0".repeat(40);

  /** Records who moved `branch` from `before` to `after`, and how. */
  const recordActivity = (
    state: RepositoryState,
    change: Omit<FakeActivity, "id" | "at">,
  ): void => {
    // A push that makes its branch is known to bring only its own commit,
    // as nothing says where the branch split off.
    const before =
      change.before === noCommit ? undefined : ancestry(state, change.before);
    state.activity.push({
      ...change,
      id: id(),
      at: stamp(),
      brought: new Set(
        before === undefined
          ? [change.after]
          : [...ancestry(state, change.after)].filter(
              (sha) => !before.has(sha),
            ),
      ),
    });
  };

  /**
   * Merges a pull request, as `actor`: GitHub's merge, by the App or by
   * someone on GitHub. Returns the merge commit's sha.
   */
  const merge = (
    repo: RepositoryState,
    pullRequest: number,
    options: {
      readonly method: MergeMethod;
      readonly sha?: string;
      readonly title?: string;
      readonly actor: string;
      /** The merge commit, when a real Git remote made it. */
      readonly made?: {
        readonly sha: string;
        readonly files: Readonly<Record<string, string>>;
      };
    },
  ): string => {
    const { method, sha, title, actor, made } = options;
    const issue = pullOf(repo, pullRequest);
    const current = toPullRequest(repo, issue);
    if (current.state !== "open") {
      throw new GitHubError(405, "Pull Request is not mergeable");
    }
    if (sha !== undefined && sha !== current.head.sha) {
      throw new GitHubError(
        409,
        "Head branch was modified. Review and try the merge again.",
      );
    }
    const merged = made?.sha ?? newSha();
    const baseSha = resolveRef(repo, current.base);
    issue.pull.mergedFiles = pullFiles(repo, issue.pull);
    addCommit(
      repo,
      merged,
      {
        // A squash or a rebase leaves one parent; a merge, two.
        parents: method === "merge" ? [baseSha, current.head.sha] : [baseSha],
        message:
          title ??
          `Merge pull request #${String(pullRequest)} from ${current.head.name}`,
        author: repo.repository.owner,
        authoredAt: stamp(),
      },
      made === undefined
        ? treeOf(repo, current.head.sha)
        : new Map(Object.entries(made.files)),
    );
    repo.branches.set(current.base, merged);
    const onBase = ancestry(repo, baseSha);
    issue.pull.merged = true;
    issue.pull.mergedBy = actor;
    issue.pull.mergeSha = merged;
    issue.pull.mergedAt = repo.history.get(merged)?.authoredAt ?? stamp();
    issue.pull.brought = new Set(
      [...ancestry(repo, merged)].filter((each) => !onBase.has(each)),
    );
    issue.state = "closed";
    recordActivity(repo, {
      branch: current.base,
      before: baseSha,
      after: merged,
      actor,
      type: "pr_merge",
    });
    if (current.base === repo.repository.defaultBranch) {
      for (const number of closingReferences(issue.body)) {
        const referenced = repo.issues.get(number);
        if (referenced !== undefined && referenced.pull === undefined) {
          referenced.state = "closed";
        }
      }
    }
    return merged;
  };

  const openIssue = (
    state: RepositoryState,
    input: {
      readonly title: string;
      readonly body?: string | undefined;
      readonly labels?: readonly string[] | undefined;
      readonly author: string;
      readonly pull?: PullState;
    },
  ): IssueRecord => {
    if (input.title.trim() === "") {
      throw unprocessable("Validation Failed: title is missing");
    }
    const issue: IssueRecord = {
      number: state.nextNumber++,
      title: input.title,
      body: input.body ?? "",
      state: "open",
      labels: [],
      author: input.author,
      comments: [],
      labelEvents: [],
      versions: [
        {
          title: input.title,
          body: input.body ?? "",
          author: input.author,
          byApp: input.author === botLogin,
          at: stamp(),
        },
      ],
      updatedAt: stamp(),
      ...(input.pull === undefined ? {} : { pull: input.pull }),
    };
    state.issues.set(issue.number, issue);
    labelIssue(state, issue.number, input.labels ?? [], input.author);
    return issue;
  };

  const startedJob = (
    jobId: number,
    runId: number,
    attempt: number,
    name: string,
  ): WorkflowJob => ({
    id: jobId,
    runId,
    attempt,
    name,
    conclusion: null,
    startedAt: stamp(),
    completedAt: null,
    steps: [],
  });

  const workflowRunWith = (
    state: RepositoryState,
    job: number,
  ): FakeActionsRun | undefined =>
    state.actionsRuns.find(({ jobs }) => jobs.some(({ id }) => id === job));

  /** The job's steps run, it uploads its artifacts, and it ends. */
  const finishJob = (
    state: RepositoryState,
    job: number,
    conclusion: CheckRunConclusion,
    steps: readonly {
      readonly name: string;
      readonly conclusion: CheckRunConclusion;
    }[],
    artifacts: Readonly<Record<string, Uint8Array>>,
  ): void => {
    const run = workflowRunWith(state, job);
    const at = run?.jobs.findIndex((each) => each.id === job) ?? -1;
    const started = run?.jobs[at];
    if (run === undefined || started === undefined) {
      return;
    }
    const ran = steps.map((step) => ({ ...step, completedAt: stamp() }));
    for (const [name, content] of Object.entries(artifacts)) {
      run.artifacts.push({
        id: id(),
        name,
        bytes: content.length,
        expired: false,
        createdAt: stamp(),
        content,
      });
    }
    run.jobs[at] = {
      ...started,
      conclusion,
      steps: ran,
      completedAt: stamp(),
    };
  };

  const checkRun = (
    state: RepositoryState,
    ref: string,
    name: string,
    app: string,
  ): { run: CheckRun; index: number } => {
    const sha = resolveRef(state, ref);
    const index = state.checkRuns.findIndex(
      (run) => run.headSha === sha && run.name === name && run.app === app,
    );
    const existing = state.checkRuns[index];
    if (existing !== undefined) {
      return { run: existing, index };
    }
    const runId = id();
    const run: CheckRun = {
      id: runId,
      name,
      status: "in_progress",
      conclusion: null,
      headSha: sha,
      htmlUrl: `${state.repository.htmlUrl}/runs/${String(runId)}`,
      app,
    };
    state.checkRuns.push(run);
    if (app === actionsAppSlug) {
      state.actionsRuns.push({
        id: runId,
        headSha: sha,
        jobs: [startedJob(runId, runId, 1, name)],
        artifacts: [],
      });
    }
    return { run, index: state.checkRuns.length - 1 };
  };

  /**
   * Re-runs a failed GitHub Actions check, as GitHub does: a new check run
   * takes the failed one's place. False when it is no such check.
   */
  const rerun = (state: RepositoryState, checkRun: number): boolean => {
    const index = state.checkRuns.findIndex(
      ({ id: known }) => known === checkRun,
    );
    const failed = state.checkRuns[index];
    if (failed?.app !== actionsAppSlug || failed.status !== "completed") {
      return false;
    }
    const runId = id();
    state.checkRuns[index] = {
      ...failed,
      id: runId,
      status: "in_progress",
      conclusion: null,
      htmlUrl: `${state.repository.htmlUrl}/runs/${String(runId)}`,
    };
    const run = workflowRunWith(state, checkRun);
    const last = run?.jobs.at(-1);
    if (run !== undefined && last !== undefined) {
      run.jobs.push(startedJob(runId, run.id, last.attempt + 1, last.name));
    }
    return true;
  };

  const mayUseActions = (
    state: RepositoryState,
    level: "read" | "write",
  ): void => {
    if (!grants(grantedTo(state.installationId), "actions", level)) {
      throw new GitHubError(403, "Resource not accessible by integration");
    }
  };

  const toWorkflowRun = (run: FakeWorkflowRun): WorkflowRun => ({
    id: run.id,
    title: run.title,
    status: run.status,
    conclusion: run.conclusion,
    createdAt: run.createdAt,
    htmlUrl: run.htmlUrl,
  });

  const mintToken = (
    installationId: number,
    repositoryNames?: readonly string[],
    permissions?: TokenPermissions,
  ): InstallationToken => {
    const covered = [...repositories.values()].filter(
      (state) => state.installationId === installationId,
    );
    if (
      ![...installations.values()].some(
        ({ id: known }) => known === installationId,
      )
    ) {
      throw notFound(`installation ${String(installationId)}`);
    }
    // Names without the owner, as GitHub takes them.
    const scoped = repositoryNames?.map((name) => {
      const state = covered.find(
        ({ repository }) =>
          repository.name.toLowerCase() === name.toLowerCase(),
      );
      if (state === undefined) {
        throw unprocessable(
          `There is at least one repository that does not exist or is not accessible to the parent installation: ${name}`,
        );
      }
      return state.repository.fullName.toLowerCase();
    });
    // A token can have no more than the installation was granted.
    for (const [permission, level] of Object.entries(permissions ?? {})) {
      if (!grants(grantedTo(installationId), permission, level)) {
        throw unprocessable(
          "The permissions requested are not granted to this installation.",
        );
      }
    }
    const token: InstallationToken = {
      token: `ghs_fake${randomBytes(16).toString("hex")}`,
      expiresAt: new Date(now().getTime() + tokenLifetimeMs),
    };
    tokens.set(token.token, {
      installationId,
      ...(scoped === undefined ? {} : { repositories: scoped }),
      ...(permissions === undefined ? {} : { permissions: { ...permissions } }),
      expiresAt: token.expiresAt,
    });
    return token;
  };

  /** The App's calls, acting as its bot. */
  const repository = (fullName: string): RepositoryClient => {
    const state = (): RepositoryState => stateOf(fullName);
    // Every call is asynchronous, as GitHub's are, and fails as they do.
    const run = <Result>(work: () => Result): Promise<Result> =>
      Promise.resolve().then(work);

    /** The repository, to a connection the Owner granted **Actions**. */
    const actionsState = (): RepositoryState => {
      const repo = state();
      if (!grants(grantedTo(repo.installationId), "actions", "read")) {
        throw new GitHubError(403, "Resource not accessible by integration");
      }
      return repo;
    };
    const actionsRun = (workflowRun: number): FakeActionsRun => {
      const found = actionsState().actionsRuns.find(
        (each) => each.id === workflowRun,
      );
      if (found === undefined) {
        throw notFound(`workflow run ${String(workflowRun)}`);
      }
      return found;
    };

    return {
      fullName,
      get: () => run(() => ({ ...state().repository })),
      installationToken: () =>
        run(() => {
          const { installationId, repository: repo } = state();
          return mintToken(
            installationId,
            [repo.name],
            writingPermissions(grantedTo(installationId)),
          );
        }),
      readOnlyToken: () =>
        run(() => {
          const { installationId, repository: repo } = state();
          return mintToken(installationId, [repo.name], readOnlyPermissions);
        }),
      revokeToken: (token) =>
        run(() => {
          tokens.delete(token);
        }),

      createIssue: ({ title, body, labels }) =>
        run(() => {
          const repo = state();
          return toIssue(
            repo,
            openIssue(repo, { title, body, labels, author: botLogin }),
          );
        }),
      getIssue: (number) =>
        run(() => toIssue(state(), issueOf(state(), number))),
      listIssues: ({ labels = [], state: wanted = "open", since } = {}) =>
        run(() => {
          const repo = state();
          return [...repo.issues.values()]
            .filter(
              (issue) =>
                issue.pull === undefined &&
                (wanted === "all" || issue.state === wanted) &&
                (since === undefined || issue.updatedAt >= since) &&
                labels.every((label) =>
                  issue.labels.some(
                    (name) => name.toLowerCase() === label.toLowerCase(),
                  ),
                ),
            )
            .sort((a, b) => b.number - a.number)
            .map((issue) => toIssue(repo, issue));
        }),
      closeIssue: (number) =>
        run(() => {
          const repo = state();
          const issue = issueOf(repo, number);
          issue.state = "closed";
          issue.updatedAt = stamp();
          return toIssue(repo, issue);
        }),

      ensureLabel: ({ name, color, description }) =>
        run(() => {
          const repo = state();
          if (!/^[0-9a-f]{6}$/i.test(color)) {
            throw unprocessable("Validation Failed: color is invalid");
          }
          if (!repo.labels.has(name.toLowerCase())) {
            repo.labels.set(name.toLowerCase(), {
              name,
              color,
              description: description ?? "",
            });
          }
        }),
      renameLabel: (name, { name: newName, color, description }) =>
        run(() => {
          const repo = state();
          const label = repo.labels.get(name.toLowerCase());
          if (label === undefined) {
            return false;
          }
          if (
            newName.toLowerCase() !== name.toLowerCase() &&
            repo.labels.has(newName.toLowerCase())
          ) {
            throw unprocessable("Validation Failed: already_exists");
          }
          if (color !== undefined && !/^[0-9a-f]{6}$/i.test(color)) {
            throw unprocessable("Validation Failed: color is invalid");
          }
          repo.labels.delete(name.toLowerCase());
          repo.labels.set(newName.toLowerCase(), {
            name: newName,
            color: color ?? label.color,
            description: description ?? label.description,
          });
          // Its issues keep it, under its new name, with no label event.
          for (const issue of repo.issues.values()) {
            issue.labels = issue.labels.map((each) =>
              each === label.name ? newName : each,
            );
          }
          return true;
        }),
      addLabels: (issue, labels) =>
        run(() => labelIssue(state(), issue, labels, botLogin)),
      removeLabel: (issue, label) =>
        run(() => {
          unlabelIssue(state(), issue, label, botLogin);
        }),
      labelEvents: (issue) =>
        run(() => issueOf(state(), issue).labelEvents.map((e) => ({ ...e }))),
      issueVersions: (issue) =>
        run(() => issueOf(state(), issue).versions.map((v) => ({ ...v }))),

      createComment: (issue, body) =>
        run(() => {
          const record = issueOf(state(), issue);
          if (body.trim() === "") {
            throw unprocessable("Validation Failed: body is missing");
          }
          const comment = written("IC", botLogin, body, (commentId) =>
            htmlUrl(
              state(),
              `${record.pull === undefined ? "issues" : "pull"}/${String(issue)}#issuecomment-${String(commentId)}`,
            ),
          );
          record.comments.push(comment);
          return toComment(comment);
        }),
      listComments: (issue, { since } = {}) =>
        run(() =>
          issueOf(state(), issue)
            .comments.filter((comment) => changedSince(comment, since))
            .map(toComment),
        ),
      updateComment: (commentId, body) =>
        run(() => {
          const comment = [...state().issues.values()]
            .flatMap(({ comments: onIssue }) => onIssue)
            .find(({ id: known }) => known === commentId);
          if (comment === undefined) {
            throw notFound(`comment ${String(commentId)}`);
          }
          if (body.trim() === "") {
            throw unprocessable("Validation Failed: body is missing");
          }
          rewrite(comment, body, botLogin);
          return toComment(comment);
        }),

      getBranch: (name) =>
        run(() => {
          const sha = state().branches.get(name);
          return sha === undefined ? undefined : { name, sha };
        }),
      createBranch: (name, sha) =>
        run(() => {
          const repo = state();
          if (repo.branches.has(name)) {
            throw unprocessable("Reference already exists");
          }
          if (!repo.commits.has(sha)) {
            throw unprocessable("Object does not exist");
          }
          repo.branches.set(name, sha);
          return { name, sha };
        }),
      deleteBranch: (name) =>
        run(() => {
          const repo = state();
          if (!repo.branches.delete(name)) {
            throw unprocessable("Reference does not exist");
          }
        }),
      listBranches: (prefix = "") =>
        run(() =>
          [...state().branches]
            .filter(([name]) => name.startsWith(prefix))
            .map(([name, sha]): Branch => ({ name, sha }))
            .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
        ),
      isEmpty: () => run(() => state().branches.size === 0),
      createFirstFile: ({ path, content, message }) =>
        run(() => {
          const repo = state();
          const branch = repo.repository.defaultBranch;
          if (
            repo.branches.has(branch) &&
            treeOf(repo, branch).get(path) !== undefined
          ) {
            throw unprocessable('Invalid request. "sha" wasn\'t supplied.');
          }
          const parent = repo.branches.get(branch);
          const sha = newSha();
          addCommit(
            repo,
            sha,
            {
              parents: parent === undefined ? [] : [parent],
              message,
              author: botLogin,
              authoredAt: stamp(),
            },
            new Map([
              ...(parent === undefined ? [] : treeOf(repo, parent)),
              [path, content],
            ]),
          );
          repo.branches.set(branch, sha);
          recordActivity(repo, {
            branch,
            before: parent ?? noCommit,
            after: sha,
            actor: botLogin,
            type: "push",
          });
        }),
      compareBranches: (base, head) =>
        run((): BranchComparison => {
          const comparison = compare(state(), base, head);
          return {
            ...comparison,
            commits: comparison.commits.slice(-maxComparedCommits),
          };
        }),

      listCommits: (ref, limit = maxListedCommits) =>
        run(() => {
          const repo = state();
          return [...ancestry(repo, resolveRef(repo, ref))]
            .map((sha): HistoryCommit => ({
              ...toCommit(repo, sha),
              parents: [...(repo.history.get(sha)?.parents ?? [])],
            }))
            .sort(
              (a, b) =>
                (repo.history.get(b.sha)?.order ?? 0) -
                (repo.history.get(a.sha)?.order ?? 0),
            )
            .slice(0, Math.min(limit, maxListedCommits));
        }),

      createPullRequest: ({ title, body, head, base, draft }) =>
        run(() => {
          const repo = state();
          const headSha = repo.branches.get(head);
          const baseSha = repo.branches.get(base);
          if (headSha === undefined || baseSha === undefined) {
            throw unprocessable(
              `Validation Failed: ${headSha === undefined ? "head" : "base"} is invalid`,
            );
          }
          if (headSha === baseSha) {
            throw unprocessable(
              `Validation Failed: No commits between ${base} and ${head}`,
            );
          }
          const open = [...repo.issues.values()].some(
            (issue) =>
              issue.state === "open" &&
              issue.pull?.head === head &&
              issue.pull.base === base,
          );
          if (open) {
            throw unprocessable(
              `Validation Failed: A pull request already exists for ${head}.`,
            );
          }
          const issue = openIssue(repo, {
            title,
            body,
            author: botLogin,
            pull: {
              head,
              headSha,
              base,
              baseSha,
              draft: draft ?? false,
              merged: false,
              mergedBy: null,
              brought: new Set(),
              reviews: [],
            },
          });
          return toPullRequest(
            repo,
            issue as IssueRecord & { pull: PullState },
          );
        }),
      getPullRequest: (number) =>
        run(() => toPullRequest(state(), pullOf(state(), number))),
      closePullRequest: (number) =>
        run(() => {
          const repo = state();
          const issue = pullOf(repo, number);
          toPullRequest(repo, issue);
          issue.state = "closed";
          return toPullRequest(repo, issue);
        }),
      updatePullRequest: (number, { title, body }) =>
        run(() => {
          const repo = state();
          const issue = pullOf(repo, number);
          issue.title = title ?? issue.title;
          issue.body = body ?? issue.body;
          issue.updatedAt = stamp();
          return toPullRequest(repo, issue);
        }),
      listPullRequestFiles: (pullRequest) =>
        run(() => {
          const repo = state();
          const issue = pullOf(repo, pullRequest);
          toPullRequest(repo, issue);
          return issue.pull.mergedFiles ?? pullFiles(repo, issue.pull);
        }),
      compareCommits: (base, head) =>
        run(() => {
          const repo = state();
          const [from, to] = [base, head].map((ref) => {
            if (!repo.commits.has(ref)) {
              throw notFound(`commit ${ref}`);
            }
            return repo.trees.get(ref) ?? new Map<string, string>();
          }) as [ReadonlyMap<string, string>, ReadonlyMap<string, string>];
          return [...new Set([...from.keys(), ...to.keys()])]
            .sort()
            .filter((path) => from.get(path) !== to.get(path))
            .map((path) => ({
              path,
              status: !from.has(path)
                ? "added"
                : !to.has(path)
                  ? "removed"
                  : "modified",
              ...lineChanges(from.get(path), to.get(path)),
              patch: wholeFilePatch(from.get(path), to.get(path)),
            }));
        }),
      listPullRequests: ({ state: wanted = "open", head } = {}) =>
        run(() => {
          const repo = state();
          return [...repo.issues.values()]
            .filter(
              (issue): issue is IssueRecord & { pull: PullState } =>
                issue.pull !== undefined &&
                (wanted === "all" || issue.state === wanted) &&
                (head === undefined || issue.pull.head === head),
            )
            .sort((a, b) => b.number - a.number)
            .map((issue) => toPullRequest(repo, issue));
        }),

      getFileContent: (path, ref) => run(() => treeOf(state(), ref).get(path)),
      listDirectory: (path, ref) =>
        run(() => {
          const tree = treeOf(state(), ref);
          const prefix = path === "" ? "" : `${path.replace(/\/+$/, "")}/`;
          const entries = new Map<string, DirectoryEntry>();
          for (const file of tree.keys()) {
            if (!file.startsWith(prefix)) {
              continue;
            }
            const [name = "", ...rest] = file.slice(prefix.length).split("/");
            entries.set(name, {
              name,
              path: `${prefix}${name}`,
              type: rest.length === 0 ? "file" : "dir",
            });
          }
          return entries.size === 0
            ? undefined
            : [...entries.values()].sort((a, b) =>
                a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
              );
        }),

      listFiles: (ref) => run(() => [...treeOf(state(), ref).keys()].sort()),

      createReview: (pullRequest, { body, comments = [], commitSha }) =>
        run(() => {
          if (body.trim() === "") {
            throw unprocessable("Validation Failed: a review needs a body");
          }
          return toReview(
            submitReview(state(), pullRequest, {
              body,
              comments,
              author: botLogin,
              state: "COMMENTED",
              commitSha,
            }),
          );
        }),
      listReviews: (pullRequest) =>
        run(() => pullOf(state(), pullRequest).pull.reviews.map(toReview)),
      listReviewComments: (pullRequest, { since } = {}) =>
        run(() =>
          pullOf(state(), pullRequest)
            .pull.reviews.flatMap(({ comments }) => comments)
            .filter((comment) => changedSince(comment, since))
            .map(toInline),
        ),

      commentAsCreated: (nodeId) =>
        run(() => {
          const [created] = nodeOf(state(), nodeId).versions;
          return created?.body ?? null;
        }),
      react: (nodeId, reaction) =>
        run(() => {
          const { reactions } = nodeOf(state(), nodeId);
          // GitHub keeps one of each reaction by each user.
          const given = new Set(
            reactions.map(({ content, user }) => `${content} ${user}`),
          );
          if (!given.has(`${reaction} ${botLogin}`)) {
            reactions.push({ content: reaction, user: botLogin });
          }
        }),

      mergePullRequest: (pullRequest, { method, sha, title }) =>
        run(() => ({
          sha: merge(state(), pullRequest, {
            method,
            ...(sha === undefined ? {} : { sha }),
            ...(title === undefined ? {} : { title }),
            actor: botLogin,
          }),
        })),

      lastCommitChanging: (path, ref) =>
        run(() => {
          const repo = state();
          const at = (sha: string): string | undefined =>
            repo.trees.get(sha)?.get(path);
          // As `git log -1 -- <path>` simplifies history: from a commit
          // whose file is as one of its parents', go on from that parent.
          let sha = commitOf(repo, ref);
          for (;;) {
            const here = at(sha);
            const parents = repo.history.get(sha)?.parents ?? [];
            if (parents.length === 0) {
              return here === undefined ? undefined : toCommit(repo, sha);
            }
            const same = parents.find((parent) => at(parent) === here);
            if (same === undefined) {
              return toCommit(repo, sha);
            }
            sha = same;
          }
        }),

      mergedPullRequestOf: (sha) =>
        run((): MergedPullRequest | undefined => {
          const repo = state();
          if (!repo.commits.has(sha)) {
            throw unprocessable(`No commit found for SHA: ${sha}`);
          }
          const issue = [...repo.issues.values()]
            .sort((a, b) => a.number - b.number)
            .find(
              ({ pull }) =>
                pull?.merged === true &&
                pull.base === repo.repository.defaultBranch &&
                pull.brought.has(sha),
            );
          return issue?.pull === undefined
            ? undefined
            : {
                number: issue.number,
                base: issue.pull.base,
                mergedBy: issue.pull.mergedBy,
                htmlUrl: htmlUrl(repo, `pull/${String(issue.number)}`),
              };
        }),

      pusherOf: (sha, branch) =>
        run(
          () =>
            state()
              .activity.filter(
                (change) =>
                  change.type === "push" &&
                  change.branch === branch &&
                  change.brought.has(sha),
              )
              .at(-1)?.actor,
        ),

      listCheckRuns: (ref) =>
        run(() => {
          const repo = state();
          const sha = resolveRef(repo, ref);
          return repo.checkRuns
            .filter((check) => check.headSha === sha)
            .map((check) => ({ ...check }));
        }),

      checkOutput: (checkRun) =>
        run(() => {
          const repo = state();
          if (!repo.checkRuns.some(({ id: known }) => known === checkRun)) {
            throw notFound(`check run ${String(checkRun)}`);
          }
          return repo.checkOutputs.get(checkRun) ?? noOutput;
        }),
      rerunFailedChecks: (checkRuns) =>
        run(() => {
          const repo = state();
          return grants(grantedTo(repo.installationId), "actions", "write")
            ? checkRuns.filter((checkRun) => rerun(repo, checkRun))
            : [];
        }),

      listWorkflowRuns: (since) =>
        run(() => {
          const repo = actionsState();
          return repo.actionsRuns
            .filter(
              ({ jobs }) =>
                Date.parse(jobs[0]?.startedAt ?? "") >= since.getTime(),
            )
            .map(({ id: runId, headSha, jobs }) => {
              const last = jobs.at(-1);
              return {
                id: runId,
                headSha,
                attempt: last?.attempt ?? 1,
                completed: last?.conclusion !== null,
                htmlUrl: `${repo.repository.htmlUrl}/actions/runs/${String(runId)}`,
                updatedAt: last?.completedAt ?? last?.startedAt ?? "",
              };
            })
            .reverse();
        }),
      workflowJob: (checkRun) =>
        run(() => {
          const job = workflowRunWith(actionsState(), checkRun)?.jobs.find(
            (each) => each.id === checkRun,
          );
          if (job === undefined) {
            throw notFound(`job ${String(checkRun)}`);
          }
          return job;
        }),
      listWorkflowJobs: (workflowRun) =>
        run(() => [...actionsRun(workflowRun).jobs]),
      listArtifacts: (workflowRun) =>
        run(() =>
          actionsRun(workflowRun).artifacts.map((artifact) => ({
            id: artifact.id,
            name: artifact.name,
            bytes: artifact.bytes,
            expired: artifact.expired,
            createdAt: artifact.createdAt,
          })),
        ),
      downloadArtifact: (artifact) =>
        run(() => {
          const found = actionsState()
            .actionsRuns.flatMap(({ artifacts }) => artifacts)
            .find((each) => each.id === artifact);
          if (found === undefined) {
            throw notFound(`artifact ${String(artifact)}`);
          }
          return found.content;
        }),

      requiredChecks: (branch) =>
        run(() => {
          const repo = state();
          if (!repo.branches.has(branch)) {
            throw notFound(`branch ${branch}`);
          }
          return [...(repo.requiredChecks.get(branch) ?? [])];
        }),
      listCommitStatuses: (sha) =>
        run(() => {
          const repo = state();
          return grants(grantedTo(repo.installationId), "statuses", "read")
            ? latestStatuses(repo.statuses.get(resolveRef(repo, sha)) ?? [])
            : undefined;
        }),

      listTags: () => run(() => tagsOf(state())),
      getTag: (name) =>
        run(() => {
          const sha = state().tags.get(name);
          return sha === undefined ? undefined : { name, sha };
        }),
      createTag: (name, sha) =>
        run(() => {
          const repo = state();
          if (repo.tags.has(name)) {
            throw unprocessable("Reference already exists");
          }
          if (!repo.commits.has(sha)) {
            throw unprocessable("Object does not exist");
          }
          repo.tags.set(name, sha);
          return { name, sha };
        }),
      getRelease: (tag) =>
        run(() => {
          const release = state().releases.get(tag);
          return release === undefined ? undefined : { ...release };
        }),
      createRelease: ({ tag, name, body, sha }) =>
        run(() => {
          const repo = state();
          if (repo.releases.has(tag)) {
            throw unprocessable("Validation Failed: already_exists");
          }
          // GitHub makes a tag that does not exist; one that does stays.
          if (!repo.tags.has(tag)) {
            repo.tags.set(tag, resolveRef(repo, sha));
          }
          const release: Release = {
            tag,
            name,
            body,
            htmlUrl: htmlUrl(repo, `releases/tag/${tag}`),
          };
          repo.releases.set(tag, release);
          return { ...release };
        }),
      pullRequestsLanded: (since, head) =>
        run(() => {
          const repo = state();
          const before =
            since === null
              ? new Set<string>()
              : ancestry(repo, commitOf(repo, since));
          const commits = new Map(
            [...ancestry(repo, commitOf(repo, head))]
              .filter((sha) => !before.has(sha))
              .map((sha) => [sha, repo.history.get(sha)?.parents[0]]),
          );
          const chain = firstParents(commits, head);
          return [...repo.issues.values()]
            .filter(({ pull }) => {
              const sha = pull?.mergeSha;
              return (
                sha != null &&
                commits.has(sha) &&
                (pull?.base === repo.repository.defaultBranch || chain.has(sha))
              );
            })
            .map(({ number, title, body }) => ({
              number,
              title,
              body,
              htmlUrl: htmlUrl(repo, `pull/${String(number)}`),
            }))
            .sort((a, b) => a.number - b.number);
        }),

      pullRequestsMergedSince: (since) =>
        run(() => {
          const repo = state();
          return [...repo.issues.values()]
            .flatMap(({ number, title, body, pull }): RecentlyMerged[] =>
              pull?.mergedAt === undefined ||
              pull.mergeSha === undefined ||
              pull.base !== repo.repository.defaultBranch ||
              Date.parse(pull.mergedAt) < since.getTime()
                ? []
                : [
                    {
                      number,
                      title,
                      body,
                      htmlUrl: htmlUrl(repo, `pull/${String(number)}`),
                      mergedAt: pull.mergedAt,
                      mergeSha: pull.mergeSha,
                    },
                  ],
            )
            .sort((a, b) => a.mergedAt.localeCompare(b.mergedAt));
        }),

      mayRunWorkflows: () =>
        run(() =>
          grants(grantedTo(state().installationId), "actions", "write"),
        ),
      runWorkflow: (file, { ref, inputs }) =>
        run(() => {
          const repo = state();
          mayUseActions(repo, "write");
          const text = treeOf(repo, ref).get(`.github/workflows/${file}`);
          if (text === undefined) {
            throw notFound(`workflow ${file}`);
          }
          if (!text.includes("workflow_dispatch")) {
            throw unprocessable(
              "Workflow does not have 'workflow_dispatch' trigger",
            );
          }
          const unexpected = Object.keys(inputs).filter(
            (name) => !new RegExp(`^\\s+${name}:`, "m").test(text),
          );
          if (unexpected.length > 0) {
            throw unprocessable(
              `Unexpected inputs provided: ${JSON.stringify(unexpected)}`,
            );
          }
          // As GitHub fills in `run-name`, or else names it after the file's.
          const name =
            /^run-name:\s*(.+)$/m.exec(text)?.[1] ??
            /^name:\s*(.+)$/m.exec(text)?.[1] ??
            file;
          const runId = id();
          const headSha = resolveRef(repo, ref);
          const jobId = id();
          // Its job is a check on the branch's newest commit, as on GitHub.
          repo.checkRuns.push({
            id: jobId,
            name: "deploy",
            status: "in_progress",
            conclusion: null,
            headSha,
            htmlUrl: `${repo.repository.htmlUrl}/actions/runs/${String(runId)}/job/${String(jobId)}`,
            app: actionsAppSlug,
          });
          repo.actionsRuns.push({
            id: runId,
            headSha,
            jobs: [startedJob(jobId, runId, 1, "deploy")],
            artifacts: [],
          });
          repo.workflowRuns.push({
            headSha,
            id: runId,
            title: name
              .replaceAll(/^["']|["']$/g, "")
              .replaceAll(
                /\$\{\{\s*inputs\.([\w-]+)\s*\}\}/g,
                (_all, input: string) => inputs[input] ?? "",
              ),
            status: "queued",
            conclusion: null,
            createdAt: now().toISOString(),
            htmlUrl: `${repo.repository.htmlUrl}/actions/runs/${String(runId)}`,
            file,
            ref,
            inputs: { ...inputs },
          });
        }),
      workflowRuns: (file, { since, headSha }) =>
        run(() => {
          const repo = state();
          mayUseActions(repo, "read");
          return repo.workflowRuns
            .filter(
              (each) =>
                each.file === file &&
                (headSha === undefined || each.headSha === headSha) &&
                // GitHub compares whole seconds.
                (since === undefined ||
                  Date.parse(each.createdAt) >=
                    Math.floor(since.getTime() / 1000) * 1000),
            )
            .map(toWorkflowRun)
            .reverse();
        }),
      workflowRun: (runId) =>
        run(() => {
          const repo = state();
          mayUseActions(repo, "read");
          const found = repo.workflowRuns.find((each) => each.id === runId);
          if (found === undefined) {
            throw notFound(`workflow run ${String(runId)}`);
          }
          return toWorkflowRun(found);
        }),

      securityAlerts: (kind) =>
        run((): SecurityAlertsRead => {
          const repo = state();
          if (
            !grants(
              grantedTo(repo.installationId),
              securityAlertPermissions[kind],
              "read",
            )
          ) {
            return { status: "not_permitted" };
          }
          return repo.alertsOff.has(kind)
            ? { status: "turned_off" }
            : {
                status: "read",
                alerts: repo.alerts
                  .filter(({ alert, open }) => open && alert.kind === kind)
                  .map(({ alert }) => ({ ...alert })),
              };
        }),
    };
  };

  return {
    botLogin,

    installations: () =>
      Promise.resolve([...installations.values()].map((i) => ({ ...i }))),
    repositories: () =>
      Promise.resolve(
        [...repositories.values()].map(({ repository: repo }) => ({
          ...repo,
        })),
      ),
    repository,

    installRepository(
      fullName,
      { defaultBranch = "main", private: isPrivate = true, empty = false } = {},
    ) {
      const [owner = "", name = ""] = fullName.split("/");
      if (repositories.has(fullName.toLowerCase())) {
        throw new Error(`${fullName} is already installed.`);
      }
      let installation = installations.get(owner.toLowerCase());
      if (installation === undefined) {
        installation = {
          id: id(),
          account: owner,
          repositorySelection: "selected",
          htmlUrl: `https://github.com/settings/installations/${owner}`,
        };
        installations.set(owner.toLowerCase(), installation);
      }
      const repository: Repository = {
        id: id(),
        fullName,
        owner,
        name,
        defaultBranch,
        private: isPrivate,
        htmlUrl: `https://github.com/${fullName}`,
      };
      const initial = newSha();
      const state: RepositoryState = {
        repository,
        installationId: installation.id,
        branches: new Map(empty ? [] : [[defaultBranch, initial]]),
        commits: new Set(),
        history: new Map(),
        trees: new Map(),
        labels: new Map(),
        issues: new Map(),
        checkRuns: [],
        statuses: new Map(),
        tags: new Map(),
        releases: new Map(),
        checkOutputs: new Map(),
        actionsRuns: [],
        requiredChecks: new Map(),
        workflowRuns: [],
        alerts: [],
        alertsOff: new Set(),
        activity: [],
        nextNumber: 1,
      };
      if (!empty) {
        addCommit(
          state,
          initial,
          {
            parents: [],
            message: "Initial commit",
            author: owner,
            authoredAt: stamp(),
          },
          new Map(),
        );
      }
      repositories.set(fullName.toLowerCase(), state);
      return { ...repository };
    },

    uninstallRepository(fullName) {
      stateOf(fullName);
      repositories.delete(fullName.toLowerCase());
    },

    createIssue(fullName, { title, body, labels, author }) {
      const state = stateOf(fullName);
      return toIssue(
        state,
        openIssue(state, {
          title,
          body,
          labels,
          author: author ?? state.repository.owner,
        }),
      );
    },

    editIssue(fullName, number, { title, body }, { actor } = {}) {
      const state = stateOf(fullName);
      const issue = issueOf(state, number);
      // GitHub keeps no version for an edit that changes nothing.
      if (
        (title ?? issue.title) === issue.title &&
        (body ?? issue.body) === issue.body
      ) {
        return toIssue(state, issue);
      }
      issue.title = title ?? issue.title;
      issue.body = body ?? issue.body;
      const author = actor ?? issue.author;
      issue.versions.push({
        title: issue.title,
        body: issue.body,
        author,
        byApp: author === botLogin,
        at: stamp(),
      });
      return toIssue(state, issue);
    },

    forgetIssueVersion(fullName, number, index) {
      const issue = issueOf(stateOf(fullName), number);
      const version = issue.versions[index];
      if (version !== undefined) {
        issue.versions[index] = { ...version, body: null };
      }
    },

    setLabel(fullName, issue, label, { actor } = {}) {
      const state = stateOf(fullName);
      labelIssue(state, issue, [label], actor ?? state.repository.owner);
    },

    removeLabel(fullName, issue, label, { actor } = {}) {
      const state = stateOf(fullName);
      unlabelIssue(state, issue, label, actor ?? state.repository.owner);
    },

    labels(fullName) {
      return [...stateOf(fullName).labels.values()].map((label) => ({
        ...label,
      }));
    },

    pushCommit(
      fullName,
      branch,
      { sha = newSha(), files = {}, message, author, authoredAt, pusher } = {},
    ) {
      const state = stateOf(fullName);
      const previous = state.branches.get(branch);
      const parent =
        previous ?? state.branches.get(state.repository.defaultBranch);
      const tree = new Map(
        parent === undefined ? [] : (state.trees.get(parent) ?? []),
      );
      for (const [path, text] of Object.entries(files)) {
        if (text === null) {
          tree.delete(path);
        } else {
          tree.set(path, text);
        }
      }
      addCommit(
        state,
        sha,
        {
          parents: parent === undefined || parent === sha ? [] : [parent],
          message: message ?? `Update ${branch}`,
          author: author ?? state.repository.owner,
          authoredAt: authoredAt?.toISOString() ?? stamp(),
        },
        tree,
      );
      state.branches.set(branch, sha);
      recordActivity(state, {
        branch,
        before: previous ?? noCommit,
        after: sha,
        actor: pusher ?? state.repository.owner,
        type: "push",
      });
      return sha;
    },

    pushBranch(fullName, branch, sha, { pusher } = {}) {
      const state = stateOf(fullName);
      if (!state.commits.has(sha)) {
        throw unprocessable(`No commit found for SHA: ${sha}`);
      }
      const previous = state.branches.get(branch);
      state.branches.set(branch, sha);
      recordActivity(state, {
        branch,
        before: previous ?? noCommit,
        after: sha,
        actor: pusher ?? state.repository.owner,
        type: "push",
      });
    },

    mergePullRequest(
      fullName,
      pullRequest,
      { actor, method = "merge", sha, files = {} } = {},
    ) {
      const state = stateOf(fullName);
      return merge(state, pullRequest, {
        method,
        actor: actor ?? state.repository.owner,
        ...(sha === undefined ? {} : { made: { sha, files } }),
      });
    },

    comment(fullName, issue, body, { author } = {}) {
      const state = stateOf(fullName);
      const record = issueOf(state, issue);
      if (body.trim() === "") {
        throw unprocessable("Validation Failed: body is missing");
      }
      const comment = written(
        "IC",
        author ?? state.repository.owner,
        body,
        (commentId) =>
          htmlUrl(
            state,
            `${record.pull === undefined ? "issues" : "pull"}/${String(issue)}#issuecomment-${String(commentId)}`,
          ),
      );
      record.comments.push(comment);
      return toComment(comment);
    },

    review(fullName, pullRequest, { body = "", comments = [], author, state }) {
      const repo = stateOf(fullName);
      if (body.trim() === "" && comments.length === 0) {
        throw unprocessable("Validation Failed: a review needs a body");
      }
      const review = submitReview(repo, pullRequest, {
        body,
        comments,
        author: author ?? repo.repository.owner,
        state: state ?? "COMMENTED",
      });
      return { ...toReview(review), comments: review.comments.map(toInline) };
    },

    editComment(fullName, nodeId, body, { actor } = {}) {
      const record = nodeOf(stateOf(fullName), nodeId);
      rewrite(record, body, actor ?? record.author);
    },

    forgetCommentVersion(fullName, nodeId, index) {
      const version = nodeOf(stateOf(fullName), nodeId).versions[index];
      if (version !== undefined) {
        version.body = null;
      }
    },

    reactions(fullName, nodeId) {
      return nodeOf(stateOf(fullName), nodeId).reactions.map((reaction) => ({
        ...reaction,
      }));
    },

    reviewComments(fullName, pullRequest) {
      return pullOf(stateOf(fullName), pullRequest).pull.reviews.flatMap(
        ({ id: reviewId, comments }) =>
          comments.map(({ path, line, body }) => ({
            path,
            line,
            body,
            reviewId,
          })),
      );
    },

    startCI(fullName, ref, { name = "CI", app = actionsAppSlug } = {}) {
      return { ...checkRun(stateOf(fullName), ref, name, app).run };
    },

    finishCI(
      fullName,
      ref,
      {
        conclusion = "success",
        name = "CI",
        app = actionsAppSlug,
        output = {},
        steps = [{ name: "Run the tests", conclusion }],
        artifacts = {},
      } = {},
    ) {
      const state = stateOf(fullName);
      const { run, index } = checkRun(state, ref, name, app);
      state.checkOutputs.set(run.id, { ...noOutput, ...output });
      finishJob(state, run.id, conclusion, steps, artifacts);
      const finished: CheckRun = { ...run, status: "completed", conclusion };
      state.checkRuns[index] = finished;
      return { ...finished };
    },

    rerunCheck(fullName, checkRun) {
      return rerun(stateOf(fullName), checkRun);
    },

    requireChecks(fullName, branch, names) {
      stateOf(fullName).requiredChecks.set(branch, [...names]);
    },

    pushTag(fullName, name, sha) {
      const state = stateOf(fullName);
      state.tags.set(name, resolveRef(state, sha));
    },

    tags(fullName) {
      return tagsOf(stateOf(fullName));
    },

    releases(fullName) {
      return [...stateOf(fullName).releases.values()].map((release) => ({
        ...release,
      }));
    },

    setStatus(fullName, ref, status) {
      const state = stateOf(fullName);
      const sha = resolveRef(state, ref);
      state.statuses.set(sha, [
        ...(state.statuses.get(sha) ?? []),
        { ...status, url: null },
      ]);
    },

    workflowRunsOn(fullName) {
      return stateOf(fullName).workflowRuns.map((run) => ({ ...run }));
    },
    moveWorkflowRun(fullName, runId, to) {
      const state = stateOf(fullName);
      const { workflowRuns } = state;
      const index = workflowRuns.findIndex((run) => run.id === runId);
      const run = workflowRuns[index];
      if (run === undefined) {
        throw notFound(`workflow run ${String(runId)}`);
      }
      workflowRuns[index] =
        "status" in to
          ? { ...run, status: to.status }
          : { ...run, status: "completed", conclusion: to.conclusion };
      const check = state.checkRuns.findIndex(({ htmlUrl }) =>
        htmlUrl.startsWith(`${run.htmlUrl}/job/`),
      );
      const job = state.checkRuns[check];
      if ("conclusion" in to && job !== undefined) {
        const conclusion = to.conclusion as CheckRunConclusion;
        state.checkRuns[check] = { ...job, status: "completed", conclusion };
        finishJob(state, job.id, conclusion, [], {});
      }
    },

    grantPermissions(fullName, permissions) {
      const { installationId } = stateOf(fullName);
      granted.set(installationId, {
        ...granted.get(installationId),
        ...permissions,
      });
    },

    openAlert(fullName, { kind, ...given }) {
      const state = stateOf(fullName);
      const number =
        state.alerts.filter(({ alert }) => alert.kind === kind).length + 1;
      const alert: SecurityAlert = {
        severity: "high",
        package:
          kind === "dependency" ? { ecosystem: "npm", name: "lodash" } : null,
        rule: kind === "dependency" ? null : "js/sql-injection",
        path: kind === "dependency" ? "package.json" : "src/basket.ts",
        line: kind === "dependency" ? null : 1,
        summary: "Prototype pollution",
        fixedVersion: null,
        ...given,
        kind,
        number,
        htmlUrl: htmlUrl(
          state,
          `security/${kind === "dependency" ? "dependabot" : "code-scanning"}/${String(number)}`,
        ),
      };
      state.alerts.push({ alert, open: true });
      return alert;
    },
    closeAlert(fullName, kind, number) {
      alertOf(stateOf(fullName), kind, number).open = false;
    },
    reopenAlert(fullName, kind, number) {
      alertOf(stateOf(fullName), kind, number).open = true;
    },
    setAlertsEnabled(fullName, kind, enabled) {
      const { alertsOff } = stateOf(fullName);
      if (enabled) {
        alertsOff.delete(kind);
      } else {
        alertsOff.add(kind);
      }
    },

    installationOf(fullName) {
      return repositories.get(fullName.toLowerCase())?.installationId;
    },

    commentHistory(fullName, nodeId) {
      const record = nodeOf(stateOf(fullName), nodeId);
      return {
        body: record.body,
        versions: record.versions.map(({ body, at }) => ({ body, at })),
      };
    },

    repositoryOfNode(nodeId) {
      return [...repositories.values()].find((state) =>
        writtenOn(state).some((each) => each.nodeId === nodeId),
      )?.repository.fullName;
    },

    compare(fullName, base, head) {
      return compare(stateOf(fullName), base, head);
    },

    activity(fullName) {
      return stateOf(fullName)
        .activity.map(
          ({ id, branch, before, after, actor, type, at }): FakeActivity => ({
            id,
            branch,
            before,
            after,
            actor,
            type,
            at,
          }),
        )
        .reverse();
    },

    mergerOf(fullName, pullRequest) {
      return pullOf(stateOf(fullName), pullRequest).pull.mergedBy;
    },

    log(fullName, sha) {
      const state = stateOf(fullName);
      return [...ancestry(state, commitOf(state, sha))]
        .sort(byOrder(state))
        .reverse()
        .map((each) => toCommit(state, each));
    },

    parentsOf(fullName, sha) {
      return stateOf(fullName).history.get(sha)?.parents ?? [];
    },

    statuses(fullName, sha) {
      return [...(stateOf(fullName).statuses.get(sha) ?? [])].reverse();
    },

    installationPermissions: grantedTo,

    installationRepositories(installationId) {
      return [...repositories.values()]
        .filter((state) => state.installationId === installationId)
        .map(({ repository: repo }) => ({ ...repo }));
    },

    mintToken,

    tokenScope(token) {
      const scope = tokens.get(token);
      return scope !== undefined && scope.expiresAt > now() ? scope : undefined;
    },

    revokeToken(token) {
      tokens.delete(token);
    },
  };
}
