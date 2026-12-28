// What AI Office needs from GitHub (PRD FR-6, FR-70; ADR 0002), in its own
// terms. The GitHub App client (`createGitHubApp`) and the fake GitHub
// (`createFakeGitHub`) both implement these, and the contract suite holds
// them to the same behaviour.
//
// Repositories are named `owner/name`, as GitHub does; names are matched
// without regard to case, as GitHub matches them.

/** An installation of the App on a user's or organisation's account. */
export interface Installation {
  readonly id: number;
  /** The login of the account it is installed on. */
  readonly account: string;
  /** Whether it covers every repository of the account or chosen ones. */
  readonly repositorySelection: "all" | "selected";
  /**
   * Its page on GitHub, where repositories are added to it; absent when
   * the connection has none, as an access token does not.
   */
  readonly htmlUrl?: string;
}

export interface Repository {
  /** GitHub's id: it survives a rename, unlike the name. */
  readonly id: number;
  /** `owner/name`. */
  readonly fullName: string;
  readonly owner: string;
  readonly name: string;
  readonly defaultBranch: string;
  readonly private: boolean;
  readonly htmlUrl: string;
}

export type IssueState = "open" | "closed";

export interface Issue {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly state: IssueState;
  readonly labels: readonly string[];
  /** The login of whoever opened it. */
  readonly author: string;
  readonly htmlUrl: string;
  /** AI Office filed it itself, as its App or its access token's user. */
  readonly byApp?: boolean;
  readonly createdAt?: string;
  /** When it, its labels or its comments last changed. */
  readonly updatedAt?: string;
}

/** The two kinds of Security Alert AI Office reads (Security alerts PRD). */
export type SecurityAlertKind = "dependency" | "code_scanning";

export type SecurityAlertSeverity = "critical" | "high" | "medium" | "low";

/**
 * An open alert GitHub raised on a repository (Security alerts PRD,
 * FR-342). Its texts are untrusted: an advisory's author, or whoever wrote
 * the code it is about, wrote them.
 */
export interface SecurityAlert {
  readonly kind: SecurityAlertKind;
  /** Its number, unique among the repository's alerts of its kind. */
  readonly number: number;
  readonly severity: SecurityAlertSeverity;
  /** The package it is in, with its ecosystem; null for code scanning. */
  readonly package: {
    readonly ecosystem: string;
    readonly name: string;
  } | null;
  /** The code-scanning rule that raised it; null for a dependency's. */
  readonly rule: string | null;
  /** The file it is in: the manifest naming the package, or the code. */
  readonly path: string | null;
  /** The line in that file, for code scanning. */
  readonly line: number | null;
  /** What it says is wrong, in a sentence. */
  readonly summary: string;
  /** The first version without the flaw, where GitHub gives one. */
  readonly fixedVersion: string | null;
  readonly htmlUrl: string;
}

/**
 * What reading one kind of alert came to (FR-343): the open ones; or that
 * the App (or access token) may not read them; or that GitHub has them
 * turned off, or has never run them, on the repository.
 */
export type SecurityAlertsRead =
  | { readonly status: "read"; readonly alerts: readonly SecurityAlert[] }
  | { readonly status: "not_permitted" }
  | { readonly status: "turned_off" };

/**
 * One version of an issue's text: as it was opened, then after each edit
 * of its title or body. AI Office works the version the Owner approved,
 * not whatever the issue says now (PRD FR-8; pen-test finding P1-5).
 */
export interface IssueVersion {
  readonly title: string;
  /**
   * Null when GitHub no longer has it: its edit was deleted from the
   * issue's history, or is older than the history GitHub gives.
   */
  readonly body: string | null;
  /** The login of whoever wrote it: the issue's author, then each editor. */
  readonly author: string;
  /** Whether the App wrote it, as it does an issue it files. */
  readonly byApp: boolean;
  /** When it was written. */
  readonly at: string;
}

/** Someone added or removed a label on an issue or pull request. */
export interface LabelEvent {
  readonly action: "labeled" | "unlabeled";
  readonly label: string;
  /** The login of whoever added or removed it. */
  readonly actor: string;
  readonly createdAt: string;
}

