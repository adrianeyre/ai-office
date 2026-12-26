import type { Commit, GitHubApp, Issue } from "@ai-office/github";
import {
  createRedactor,
  maxMatchReasonLength,
  type Redactor,
} from "@ai-office/shared";

import { modelOf } from "../agents/agents.ts";
import type { AgentRecord } from "../agents/store.ts";
import type { DefaultModels } from "../ai-providers/ai-providers.ts";
import type { FloorRecord } from "../floors/store.ts";
import type { ModelClient, ModelMessage } from "../models/client.ts";
import {
  duplicatePrompt,
  matchRetryMessage,
  parseMatch,
  type MatchCandidate,
} from "./duplicate-prompt.ts";
import type {
  DismissedMatchStore,
  IssueMatch,
  MatchRef,
} from "./match-store.ts";
import type { TriageStore } from "./triage-store.ts";

// The duplicate check (Duplicate check PRD, FR-309 to FR-315): before the
// Manager judges an issue, is it asked for already by another open issue,
// or done already by a change on the default branch? Plain code shortlists
// the closest few of each by the words they share, and the Manager's Model,
// through the AI Gateway with the Manager's own Gateway Key (ADR 0001),
// says whether one of them is the same outcome. With nothing on the
// shortlist, no model is asked.
//
// It only finds: triage holds the issue and asks the Owner (`triage.ts`),
// and nothing here writes to GitHub. The other issues may be anyone's, so
// their text is untrusted, and an answer naming anything not on the
// shortlist counts for nothing.
//
// Two copies must not both wait on each other. An older issue always
// counts, and a newer one only once triage let it through: until then it is
// the newer one that is flagged, when its turn comes. One that waits as a
// duplicate of this very issue does not count either. That also stops
// anyone who can open an issue from holding up the Owner's with a copy.
//
// Whatever fails (GitHub, the Model, its answer), there is no match and
// triage carries on (FR-315).

export interface DuplicateCheck {
  /** What the issue repeats, or what fixed it; undefined for neither. */
  find(
    floor: FloorRecord,
    manager: AgentRecord,
    issue: Issue,
  ): Promise<IssueMatch | undefined>;
  /** Whether what the issue was flagged for still stands in its way. */
  stands(floor: FloorRecord, match: MatchRef): Promise<boolean>;
  /** The Owner turned the match down: it is never found again (FR-313). */
  dismiss(floorId: string, issue: number, match: MatchRef): Promise<void>;
}

export interface DuplicateCheckOptions {
  readonly github: GitHubApp;
  readonly models: ModelClient;
  readonly defaultModels?: () => Promise<DefaultModels>;
  readonly triage: Pick<TriageStore, "get">;
  readonly dismissed: DismissedMatchStore;
  /** The issues made together with one, never compared with it (FR-314). */
  readonly related?: (
    floorId: string,
    issue: number,
  ) => Promise<ReadonlySet<number>>;
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  /** Told why the check could not be made. */
  readonly onError?: (error: unknown) => void;
}

/** The most issues, and the most changes, the Model is asked about. */
export const maxShortlisted = 5;

/** The fewest words two texts share for one to be shortlisted. */
const fewestShared = 2;

/** The most tokens one answer may use. */
const maxAnswerTokens = 512;

/** Words that say nothing about what an issue or a commit is for. */
const commonWords = new Set(
  (
    "about above acceptance add added adds after all also and any are as " +
    "before below blocked build but can cannot change changed changes chore " +
    "close closes commit could criteria description did docs does done each " +
    "feat fix fixed fixes for from get given github has have how http https " +
    "into its issue issues main make makes merge merged more must need needs " +
    "new none not now off one only our out per pull request resolve resolves " +
    "same see should some start such test tests than that the their them then " +
    "there these they this update updated use used user users uses using want " +
    "was were what when where which while who why will with without work would " +
    "you your"
  ).split(" "),
);

/** A word without its commonest endings, so "colours" is "colour". */
const stem = (word: string): string =>
  word.length > 5
    ? word.replace(/(?:ing|ed|es|s)$/, "")
    : word.length > 3
      ? word.replace(/(?<!s)s$/, "")
      : word;

