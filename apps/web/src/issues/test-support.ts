import {
  randomAvatar,
  workStates,
  type IssueAgent,
  type IssueList,
  type IssueRow,
} from "@ai-office/shared";

// Issues as the server answers them, for the page's tests.

export const issueAgent = (id: string, role = "coder"): IssueAgent => ({
  id,
  name: id.charAt(0).toUpperCase() + id.slice(1),
  role,
  avatar: randomAvatar(() => 0.5, []),
});

export const issueRow = (
  row: Partial<Omit<IssueRow, "links">> & {
    readonly issue: number;
    readonly links?: Partial<IssueRow["links"]>;
  },
): IssueRow => {
  const { links, ...rest } = row;
  return {
    floorId: "web-shop",
    title: `Issue ${String(row.issue)}`,
    url: `https://github.com/example/web-shop/issues/${String(row.issue)}`,
    state: "not_started",
    needsYou: false,
    reason: null,
    labels: [],
    size: null,
    openedBy: "owner",
    fromSomeoneElse: false,
    changedAt: "2026-10-12T08:00:00.000Z",
    stage: null,
    agents: [],
    assigned: null,
    since: null,
    reviewRounds: 0,
    cannotStart: null,
    mark: `mark-${String(row.issue)}`,
    ...rest,
    links: {
      liveView: null,
      pullRequest: null,
      preview: null,
      branch: null,
      plan: null,
      notices: [],
      ...links,
    },
  };
};

/** The list, with each issue in the group of its Work State. */
export const issueList = (
  rows: readonly IssueRow[],
  more: Partial<IssueList> = {},
): IssueList => ({
  floors: [
    {
      id: "web-shop",
      name: "Web shop",
      repository: "example/web-shop",
      readAt: "2026-10-12T09:00:00.000Z",
      problem: null,
    },
  ],
  groups: workStates.map((state) => {
    const issues = rows.filter((row) => row.state === state);
    return { state, count: issues.length, issues };
  }),
  choices: { agents: [], labels: [], batches: [], openedBy: [] },
  ...more,
});