export interface IssueComment {
  readonly id: number;
  /** GitHub's global id, for its GraphQL API (`IC_…`). */
  readonly nodeId: string;
  readonly body: string;
  /** The login of whoever wrote it: an edit by someone else keeps it. */
  readonly author: string;
  readonly createdAt: string;
  /** When its text last changed: its `createdAt` until it is edited. */
  readonly updatedAt: string;
  /** The comment on its issue's (or pull request's) page. */
  readonly htmlUrl: string;
}

export interface Branch {
  readonly name: string;
  /** The commit the branch points at. */
  readonly sha: string;
}

/** A commit, as a branch's history shows it. */
export interface Commit {
  readonly sha: string;
  /** Its whole message: the subject line, then any body and trailers. */
  readonly message: string;
  /** Its author's name, as Git records it (the Owner's, ADR 0002). */
  readonly author: string;
  /** When it was authored, as an ISO time. */
  readonly authoredAt: string;
  /** The commit's page on GitHub. */
  readonly htmlUrl: string;
}

/** A commit in a branch's history, with the commits it was made on. */
export interface HistoryCommit extends Commit {
  /** The first is the branch's own; a merge has the merged one's second. */
  readonly parents: readonly string[];
}

/** The most commits `listCommits` gives. */
export const maxListedCommits = 100;

/**
 * How a branch stands against another, as GitHub compares `base...head`
 * (and `git rev-list --left-right --count base...head` counts).
 */
export interface BranchComparison {
  /** Commits on `head` that `base` does not have. */
  readonly aheadBy: number;
  /** Commits on `base` that `head` does not have. */
  readonly behindBy: number;
  /** The newest commit both have: where `head` split off `base`. */
  readonly mergeBase: Commit;
  /**
   * `head`'s own commits (those `base` does not have), oldest first: the
   * newest `maxComparedCommits` of them when it has more.
   */
  readonly commits: readonly Commit[];
}

/** The most of a branch's own commits `compareBranches` gives. */
export const maxComparedCommits = 100;

export interface PullRequest {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly state: IssueState;
  readonly merged: boolean;
  /** The commit its merge made on the base branch; only once merged. */
  readonly mergeSha?: string;
  readonly draft: boolean;
  readonly author: string;
  readonly head: Branch;
  /** The branch it merges into. */
  readonly base: string;
  /** The commit of that branch it was opened, or last compared, against. */
  readonly baseSha?: string;
  readonly htmlUrl: string;
}

/** A comment on one line of a pull request's diff. */
export interface ReviewComment {
  readonly path: string;
  /** The line in the new version of the file. */
  readonly line: number;
  readonly body: string;
}

/**
 * An inline comment on a pull request's diff, as GitHub lists them: the
 * comments of every review, a reply in a thread included.
 */
export interface InlineReviewComment {
  readonly id: number;
  /** GitHub's global id, for its GraphQL API (`PRRC_…`). */
  readonly nodeId: string;
  /** The review it belongs to. */
  readonly reviewId: number | null;
  readonly path: string;
  /** The line in the new version of the file; null once it is outdated. */
  readonly line: number | null;
  readonly body: string;
  /** The login of whoever wrote it: an edit by someone else keeps it. */
  readonly author: string;
  readonly createdAt: string;
  /** When its text last changed: its `createdAt` until it is edited. */
  readonly updatedAt: string;
  readonly htmlUrl: string;
}

/** The reactions AI Office gives: 👀, to an Owner Comment it acts on. */
export type Reaction = "eyes";

export interface Review {
  readonly id: number;
  /** GitHub's global id, for its GraphQL API (`PRR_…`). */
  readonly nodeId: string;
  readonly body: string;
  /** GitHub's review state, such as `COMMENTED` or `APPROVED`. */
  readonly state: string;
  readonly author: string;
  /** When it was submitted; null while it is pending. */
  readonly submittedAt: string | null;
  /** The commit it reviewed. */
  readonly commitSha: string;
  /** The review on the pull request's page. */
  readonly htmlUrl: string;
}