/** The words of a text that say what it is about, each once. */
export const wordsOf = (text: string): ReadonlySet<string> =>
  new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 2 && !commonWords.has(word))
      .map(stem),
  );

/**
 * The items whose texts are closest to `text`, closest first, by the words
 * they share: a word few of them have counts for more, and a long text
 * counts for no more than a short one. Those that share fewer than two
 * words are left out.
 */
export function closest<Item>(
  text: string,
  items: readonly Item[],
  textOf: (item: Item) => string,
): Item[] {
  const wanted = wordsOf(text);
  const known = items.map((item) => ({ item, words: wordsOf(textOf(item)) }));
  const weight = (word: string): number =>
    Math.log(
      1 +
        (known.length + 1) /
          (1 + known.filter(({ words }) => words.has(word)).length),
    );
  const weights = new Map([...wanted].map((word) => [word, weight(word)]));
  return known
    .flatMap(({ item, words }) => {
      const shared = [...wanted].filter((word) => words.has(word));
      return shared.length < fewestShared
        ? []
        : [
            {
              item,
              score:
                shared.reduce(
                  (sum, word) => sum + (weights.get(word) ?? 0),
                  0,
                ) / Math.sqrt(words.size),
            },
          ];
    })
    .sort((a, b) => b.score - a.score)
    .map(({ item }) => item);
}

