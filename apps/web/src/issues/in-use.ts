import {
  workStateNames,
  type IssueList,
  type IssueRow,
  type WorkState,
} from "@ai-office/shared";

// What keeps the Issues page still while it changes (its PRD, FR-814): the
// row the Owner is using stays where it is, whatever is read meanwhile, and
// an issue that changes group is said to a screen reader.

type Groups = IssueList["groups"];

/** An issue's name in the page: numbers are unique on one Floor only. */
export const rowKey = ({
  floorId,
  issue,
}: Pick<IssueRow, "floorId" | "issue">): string =>
  `${floorId}:${String(issue)}`;

/**
 * `next`, with the row in use kept in the group and place it had in
 * `shown`, as it now reads; as it last read, should it no longer be among
 * them. The counts are left as they are.
 */
export function holdRow(
  shown: Groups | undefined,
  next: Groups,
  inUse: string | undefined,
): Groups {
  if (shown === undefined || inUse === undefined) {
    return next;
  }
  const isIt = (row: IssueRow): boolean => rowKey(row) === inUse;
  const from = shown.find(({ issues }) => issues.some(isIt));
  const before = from?.issues.find(isIt);
  if (from === undefined || before === undefined) {
    return next;
  }
  const now =
    next.flatMap(({ issues }) => issues).find((row) => isIt(row)) ?? before;
  const place = from.issues.findIndex(isIt);
  return next.map((group) => {
    const others = group.issues.filter((row) => !isIt(row));
    return group.state === from.state
      ? { ...group, issues: others.toSpliced(place, 0, now) }
      : others.length === group.issues.length
        ? group
        : { ...group, issues: others };
  });
}

/** Said one by one up to this many; more at once are counted. */
const mostSaid = 3;

/** What to say of the issues that changed group between two readings. */
export function movesInWords(before: Groups, after: Groups): string {
  const states = new Map<string, WorkState>(
    after.flatMap(({ state, issues }) =>
      issues.map((row) => [rowKey(row), state] as const),
    ),
  );
  const known = new Set(
    before.flatMap(({ issues }) => issues.map((row) => rowKey(row))),
  );
  const said: string[] = [];
  for (const { state, issues } of before) {
    for (const row of issues) {
      const now = states.get(rowKey(row));
      if (now !== undefined && now !== state) {
        said.push(
          `#${String(row.issue)} moved from ${workStateNames[state]} to ${workStateNames[now]}.`,
        );
      } else if (now === undefined && state === "working") {
        // Working now is always read whole, so it has left it.
        said.push(`#${String(row.issue)} left ${workStateNames.working}.`);
      }
    }
  }
  for (const { state, issues } of after) {
    if (state === "working") {
      for (const row of issues) {
        if (!known.has(rowKey(row))) {
          said.push(
            `#${String(row.issue)} is now in ${workStateNames.working}.`,
          );
        }
      }
    }
  }
  return said.length > mostSaid
    ? `${String(said.length)} issues changed group.`
    : said.join(" ");
}