/**
 * A merged pull request, with who merged it as GitHub records it: never a
 * commit's author, which anyone can write (ADR 0014).
 */
export interface MergedPullRequest {
  readonly number: number;
  /** The branch it merged into. */
  readonly base: string;
  /**
   * The login of whoever merged it: the App's (`<slug>[bot]`) when AI
   * Office merged it; null when GitHub does not say.
   */
  readonly mergedBy: string | null;
  readonly htmlUrl: string;
}

/** A file a pull request changes, as GitHub compares its branches. */
export interface PullRequestFile {
  /** Its path in the new version (the old one, if it was removed). */
  readonly path: string;
  readonly status:
    | "added"
    | "removed"
    | "modified"
    | "renamed"
    | "copied"
    | "changed"
    | "unchanged";
  /** Its path before it was renamed or copied. */
  readonly previousPath?: string;
  /**
   * The change as unified diff hunks (from `@@`, without file headers);
   * null when GitHub gives none, as for a binary file or a huge diff.
   */
  readonly patch: string | null;
  /**
   * The lines it adds and removes, as GitHub counts them (Scorecards PRD,
   * FR-123's changed-lines limit). GitHub always gives them; a file made
   * without them is counted from its patch.
   */
  readonly additions?: number;
  readonly deletions?: number;
}

/** A file changed between two commits, with how many lines changed. */
export interface ComparedFile {
  readonly path: string;
  readonly status: PullRequestFile["status"];
  readonly additions: number;
  readonly deletions: number;
  /**
   * The change as unified diff hunks (from `@@`, without file headers);
   * null when GitHub gives none, as for a binary file or a huge diff.
   */
  readonly patch: string | null;
}

/** An entry in a repository's directory. */
export interface DirectoryEntry {
  /** Its name in the directory. */
  readonly name: string;
  /** Its path from the repository's top. */
  readonly path: string;
  readonly type: "file" | "dir" | "symlink" | "submodule";
}

export type CheckRunConclusion =
  | "success"
  | "failure"
  | "neutral"
  | "cancelled"
  | "skipped"
  | "timed_out"
  | "action_required"
  | "stale";

export interface CheckRun {
  readonly id: number;
  readonly name: string;
  readonly status: "queued" | "in_progress" | "completed";
  /** Null until it has completed. */
  readonly conclusion: CheckRunConclusion | null;
  readonly headSha: string;
  /** The check run's page on GitHub. */
  readonly htmlUrl: string;
  /**
   * The slug of the GitHub App that reported it: `github-actions` for a
   * GitHub Actions job. Absent when GitHub does not say.
   */
  readonly app?: string;
}

/** The slug of the App that reports GitHub Actions' jobs as check runs. */
export const actionsAppSlug = "github-actions";

/** A GitHub Actions workflow run, as its latest attempt stands. */
export interface ActionsRun {
  readonly id: number;
  /** The commit it ran for. */
  readonly headSha: string;
  /** How many times it was run: 1, until something is re-run. */
  readonly attempt: number;
  readonly completed: boolean;
  /** The run's page on GitHub. */
  readonly htmlUrl: string;
  readonly updatedAt: string;
}

/** One job of one attempt of a workflow run. Its id is its check run's. */
export interface WorkflowJob {
  readonly id: number;
  readonly runId: number;
  readonly attempt: number;
  readonly name: string;
  /** Null until it has completed. */
  readonly conclusion: CheckRunConclusion | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly steps: readonly {
    readonly name: string;
    readonly conclusion: CheckRunConclusion | null;
    readonly completedAt: string | null;
  }[];
}

/** What a workflow run uploaded, in any of its attempts. */
export interface WorkflowArtifact {
  readonly id: number;
  readonly name: string;
  /** The size of its zip archive. */
  readonly bytes: number;
  /** GitHub deleted what was in it. */
  readonly expired: boolean;
  readonly createdAt: string;
}

