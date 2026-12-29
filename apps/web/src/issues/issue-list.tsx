import {
  issuesPath,
  maxTickedIssues,
  workStateNames,
  type IssueList,
  type IssueRow,
  type IssuesPlace,
  type IssueSort,
  type WorkState,
} from "@ai-office/shared";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { TableFrame } from "@/components/ui/table-frame.tsx";
import { cn } from "@/lib/utils.ts";

import { AppLink } from "../app-link.tsx";
import { timeAgo } from "../branches.ts";
import { StageBadge } from "../scene/wall-board-panel.tsx";
import { rowKey } from "./in-use.ts";
import {
  ChooseButtons,
  External,
  IssueAgents,
  IssueLinks,
  requestInboxPath,
  sizeNames,
  touchLink,
  WorkStateBadge,
} from "./issue-parts.tsx";

// The Issues page's list (its PRD, FR-789, FR-793, FR-794, FR-801, FR-815):
// the issues in groups by Work State, a table on a wide screen and cards on
// a phone. The groups' order and their issues' are the server's.

/** The issues ticked: of one Floor at a time (FR-801). */
export interface Ticked {
  readonly floorId: string;
  readonly issues: readonly number[];
}

export interface IssueListProps {
  readonly groups: IssueList["groups"];
  readonly place: IssuesPlace;
  /** Each Floor's name, by its id. */
  readonly floorName: (floorId: string) => string;
  readonly isOpen: (state: WorkState) => boolean;
  readonly onToggle: (state: WorkState) => void;
  readonly onMore: (state: WorkState) => void;
  readonly onPlace: (place: IssuesPlace) => void;
  readonly ticked: Ticked | undefined;
  readonly onTicked: (ticked: Ticked | undefined) => void;
  readonly onPick: (row: IssueRow) => void;
  readonly onLetManager: (row: IssueRow) => void;
  /** The row whose choice is being undone. */
  readonly busy: string | undefined;
  readonly now: number;
}

/** The link that opens a row's panel, which takes the focus back from it. */
export const titleId = (row: Pick<IssueRow, "floorId" | "issue">): string =>
  `issue-title-${rowKey(row)}`;

/** Why a row cannot be ticked now; null when it can. */
export function cannotTick(
  row: IssueRow,
  ticked: Ticked | undefined,
  floorName: (floorId: string) => string,
): string | null {
  if (row.cannotStart !== null) {
    return row.cannotStart;
  }
  if (ticked === undefined || ticked.issues.length === 0) {
    return null;
  }
  if (ticked.floorId !== row.floorId) {
    return `The issues ticked are on ${floorName(ticked.floorId)}. Start those, or clear them, first.`;
  }
  return ticked.issues.length >= maxTickedIssues &&
    !ticked.issues.includes(row.issue)
    ? `${String(maxTickedIssues)} are ticked, the most at once.`
    : null;
}

/**
 * A row's tick. One that cannot be ticked can still be reached, and says
 * why when it is pressed.
 */
function Tick({
  row,
  ticked,
  onTicked,
  floorName,
}: Pick<IssueListProps, "ticked" | "onTicked" | "floorName"> & {
  row: IssueRow;
}) {
  const id = useId();
  const [asked, setAsked] = useState(false);
  const cannot = cannotTick(row, ticked, floorName);
  const on =
    ticked?.floorId === row.floorId && ticked.issues.includes(row.issue);
  return (
    <span className="flex max-w-40 flex-col">
      <label className="-m-1.5 flex size-7 cursor-pointer items-center justify-center pointer-coarse:size-11">
        <input
          type="checkbox"
          aria-label={`Tick #${String(row.issue)}`}
          aria-disabled={cannot !== null}
          aria-describedby={cannot === null ? undefined : id}
          title={cannot ?? undefined}
          checked={on}
          className="size-4 aria-disabled:opacity-40"
          onBlur={() => {
            setAsked(false);
          }}
          onChange={() => {
            if (cannot !== null) {
              setAsked(true);
              return;
            }
            const others = (ticked?.issues ?? []).filter(
              (issue) => issue !== row.issue,
            );
            const issues = on ? others : [...others, row.issue];
            onTicked(
              issues.length === 0
                ? undefined
                : { floorId: row.floorId, issues },
            );
          }}
        />
      </label>
      {cannot !== null && (
        <span
          id={id}
          className={asked ? "mt-2 text-xs text-muted-foreground" : "sr-only"}
        >
          {cannot}
        </span>
      )}
    </span>
  );
}