/** The issues a pull request says it closes, as GitHub reads its text. */
const closedBy = (text: string): number[] =>
  [...text.matchAll(/\b(?:close|fix|resolve)[sd]?:?\s+#(\d+)/gi)].map(
    ([, number]) => Number(number),
  );

/** A commit's message without its trailers, such as `Co-Authored-By`. */
const withoutTrailers = (message: string): string =>
  message.replaceAll(/^[A-Z][A-Za-z-]+-[A-Za-z-]+: .*$/gm, "").trim();

const firstLine = (text: string): string => text.split("\n")[0]?.trim() ?? "";

/** What a candidate is, beside what the Model is shown of it. */
interface Candidate extends MatchCandidate, MatchRef {
  readonly title: string;
  readonly url: string;
}

export function createDuplicateCheck(
  options: DuplicateCheckOptions,
): DuplicateCheck {
  const { github, dismissed, triage } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());

  /** The closest open issues that this one may repeat (FR-310). */
  const issuesLike = async (
    floor: FloorRecord,
    issue: Issue,
    related: ReadonlySet<number>,
    turnedDown: (match: MatchRef) => boolean,
  ): Promise<Candidate[]> => {
    const others = (
      await github.repository(floor.repository).listIssues()
    ).filter(
      ({ number }) =>
        number !== issue.number &&
        !related.has(number) &&
        !turnedDown({ kind: "issue", ref: String(number) }),
    );
    const found: Candidate[] = [];
    for (const other of closest(
      `${issue.title}\n${issue.body}`,
      others,
      ({ title, body }) => `${title}\n${body}`,
    )) {
      if (found.length === maxShortlisted) {
        break;
      }
      const record = await triage.get(floor.id, other.number);
      const waitsForThis =
        record?.status === "flagged" &&
        record.match?.kind === "issue" &&
        record.match.ref === String(issue.number);
      const letThrough =
        record?.status === "clear" || record?.status === "routing";
      if (waitsForThis || (other.number > issue.number && !letThrough)) {
        continue;
      }
      const number = String(other.number);
      found.push({
        id: `issue-${number}`,
        kind: "issue",
        ref: number,
        what: `Open issue #${number}`,
        title: other.title,
        text: `${other.title}\n\n${other.body}`,
        url: other.htmlUrl,
      });
    }
    return found;
  };

  /** The closest changes on the default branch, which may have fixed it. */
  const fixesLike = async (
    floor: FloorRecord,
    issue: Issue,
    related: ReadonlySet<number>,
    turnedDown: (match: MatchRef) => boolean,
  ): Promise<Candidate[]> => {
    const client = github.repository(floor.repository);
    const { defaultBranch } = await client.get();
    const near = closest(
      `${issue.title}\n${issue.body}`,
      await client.listCommits(defaultBranch),
      ({ message }: Commit) => withoutTrailers(message),
    ).slice(0, maxShortlisted);
    const found = new Map<string, Candidate>();
    for (const commit of near) {
      const merged = await client.mergedPullRequestOf(commit.sha);
      if (merged === undefined) {
        const message = withoutTrailers(commit.message);
        found.set(commit.sha, {
          id: `commit-${commit.sha.slice(0, 12)}`,
          kind: "commit",
          ref: commit.sha,
          what: `Commit ${commit.sha.slice(0, 12)}`,
          title: firstLine(message),
          text: message,
          url: commit.htmlUrl,
        });
        continue;
      }
      const number = String(merged.number);
      if (found.has(number)) {
        continue;
      }
      const pull = await client.getPullRequest(merged.number);
      // A part of the same work did its own part, not this one's (FR-314).
      if (closedBy(pull.body).some((closed) => related.has(closed))) {
        continue;
      }
      found.set(number, {
        id: `pull-request-${number}`,
        kind: "pull_request",
        ref: number,
        what: `Merged pull request #${number}`,
        title: pull.title,
        text: `${pull.title}\n\n${pull.body}`,
        url: pull.htmlUrl,
      });
    }
    return [...found.values()].filter((candidate) => !turnedDown(candidate));
  };

  /** What the Manager's Model says, asked again once (FR-311). */
  const judge = async (
    floor: FloorRecord,
    manager: AgentRecord,
    issue: Issue,
    issues: readonly Candidate[],
    fixes: readonly Candidate[],
  ): Promise<IssueMatch | undefined> => {
    if (!manager.enabled) {
      throw new Error(`${manager.name} is paused.`);
    }
    const model = modelOf(manager, await options.defaultModels?.());
    if (model === undefined) {
      throw new Error(`${manager.name} has no Model.`);
    }
    const shown = (candidates: readonly Candidate[]): MatchCandidate[] =>
      candidates.map(({ id, what, text }) => ({
        id,
        what,
        text: redactor.redactText(text),
      }));
    const prompt = duplicatePrompt({
      floor,
      manager,
      issue: {
        number: issue.number,
        title: redactor.redactText(issue.title),
        body: redactor.redactText(issue.body),
      },
      issues: shown(issues),
      fixes: shown(fixes),
    });
    const messages: ModelMessage[] = [{ role: "user", content: prompt.user }];
    const ask = () =>
      options.models.complete({
        agentId: manager.id,
        model,
        system: prompt.system,
        messages,
        maxTokens: maxAnswerTokens,
        issue: issue.number,
      });
    const first = await ask();
    let parsed = parseMatch(first.text);
    if (!parsed.ok) {
      messages.push(
        { role: "assistant", content: first.text },
        { role: "user", content: matchRetryMessage(parsed.problem) },
      );
      parsed = parseMatch((await ask()).text);
    }
    if (!parsed.ok) {
      throw new Error(
        `${manager.name} gave no valid answer: ${parsed.problem}`,
      );
    }
    const { match, reason } = parsed.value;
    const found = [...issues, ...fixes].find(({ id }) => id === match);
    return found === undefined
      ? undefined
      : {
          kind: found.kind,
          ref: found.ref,
          title: redactor.redactText(found.title),
          url: found.url,
          reason: redactor.redactText(reason).slice(0, maxMatchReasonLength),
        };
  };

  return {
    async find(floor, manager, issue) {
      try {
        const related =
          (await options.related?.(floor.id, issue.number)) ?? new Set();
        const before = await dismissed.of(floor.id, issue.number);
        const turnedDown = ({ kind, ref }: MatchRef): boolean =>
          before.some((match) => match.kind === kind && match.ref === ref);
        const issues = await issuesLike(floor, issue, related, turnedDown);
        const fixes = await fixesLike(floor, issue, related, turnedDown);
        return issues.length + fixes.length === 0
          ? undefined
          : await judge(floor, manager, issue, issues, fixes);
      } catch (error) {
        options.onError?.(error);
        return undefined;
      }
    },

    async stands(floor, match) {
      if (match.kind !== "issue") {
        return true;
      }
      try {
        const other = await github
          .repository(floor.repository)
          .getIssue(Number(match.ref));
        return other.state === "open";
      } catch (error) {
        options.onError?.(error);
        return true;
      }
    },

    dismiss: (floorId, issue, match) =>
      dismissed.dismiss(floorId, issue, match, now()),
  };
}