/** A place in a file a check run points at. */
export interface CheckAnnotation {
  readonly path: string;
  readonly line: number;
  readonly title: string;
  readonly message: string;
}

/**
 * What a check run says of its result. Anyone whose code CI runs can write
 * it, so it is untrusted text.
 */
export interface CheckOutput {
  readonly title: string;
  readonly summary: string;
  readonly text: string;
  /** Its first hundred annotations. */
  readonly annotations: readonly CheckAnnotation[];
}

/** A commit status: what CI that reports no check runs says of a commit. */
export interface CommitStatus {
  readonly context: string;
  readonly state: "success" | "pending" | "failure" | "error";
  /** Where it says more; null when it gives no page. */
  readonly url: string | null;
}

/** A tag, and the commit it marks: an annotated tag's own commit. */
export interface Tag {
  readonly name: string;
  readonly sha: string;
}

/** A GitHub release, published on its tag. */
export interface Release {
  readonly tag: string;
  readonly name: string;
  readonly body: string;
  readonly htmlUrl: string;
}

/** A pull request merged into the default branch, for a release's notes. */
export interface LandedPullRequest {
  readonly number: number;
  /** As whoever opened it wrote it: untrusted text. */
  readonly title: string;
  readonly body: string;
  readonly htmlUrl: string;
}

/** A pull request merged into the default branch lately, and when. */
export interface RecentlyMerged extends LandedPullRequest {
  /** When it merged, as an ISO time. */
  readonly mergedAt: string;
  /** The commit its merge made. */
  readonly mergeSha: string;
}

/**
 * One run of a GitHub Actions workflow (Deployments PRD, FR-442). GitHub
 * says no more of the inputs it was started with than its title does, when
 * the workflow's `run-name` holds them.
 */
export interface WorkflowRun {
  readonly id: number;
  /** Its title: the workflow's `run-name`, filled in. */
  readonly title: string;
  /**
   * `waiting` while a protection rule of its GitHub Environment holds it,
   * such as a reviewer who has not approved it.
   */
  readonly status: "queued" | "in_progress" | "waiting" | "completed";
  /** GitHub's word for how it ended, such as `success`; null until then. */
  readonly conclusion: string | null;
  readonly createdAt: string;
  readonly htmlUrl: string;
}

/** What an installation token may do, by permission (`contents`, …). */
export type TokenPermissions = Readonly<Record<string, "read" | "write">>;

/**
 * The repository permissions the AI Office GitHub App is registered with,
 * and all it needs (PRD FR-70; the setup guide,
 * `docs/processes/setting-up-a-floor.md`, lists them). Every call
 * `RepositoryClient` makes needs one of these: the fake GitHub served over
 * HTTP refuses a call its token's permissions do not cover, as GitHub
 * does. `metadata` is granted to every App.
 */
export const appPermissions: TokenPermissions = {
  metadata: "read",
  contents: "write",
  issues: "write",
  pull_requests: "write",
  checks: "read",
};

/** What the Owner may also grant the App, each to read and write. */
export const optionalPermissions = ["workflows", "actions"] as const;

/**
 * What the App's own token asks for, the one that pushes, merges, labels
 * and comments: `appPermissions`, and the optional permissions only when
 * the Owner granted them, as the setup guide offers: **Workflows**, so
 * Agents may change CI (W1-2), and **Actions**, so a failed check on the
 * default branch may be re-run (Merge Watch PRD, FR-204) and the workflow
 * the Owner chose may deploy (ADR 0031). Nothing else the
 * installation was granted is asked for.
 */
export function writingPermissions(
  granted: TokenPermissions,
): TokenPermissions {
  const optional = Object.fromEntries(
    optionalPermissions
      .filter((permission) => granted[permission] === "write")
      .map((permission) => [permission, "write" as const]),
  );
  return { ...appPermissions, ...optional };
}

/**
 * The permission each kind of Security Alert needs, read-only (Security
 * alerts PRD, FR-343). They are optional: AI Office reads alerts with a
 * token of their own, minted only where the Owner granted them, so neither
 * the App's own token nor a sandbox's ever holds them.
 */