/** The marks beside a title: another person's, the Owner's turn, labels. */
function Marks({
  row,
  group,
  labels,
}: {
  row: IssueRow;
  group: WorkState;
  labels: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1 empty:hidden">
      {/* A row in use keeps its place while its Work State changes. */}
      {row.state !== group && <WorkStateBadge state={row.state} />}
      {row.needsYou && row.state !== "needs_you" && (
        <Badge tone="warning">Needs you</Badge>
      )}
      {row.fromSomeoneElse && (
        <>
          <Badge tone="violet">From someone else</Badge>
          {row.state !== "closed" && (
            <AppLink
              href={requestInboxPath(row.floorId)}
              className={cn(touchLink, "text-xs underline")}
            >
              Request Inbox{" "}
              <span className="sr-only">for #{String(row.issue)}</span>
            </AppLink>
          )}
        </>
      )}
      {labels &&
        row.labels.map((label) => (
          <Badge
            key={label}
            tone="outline"
            className="max-w-48 shrink overflow-hidden"
            title={label}
          >
            <span className="truncate">{label}</span>
          </Badge>
        ))}
    </div>
  );
}

const panelPath = (place: IssuesPlace, row: IssueRow): string =>
  issuesPath({ ...place, open: { floorId: row.floorId, issue: row.issue } });

const isOpenRow = (place: IssuesPlace, row: IssueRow): boolean =>
  place.open?.floorId === row.floorId && place.open.issue === row.issue;

const columns: readonly {
  readonly sort: IssueSort;
  readonly name: string;
  /** Left to the panel while it is open beside the list. */
  readonly wide?: boolean;
}[] = [
  { sort: "title", name: "Issue" },
  { sort: "stage", name: "Stage" },
  { sort: "agent", name: "Agent" },
  { sort: "size", name: "Size", wide: true },
  { sort: "opened_by", name: "Opened by", wide: true },
  { sort: "changed", name: "Changed", wide: true },
];

/** The next order a press of a column asks for: up, down, then as it was. */
export const nextSort = (
  { sort, descending }: IssuesPlace,
  column: IssueSort,
): Pick<IssuesPlace, "sort" | "descending"> =>
  sort !== column
    ? { sort: column, descending: false }
    : descending === true
      ? { sort: undefined, descending: undefined }
      : { sort: column, descending: true };

function SortButton({
  column,
  name,
  place,
  onPlace,
}: {
  column: IssueSort;
  name: string;
  place: IssuesPlace;
  onPlace: (place: IssuesPlace) => void;
}) {
  const on = place.sort === column;
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1 uppercase underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
      onClick={() => {
        onPlace({ ...place, ...nextSort(place, column) });
      }}
    >
      {name}
      {on &&
        (place.descending === true ? (
          <ArrowDown aria-hidden className="size-3" />
        ) : (
          <ArrowUp aria-hidden className="size-3" />
        ))}
    </button>
  );
}

const ariaSort = (
  place: IssuesPlace,
  column: IssueSort,
): "ascending" | "descending" | undefined =>
  place.sort !== column
    ? undefined
    : place.descending === true
      ? "descending"
      : "ascending";

/** A group's heading: folded or not, with how many issues it has. */
function GroupHeading({
  state,
  count,
  open,
  onToggle,
}: {
  state: WorkState;
  count: number;
  open: boolean;
  onToggle: (state: WorkState) => void;
}) {
  return (
    <h2 className="text-sm font-semibold tracking-normal text-foreground normal-case">
      <button
        type="button"
        aria-expanded={open}
        className="inline-flex min-h-9 items-center gap-1.5 rounded-md pr-2 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-11"
        onClick={() => {
          onToggle(state);
        }}
      >
        {open ? (
          <ChevronDown aria-hidden className="size-4" />
        ) : (
          <ChevronRight aria-hidden className="size-4" />
        )}
        {workStateNames[state]}{" "}
        <span className="font-normal text-muted-foreground tabular-nums">
          {count.toLocaleString("en-GB")}{" "}
          <span className="sr-only">{count === 1 ? "issue" : "issues"}</span>
        </span>
      </button>
    </h2>
  );
}

function ShowMore({
  group,
  onMore,
}: {
  group: IssueList["groups"][number];
  onMore: (state: WorkState) => void;
}) {
  return group.issues.length >= group.count ? null : (
    <div className="flex flex-wrap items-center gap-3 py-1 text-sm text-muted-foreground">
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => {
          onMore(group.state);
        }}
      >
        Show more{" "}
        <span className="sr-only">of {workStateNames[group.state]}</span>
      </Button>
      <span>
        {group.issues.length.toLocaleString("en-GB")} of{" "}
        {group.count.toLocaleString("en-GB")} shown
      </span>
    </div>
  );
}