export const securityAlertPermissions: Readonly<
  Record<SecurityAlertKind, string>
> = {
  dependency: "vulnerability_alerts",
  code_scanning: "security_events",
};

/** What the token that lists the installation's repositories asks for. */
export const listingPermissions: TokenPermissions = { metadata: "read" };

/** The permissions of a token that can read but not write. */
export const readOnlyPermissions: TokenPermissions = {
  contents: "read",
  issues: "read",
  pull_requests: "read",
  checks: "read",
};

export type MergeMethod = "merge" | "squash" | "rebase";

export interface InstallationToken {
  readonly token: string;
  readonly expiresAt: Date;
}

/** The AI Office GitHub App, acting on the repositories it is installed on. */
export interface GitHubApp {
  installations(): Promise<Installation[]>;
  /**
   * Every repository the App is installed on, across its installations.
   * With several connections, one that fails while another answers is
   * given to `onMissed`: its repositories are not in the list, though
   * they may still be there.
   */
  repositories(onMissed?: (error: unknown) => void): Promise<Repository[]>;
  /**
   * The calls AI Office makes on one repository, as the App, with an
   * installation token scoped to that repository alone. Nothing is called
   * until a method is: a repository the App is not installed on fails then,
   * with a 404 `GitHubError`.
   */
  repository(fullName: string): RepositoryClient;
}

/** The App's calls on one repository. Failures are `GitHubError`s. */
export interface RepositoryClient {
  readonly fullName: string;
  get(): Promise<Repository>;
  /**
   * A short-lived installation token for this repository alone (for
   * `git push` over HTTPS). It is a credential: never log it.
   */
  installationToken(): Promise<InstallationToken>;
  /**
   * A new installation token for this repository alone that can read its
   * contents, issues, pull requests and checks but change none of them:
   * what a sandbox gets (PRD FR-19). Each call mints its own, never shared
   * with another caller (W1-3), so revoke it with `revokeToken` once its
   * sandbox, session or run has stopped. It is a credential: never log it.
   */
  readOnlyToken(): Promise<InstallationToken>;
  /**
   * Revokes a token `readOnlyToken` gave, so it stops working at once
   * rather than at the end of its hour (GitHub's
   * `DELETE /installation/token`). One that has expired or was revoked
   * already is no error.
   */
  revokeToken(token: string): Promise<void>;

  // Issues
  createIssue(input: {
    readonly title: string;
    readonly body?: string;
    readonly labels?: readonly string[];
  }): Promise<Issue>;
  getIssue(number: number): Promise<Issue>;
  /** Issues only, never pull requests; open ones unless `state` says. */
  listIssues(options?: {
    /** Only issues with every one of these labels. */
    readonly labels?: readonly string[];
    readonly state?: IssueState | "all";
    /** Only those that changed at or after this ISO time. */
    readonly since?: string;
  }): Promise<Issue[]>;
  closeIssue(number: number): Promise<Issue>;

  // Labels
  /** Creates the label unless the repository already has it. */
  ensureLabel(label: {
    readonly name: string;
    /** Six hex digits, without `#`. */
    readonly color: string;
    readonly description?: string;
  }): Promise<void>;
  /**
   * Renames the label `name` to `label.name`, with its colour and
   * description when given. It stays on every issue and pull request that
   * has it, as GitHub renames one. False when the repository has no label
   * `name`; refused (422) when it has one called `label.name` already.
   */
  renameLabel(
    name: string,
    label: {
      readonly name: string;
      /** Six hex digits, without `#`. */
      readonly color?: string;
      readonly description?: string;
    },
  ): Promise<boolean>;
  /** Adds labels to an issue or pull request; returns all its labels. */
  addLabels(issue: number, labels: readonly string[]): Promise<string[]>;
  /** Removes a label; nothing happens if the issue does not have it. */
  removeLabel(issue: number, label: string): Promise<void>;
  /**
   * Who added and removed the issue's labels, oldest first: to tell
   * whether the Owner applied a label personally (PRD FR-8).
   */
  labelEvents(issue: number): Promise<LabelEvent[]>;
  /**
   * Every version of the issue's title and body, oldest first: the last
   * is the issue as it is now (pen-test finding P1-5).
   */
  issueVersions(issue: number): Promise<IssueVersion[]>;

  // Comments, on issues and pull requests alike
  createComment(issue: number, body: string): Promise<IssueComment>;
  /**
   * Oldest first. With `since` (an ISO time), only those whose text was
   * written or last edited at or after it, as GitHub filters them.
   */
  listComments(
    issue: number,
    options?: { readonly since?: string },
  ): Promise<IssueComment[]>;
  /**
   * Rewrites a comment's body in place, by the comment's id: the App
   * edits one comment rather than posting many (PRD FR-21).
   */
  updateComment(commentId: number, body: string): Promise<IssueComment>;

  // Branches
  /** The branch, or undefined if there is none by that name. */
  getBranch(name: string): Promise<Branch | undefined>;
  /** Creates a branch at `sha`; a 422 if it already exists. */
  createBranch(name: string, sha: string): Promise<Branch>;
  deleteBranch(name: string): Promise<void>;
  /**
   * The branches whose names start with `prefix` (every branch when it is
   * empty), sorted by name: one call however many there are, as GitHub
   * lists matching refs.
   */
  listBranches(prefix?: string): Promise<Branch[]>;
  /** Whether the repository has no commit at all, as a new one has not. */
  isEmpty(): Promise<boolean>;
  /**
   * Commits one file to the default branch of an empty repository, which
   * makes that branch. A 422 when the file is already there.
   */
  createFirstFile(file: {
    readonly path: string;
    readonly content: string;
    readonly message: string;
  }): Promise<void>;
  /**
   * How `head` stands against `base` (each a branch or a commit): how far
   * ahead and behind it is, where it split off, and its own commits. A 404
   * when either does not exist.
   */
  compareBranches(base: string, head: string): Promise<BranchComparison>;

  /**
   * The newest commits of `ref` (a branch or a commit), newest first: at
   * most `limit`, and `maxListedCommits`.
   */
  listCommits(ref: string, limit?: number): Promise<HistoryCommit[]>;

  // Who changed a file (ADR 0014): GitHub's record, never a commit's author
  /**
   * The newest commit on `ref` (a branch or a commit) that changed the
   * file at `path`, as `git log -1 -- <path>` finds it (following, at a
   * merge, the side the file came from); undefined when none did.
   */
  lastCommitChanging(path: string, ref: string): Promise<Commit | undefined>;
  /**
   * The merged pull request that brought commit `sha` into the default
   * branch, as GitHub lists the pull requests of a commit; undefined when
   * it came some other way, such as a push.
   */
  mergedPullRequestOf(sha: string): Promise<MergedPullRequest | undefined>;
  /**
   * Who pushed commit `sha` to `branch`, by GitHub's record of the
   * branch's pushes (its activity): the login of the latest push that
   * brought it. Undefined when GitHub has no such record, as for a commit
   * a merge brought, or a push older than GitHub keeps or than the
   * newest hundred pushes.
   */
  pusherOf(sha: string, branch: string): Promise<string | undefined>;

  // Pull requests
  createPullRequest(input: {
    readonly title: string;
    readonly body: string;
    /** The branch with the changes. */
    readonly head: string;
    /** The branch to merge into. */
    readonly base: string;
    readonly draft?: boolean;
  }): Promise<PullRequest>;
  getPullRequest(number: number): Promise<PullRequest>;
  /**
   * Rewrites the pull request's title or body, or both: a Batch's one pull
   * request is written again as each of its issues joins it.
   */
  updatePullRequest(
    pullRequest: number,
    changes: { readonly title?: string; readonly body?: string },
  ): Promise<PullRequest>;
  /** Closes the pull request without merging it. */
  closePullRequest(pullRequest: number): Promise<PullRequest>;
  /** The files the pull request changes, as GitHub lists them. */
  listPullRequestFiles(pullRequest: number): Promise<PullRequestFile[]>;
  /** Open ones unless `state` says; only those from `head` if given. */
  listPullRequests(options?: {
    readonly state?: IssueState | "all";
    readonly head?: string;
  }): Promise<PullRequest[]>;