const nothing: Readonly<Record<WorkState, string>> = {
  working: "Nobody is working on an issue now.",
  needs_you: "Nothing needs you.",
  waiting: "Nothing waits.",
  not_started: "Nothing is left to start.",
  closed: "Nothing is closed.",
};

/** What is pressed in a row that is not the row itself. */
const interactive = "a, button, input, label, select, textarea";

export function IssueTable(props: IssueListProps) {
  const { groups, place, onPlace, floorName, now } = props;
  const allFloors = place.floorId === undefined;
  // The panel beside it has the rest.
  const narrow = place.open !== undefined;
  const shown = columns.filter(({ wide }) => !narrow || wide !== true);
  const span = 1 + shown.length + (allFloors ? 1 : 0) + (narrow ? 0 : 1);
  const cell = "py-2.5 pr-4 align-top";
  return (
    <TableFrame label="Issues, scrollable">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">
          Issues, by Work State. Choosing one opens it beside the list.
        </caption>
        <thead>
          <tr className="border-b">
            <th scope="col" className="w-8 py-2 pr-2">
              <span className="sr-only">Tick to start</span>
            </th>
            {shown.map(({ sort, name }, index) => (
              <ColumnHeads key={sort} floor={allFloors && index === 1}>
                <th
                  scope="col"
                  aria-sort={
                    // Its number is another order of the same column.
                    ariaSort(place, sort) ??
                    (sort === "title" ? ariaSort(place, "number") : undefined)
                  }
                  className="py-2 pr-4 font-medium"
                >
                  {sort === "title" && (
                    <span className="mr-3">
                      <SortButton
                        column="number"
                        name="Number"
                        {...{ place, onPlace }}
                      />
                    </span>
                  )}
                  <SortButton
                    column={sort}
                    name={sort === "title" ? "Title" : name}
                    {...{ place, onPlace }}
                  />
                </th>
              </ColumnHeads>
            ))}
            {!narrow && (
              <th scope="col" className="py-2 font-medium">
                Open
              </th>
            )}
          </tr>
        </thead>
        {groups.map((group) => {
          const open = props.isOpen(group.state);
          return (
            <tbody key={group.state} data-group={group.state}>
              <tr className="border-b bg-muted/30">
                <th scope="rowgroup" colSpan={span} className="py-1">
                  <GroupHeading
                    state={group.state}
                    count={group.count}
                    open={open}
                    onToggle={props.onToggle}
                  />
                </th>
              </tr>
              {open &&
                group.issues.map((row) => (
                  <tr
                    key={rowKey(row)}
                    data-issue={rowKey(row)}
                    className={cn(
                      "cursor-pointer border-b",
                      isOpenRow(place, row) && "bg-accent/40",
                    )}
                    onClick={(event) => {
                      // The keyboard's way is the title's link.
                      if (
                        event.target instanceof Element &&
                        event.target.closest(interactive) === null &&
                        globalThis.getSelection()?.isCollapsed !== false
                      ) {
                        onPlace({
                          ...place,
                          open: { floorId: row.floorId, issue: row.issue },
                        });
                      }
                    }}
                  >
                    <td className={cn(cell, "pr-2")}>
                      <Tick
                        row={row}
                        ticked={props.ticked}
                        onTicked={props.onTicked}
                        floorName={floorName}
                      />
                    </td>
                    <td className={cn(cell, "min-w-56 space-y-1")}>
                      <p className="break-words">
                        <External
                          href={row.url}
                          label={`#${String(row.issue)} on GitHub`}
                          className="mr-1.5 font-mono text-xs text-muted-foreground"
                        >
                          #{row.issue}
                        </External>
                        <AppLink
                          href={panelPath(place, row)}
                          id={titleId(row)}
                          current={isOpenRow(place, row)}
                          className="inline font-medium no-underline hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11"
                        >
                          {row.title}
                        </AppLink>
                      </p>
                      <Marks row={row} group={group.state} labels />
                      {row.reason !== null && (
                        <p className="text-xs text-muted-foreground">
                          {row.reason}
                        </p>
                      )}
                    </td>
                    {allFloors && (
                      <td className={cn(cell, "whitespace-nowrap")}>
                        {floorName(row.floorId)}
                      </td>
                    )}
                    <td className={cell}>
                      {row.stage !== null && <StageBadge stage={row.stage} />}
                    </td>
                    <td className={cn(cell, "space-y-1.5")}>
                      <IssueAgents row={row} now={now} />
                      <ChooseButtons
                        row={row}
                        busy={props.busy === rowKey(row)}
                        onPick={() => {
                          props.onPick(row);
                        }}
                        onLetManager={() => {
                          props.onLetManager(row);
                        }}
                      />
                    </td>
                    {!narrow && (
                      <>
                        <td className={cell}>
                          {row.size === null ? null : sizeNames[row.size]}
                        </td>
                        <td className={cn(cell, "break-words")}>
                          {row.openedBy}
                        </td>
                        <td className={cn(cell, "whitespace-nowrap")}>
                          <time
                            dateTime={row.changedAt}
                            title={new Date(row.changedAt).toLocaleString()}
                          >
                            {timeAgo(row.changedAt, new Date(now))}
                          </time>
                        </td>
                        <td className={cell}>
                          <IssueLinks row={row} className="max-w-44" />
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              {open &&
                (group.issues.length < group.count || group.count === 0) && (
                  <tr className="border-b">
                    <td colSpan={span} className="py-2">
                      {group.count === 0 ? (
                        <span className="text-muted-foreground">
                          {nothing[group.state]}
                        </span>
                      ) : (
                        <ShowMore group={group} onMore={props.onMore} />
                      )}
                    </td>
                  </tr>
                )}
            </tbody>
          );
        })}
      </table>
    </TableFrame>
  );
}

/** A column's heading, after the Floor's when that comes before it. */
function ColumnHeads({
  floor,
  children,
}: {
  floor: boolean;
  children: ReactNode;
}) {
  return (
    <>
      {floor && (
        <th scope="col" className="py-2 pr-4 font-medium">
          Floor
        </th>
      )}
      {children}
    </>
  );
}

/** The one link a card has besides its panel: where the work is. */
function MainLink({ row }: { row: IssueRow }) {
  const { pullRequest } = row.links;
  return pullRequest === null ? (
    <External href={row.url} label={`#${String(row.issue)} on GitHub`}>
      GitHub
    </External>
  ) : (
    <External href={pullRequest.url}>PR #{pullRequest.number}</External>
  );
}

/** On a phone (FR-815): cards, with the rest in each one's panel. */
export function IssueCards(props: IssueListProps) {
  const { groups, place, floorName, now } = props;
  return (
    <div className="space-y-4">
      {groups.map((group) => {
        const open = props.isOpen(group.state);
        return (
          <section
            key={group.state}
            aria-label={workStateNames[group.state]}
            data-group={group.state}
          >
            <GroupHeading
              state={group.state}
              count={group.count}
              open={open}
              onToggle={props.onToggle}
            />
            {open && group.count === 0 && (
              <p className="text-sm text-muted-foreground">
                {nothing[group.state]}
              </p>
            )}
            {open && group.issues.length > 0 && (
              <ul
                aria-label={`${workStateNames[group.state]}, issues`}
                className="space-y-2"
              >
                {group.issues.map((row) => (
                  <li
                    key={rowKey(row)}
                    data-issue={rowKey(row)}
                    className="item-row flex gap-2 rounded-xl border bg-card p-3 text-sm shadow-xs"
                  >
                    <Tick
                      row={row}
                      ticked={props.ticked}
                      onTicked={props.onTicked}
                      floorName={floorName}
                    />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <AppLink
                        href={panelPath(place, row)}
                        id={titleId(row)}
                        className="min-h-11 w-full font-medium break-words no-underline"
                      >
                        <span className="min-w-0 break-words">
                          <span className="font-mono text-xs text-muted-foreground">
                            #{row.issue}
                          </span>{" "}
                          {row.title}
                        </span>
                      </AppLink>
                      <Marks row={row} group={group.state} labels={false} />
                      {row.reason !== null && (
                        <p className="text-xs break-words text-muted-foreground">
                          {row.reason}
                        </p>
                      )}
                      {place.floorId === undefined && (
                        <p className="text-xs text-muted-foreground">
                          On {floorName(row.floorId)}
                        </p>
                      )}
                      <IssueAgents row={row} now={now} />
                      <div className="flex flex-wrap items-center gap-3">
                        {row.stage !== null && <StageBadge stage={row.stage} />}
                        <MainLink row={row} />
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {open && <ShowMore group={group} onMore={props.onMore} />}
          </section>
        );
      })}
    </div>
  );
}