  /**
   * The files that differ from commit `base` to commit `head`, with the
   * lines each adds and deletes, as GitHub compares them.
   */
  compareCommits(base: string, head: string): Promise<ComparedFile[]>;

  // Contents
  /**
   * A file's text at `ref` (a branch or a commit); undefined when there is
   * no file at that path (or it is a directory).
   */
  getFileContent(path: string, ref: string): Promise<string | undefined>;
  /**
   * What a directory holds at `ref`, by name; undefined when there is no
   * directory at that path (nothing, or a file).
   */
  listDirectory(
    path: string,
    ref: string,
  ): Promise<DirectoryEntry[] | undefined>;
  /**
   * Every file's path in the repository's tree at `ref`, sorted: what the
   * Manager chat's `@` mentions offer (FR-24). GitHub answers at most
   * 100,000 entries (7 MB) at once; a larger tree is answered as far as
   * it goes.
   */
  listFiles(ref: string): Promise<string[]>;

  // Reviews
  /**
   * Posts a review as the App, with `comments` on lines of the diff. It is
   * always a comment review: the App opens AI Office's pull requests, and
   * GitHub refuses an approval (or a request for changes) from a pull
   * request's own author. The Merge Policy, not GitHub's approval count,
   * decides a merge (ADR 0002). A comment on a line outside the diff is
   * refused with a 422.
   */
  createReview(
    pullRequest: number,
    input: {
      readonly body: string;
      readonly comments?: readonly ReviewComment[];
      /** The commit reviewed; the pull request's head by default. */
      readonly commitSha?: string;
    },
  ): Promise<Review>;
  listReviews(pullRequest: number): Promise<Review[]>;
  /**
   * The inline comments of the pull request's reviews, oldest first. With
   * `since` (an ISO time), only those written or last edited at or after
   * it, as GitHub filters them.
   */
  listReviewComments(
    pullRequest: number,
    options?: { readonly since?: string },
  ): Promise<InlineReviewComment[]>;

  // Owner Comments (ADR 0022)
  /**
   * The text of a comment, a review's body or an inline review comment,
   * by its `nodeId`, as it was when it was created, whatever edits came
   * after: GitHub's GraphQL API keeps each edit, REST only the latest
   * text. Null when GitHub no longer has it: an edit was deleted from the
   * history, or the history is longer than GitHub gives. A 404 when there
   * is no such comment on this repository.
   */
  commentAsCreated(nodeId: string): Promise<string | null>;
  /**
   * Reacts as the App to a comment, a review or an inline review comment,
   * by its `nodeId`. Reacting again with the same reaction changes nothing.
   */
  react(nodeId: string, reaction: Reaction): Promise<void>;

  // Merges
  /**
   * Merges the pull request. With `sha`, only if its head is still that
   * commit (a 409 otherwise). Resolves with the merge commit's sha.
   */
  mergePullRequest(
    pullRequest: number,
    options: {
      readonly method: MergeMethod;
      readonly sha?: string;
      readonly title?: string;
    },
  ): Promise<{ readonly sha: string }>;

  // Check runs (CI)
  /** The check runs on a commit, or on a branch's head commit. */
  listCheckRuns(ref: string): Promise<CheckRun[]>;
  /** What a check run says of its result, with its annotations. */
  checkOutput(checkRun: number): Promise<CheckOutput>;
  /**
   * Re-runs the failed GitHub Actions jobs behind these check runs, by id:
   * GitHub gives each a new check run. Resolves with those being re-run,
   * leaving out any the App may not re-run (**Actions** was not granted) or
   * that is no Actions job.
   */
  rerunFailedChecks(checkRuns: readonly number[]): Promise<number[]>;
  /**
   * The workflow runs that began since `since`, newest first, 1,000 at
   * most. This and the calls below need **Actions**: a 403 without it.
   */
  listWorkflowRuns(since: Date): Promise<ActionsRun[]>;
  /** The GitHub Actions job behind a check run, by the check run's id. */
  workflowJob(checkRun: number): Promise<WorkflowJob>;
  /** Every job of a workflow run, of each of its attempts. */
  listWorkflowJobs(workflowRun: number): Promise<WorkflowJob[]>;
  /** What a workflow run uploaded, of each of its attempts. */
  listArtifacts(workflowRun: number): Promise<WorkflowArtifact[]>;
  /**
   * An artifact's zip archive. Whatever CI ran wrote it, so it is
   * untrusted; ask only for one whose `bytes` are bearable.
   */
  downloadArtifact(artifact: number): Promise<Uint8Array>;
  /**
   * The checks that must pass before anything merges into `branch`, by
   * name: its branch protection's required status checks and its
   * rulesets' (the Merge Policy's gate, PRD FR-29). Empty when it requires
   * none; a 404 when there is no such branch.
   */
  requiredChecks(branch: string): Promise<string[]>;
  /**
   * The commit statuses on a commit, the latest of each context. Undefined
   * when GitHub does not let the connection read them: the App does not
   * ask for **Commit statuses** (the setup guide), though an access token
   * may have it.
   */
  listCommitStatuses(sha: string): Promise<CommitStatus[] | undefined>;

  // Tags and releases (Releases PRD)
  /** Every tag, with the commit it marks. */
  listTags(): Promise<Tag[]>;
  /** The tag, or undefined if there is none by that name. */
  getTag(name: string): Promise<Tag | undefined>;
  /** Tags the commit `sha`; a 422 if the tag already exists. */
  createTag(name: string, sha: string): Promise<Tag>;
  /** The release published on `tag`, or undefined if there is none. */
  getRelease(tag: string): Promise<Release | undefined>;
  /** Publishes a release on `tag`; a 422 if it already has one. */
  createRelease(input: {
    readonly tag: string;
    readonly name: string;
    /** Its notes, as Markdown. */
    readonly body: string;
    /** The commit tagged. */
    readonly sha: string;
  }): Promise<Release>;
  /**
   * Every pull request merged into the default branch among the commits
   * `head` has and `since` does not (every commit of `head`'s, when
   * `since` is null), by number. Merged, squashed or rebased alike, each
   * is known by the commit GitHub says its merge made. Both are commits.
   * It fails rather than leave any out.
   */
  pullRequestsLanded(
    since: string | null,
    head: string,
  ): Promise<LandedPullRequest[]>;

  /**
   * The pull requests merged into the default branch at or after `since`,
   * oldest merge first.
   */
  pullRequestsMergedSince(since: Date): Promise<RecentlyMerged[]>;

  // Workflows (Deployments PRD, FR-436, FR-437, FR-442; ADR 0031)
  /**
   * Whether the connection may start workflows: **Actions: read and write**
   * on a GitHub App. Undefined for an access token, which does not say.
   */
  mayRunWorkflows(): Promise<boolean | undefined>;
  /**
   * Starts the workflow in `.github/workflows/<file>` by
   * `workflow_dispatch`, from the branch `ref`: a 403 or 404 when the
   * connection may not, and a 422 when the workflow has no such trigger or
   * input.
   */
  runWorkflow(
    file: string,
    options: {
      readonly ref: string;
      readonly inputs: Readonly<Record<string, string>>;
    },
  ): Promise<void>;
  /**
   * Its runs begun by `workflow_dispatch`, newest first: those since a time,
   * those whose branch was at a commit, or both. At most a hundred.
   */
  workflowRuns(
    file: string,
    filter: { readonly since?: Date; readonly headSha?: string },
  ): Promise<WorkflowRun[]>;
  /** One run, as it is now. */
  workflowRun(id: number): Promise<WorkflowRun>;

  // Security Alerts (Security alerts PRD, FR-342, FR-343)
  /** The repository's open alerts of `kind`, or why there are none to read. */
  securityAlerts(kind: SecurityAlertKind): Promise<SecurityAlertsRead>;
}
