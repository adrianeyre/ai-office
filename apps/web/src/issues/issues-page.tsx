import {
  issuesShown,
  managerScreenPath,
  type IssueFloor,
  type IssueList,
  type IssueListRequest,
  type IssueRow,
  type IssuesPlace,
  type WorkState,
} from "@ai-office/shared";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { Plus, RefreshCw } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
} from "react";

import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { Label } from "@/components/ui/label.tsx";
import { PageHeader } from "@/components/ui/page-header.tsx";
import { selectClass } from "@/lib/utils.ts";

import { AppLink } from "../app-link.tsx";
import { useNow } from "../ai-accounts-card.tsx";
import { floorsQuery } from "../floors.ts";
import { usePhoneView } from "../phone-view.ts";
import { AgentPicker, startPath, type Picking } from "./agent-picker.tsx";
import {
  issueListQuery,
  lastIssuesFloor,
  rememberIssuesFloor,
  useIssueSender,
  useLiveIssues,
} from "./api.ts";
import { holdRow, movesInWords, rowKey } from "./in-use.ts";
import { Filters, filtersSet } from "./issue-filters.tsx";
import {
  IssueCards,
  IssueTable,
  titleId,
  type IssueListProps,
  type Ticked,
} from "./issue-list.tsx";
import { IssuePanel } from "./issue-panel.tsx";

// The Issues page (its PRD, FR-788 to FR-815): every issue of a Floor's
// repository, or of every Floor's, by Work State, with who is on each. Its
// address keeps the Floor, the search, the filters, the order and the issue
// open. It keeps itself current from the event stream; what the Owner is
// using meanwhile stays where it is.

export interface IssuesPageProps {
  readonly place: IssuesPlace;
  /** The address asks for the open issue's Agent picker (FR-807). */
  readonly choose: boolean;
  /** `replace` when it is not a step to go back from. */
  readonly onPlace: (
    place: IssuesPlace,
    options?: { readonly replace?: boolean },
  ) => void;
}

/** Floors with a button of their own; the rest are in a list. */
const floorButtons = { wide: 6, phone: 2 } as const;

function FloorButtons({
  floors,
  floorId,
  onFloor,
  phone,
}: {
  floors: readonly { readonly id: string; readonly name: string }[];
  floorId: string | undefined;
  onFloor: (floorId: string | undefined) => void;
  phone: boolean;
}) {
  const id = useId();
  const most = phone ? floorButtons.phone : floorButtons.wide;
  // One more than fits is shown rather than a list of one.
  const cut = floors.length > most + 1 ? most : floors.length;
  const rest = floors.slice(cut);
  const button = (name: string, value: string | undefined) => (
    <Button
      key={value ?? "all"}
      type="button"
      size="sm"
      variant={floorId === value ? "default" : "outline"}
      aria-pressed={floorId === value}
      className="max-w-full"
      onClick={() => {
        onFloor(value);
      }}
    >
      <span className="truncate">{name}</span>
    </Button>
  );
  return (
    <div role="group" aria-label="Floor" className="flex flex-wrap gap-2">
      {button("All Floors", undefined)}
      {floors.slice(0, cut).map(({ id: each, name }) => button(name, each))}
      {rest.length > 0 && (
        <>
          <label htmlFor={id} className="sr-only">
            More Floors
          </label>
          <select
            id={id}
            className={`${selectClass} w-auto max-w-full`}
            value={rest.some((each) => each.id === floorId) ? floorId : ""}
            onChange={(event) => {
              if (event.target.value !== "") {
                onFloor(event.target.value);
              }
            }}
          >
            <option value="">More Floors</option>
            {rest.map((each) => (
              <option key={each.id} value={each.id}>
                {each.name}
              </option>
            ))}
          </select>
        </>
      )}
    </div>
  );
}

/** **New** (FR-790): on the Floor shown, or on the one it asks for. */
function NewMenu({
  floors,
  floorId,
}: {
  floors: readonly { readonly id: string; readonly name: string }[];
  floorId: string | undefined;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string>();
  const onto =
    floorId ?? picked ?? (floors.length === 1 ? floors[0]?.id : undefined);
  return (
    <>
      <Button
        type="button"
        aria-haspopup="dialog"
        disabled={floors.length === 0}
        onClick={() => {
          setOpen(true);
        }}
      >
        <Plus aria-hidden />
        New
      </Button>
      <Dialog
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        title="New"
        closeLabel="Close New"
        className="w-[min(28rem,calc(100vw-2rem))]"
      >
        <div className="space-y-4">
          {floorId === undefined && (
            <div className="space-y-1">
              <Label htmlFor={id}>On which Floor?</Label>
              <select
                id={id}
                className={selectClass}
                value={onto ?? ""}
                onChange={(event) => {
                  setPicked(
                    event.target.value === "" ? undefined : event.target.value,
                  );
                }}
              >
                <option value="">Choose a Floor</option>
                {floors.map((floor) => (
                  <option key={floor.id} value={floor.id}>
                    {floor.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {onto === undefined ? (
            <p className="text-muted-foreground">
              Choose the Floor first, then what to do there.
            </p>
          ) : (
            <ul className="space-y-1">
              {(
                [
                  ["build", "Build something new"],
                  ["bug", "Fix a bug"],
                ] as const
              ).map(([start, label]) => (
                <li key={start}>
                  <AppLink
                    href={managerScreenPath(onto, { start })}
                    className="min-h-11 font-medium"
                  >
                    {label}
                  </AppLink>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Dialog>
    </>
  );
}

const timeText = (iso: string): string => new Date(iso).toLocaleString();

/** When GitHub was last read, and for which Floors it now cannot be. */
function Freshness({ floors }: { floors: readonly IssueFloor[] }) {
  const failing = floors.filter(({ problem }) => problem !== null);
  const read = floors.flatMap(({ readAt }) => readAt ?? []);
  const oldest = read.toSorted()[0];
  return (
    <div className="space-y-1 text-sm">
      {failing.map(({ id, name, problem, readAt }) => (
        <p
          key={id}
          role="alert"
          className="rounded-md border border-l-4 border-l-tone-warning-foreground p-2"
        >
          {name}&apos;s issues could not be read from GitHub: {problem}{" "}
          {readAt === null
            ? "They have never been read."
            : `This is how they were at ${timeText(readAt)}.`}
        </p>
      ))}
      {failing.length < floors.length && (
        <p className="text-muted-foreground">
          {oldest === undefined ? (
            "GitHub has not been read yet."
          ) : (
            <>
              Last read from GitHub at{" "}
              <time dateTime={oldest}>{timeText(oldest)}</time>.
            </>
          )}
        </p>
      )}
    </div>
  );
}

const countText = (groups: IssueList["groups"]): string => {
  const total = groups.reduce((sum, { count }) => sum + count, 0);
  const closed = groups.find(({ state }) => state === "closed")?.count ?? 0;
  const said =
    total === 1 ? "1 issue" : `${total.toLocaleString("en-GB")} issues`;
  return `${said}${closed === 0 ? "" : `, ${closed.toLocaleString("en-GB")} of them closed`}.`;
};

/** How many of a folded Closed group are read, to follow what closes. */
const closedRead = 10;

/** The key, on this list, of the row that `element` is in. */
const rowOf = (element: Element | null): string | undefined =>
  element?.closest<HTMLElement>("[data-issue]")?.dataset["issue"];

/**
 * What the list shows as it changes: the row in use kept in its place, and
 * the focus in it (FR-814), with what changed group in words.
 */
function useSteadyList(
  data: IssueList | undefined,
  /** What was asked for: another is another list, not a change of it. */
  asked: string,
  /** The row the Agent picker is open for. */
  picking: string | undefined,
) {
  const list = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState<string>();
  const inUse = focused ?? picking;
  const [last, setLast] = useState<{
    readonly asked: string;
    readonly data: IssueList;
    readonly inUse: string | undefined;
    readonly groups: IssueList["groups"];
    readonly said: string;
  }>();
  if (
    data !== undefined &&
    (last?.data !== data || last.inUse !== inUse || last.asked !== asked)
  ) {
    const same = last?.asked === asked ? last : undefined;
    setLast({
      asked,
      data,
      inUse,
      groups: holdRow(same?.groups, data.groups, inUse),
      said:
        same === undefined
          ? ""
          : same.data === data
            ? same.said
            : movesInWords(same.data.groups, data.groups) || same.said,
    });
  }

  // A row that is moved in the page loses the focus: it is given back.
  const held = useRef<HTMLElement>(undefined);
  useLayoutEffect(() => {
    const element = held.current;
    if (
      element?.isConnected === true &&
      document.activeElement === document.body
    ) {
      element.focus({ preventScroll: true });
    }
  });
  const release = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(release.current);
    },
    [],
  );
  const onFocus = (event: FocusEvent) => {
    clearTimeout(release.current);
    if (event.target instanceof HTMLElement) {
      held.current = event.target;
      setFocused(rowOf(event.target));
    }
  };
  const onBlur = () => {
    clearTimeout(release.current);
    // After the focus has gone where it goes; leaving the window does not
    // leave the row.
    release.current = setTimeout(() => {
      if (list.current?.contains(document.activeElement) !== true) {
        held.current = undefined;
        setFocused(undefined);
      }
    }, 0);
  };
  return {
    list,
    steady: last?.groups,
    said: last?.said ?? "",
    onFocus,
    onBlur,
  };
}

export function IssuesPage({ place, choose, onPlace }: IssuesPageProps) {
  const router = useRouter();
  const open = useCallback(
    (path: string) => {
      router.history.push(path);
    },
    [router],
  );
  const phone = usePhoneView();
  const now = useNow().getTime();
  const { data: floors, isError: floorsFailed } = useQuery(floorsQuery);
  const sender = useIssueSender();
  const again = useLiveIssues(place.floorId);
  const { floorId, filters = {}, open: opened } = place;

  // Opened with nothing in its address, it shows the Floor it last did.
  const [first] = useState(() =>
    floorId === undefined &&
    opened === undefined &&
    place.sort === undefined &&
    filtersSet(filters) === 0 &&
    filters.text === undefined
      ? lastIssuesFloor()
      : undefined,
  );
  const [arrived, setArrived] = useState(first === undefined);
  const goesTo =
    !arrived && floorId === undefined && floors?.some(({ id }) => id === first)
      ? first
      : undefined;
  if (
    !arrived &&
    goesTo === undefined &&
    (floorId !== undefined || floors !== undefined || floorsFailed)
  ) {
    setArrived(true);
  }
  useEffect(() => {
    if (goesTo !== undefined) {
      onPlace({ floorId: goesTo }, { replace: true });
    }
  }, [goesTo, onPlace]);
  useEffect(() => {
    if (arrived) {
      rememberIssuesFloor(floorId);
    }
  }, [arrived, floorId]);

  // Which groups are open, where the Owner chose, and how many are shown.
  const view = JSON.stringify([floorId ?? null, filters, place.sort]);
  const [chosen, setChosen] = useState<{
    readonly view: string;
    readonly folded: Partial<Record<WorkState, boolean>>;
    readonly show: Partial<Record<WorkState, number>>;
  }>({ view, folded: {}, show: {} });
  const here = chosen.view === view ? chosen : { view, folded: {}, show: {} };
  const looking = filtersSet(filters) > 0 || filters.text !== undefined;
  const isOpen = (state: WorkState): boolean =>
    here.folded[state] ??
    (state === filters.state ||
      (state !== "closed" &&
        (state === "working" || floorId !== undefined || looking)));

  const request: IssueListRequest = {
    ...(floorId === undefined ? {} : { floorId }),
    filters,
    ...(place.sort === undefined
      ? {}
      : { sort: place.sort, descending: place.descending ?? false }),
    show: {
      closed: isOpen("closed") ? issuesShown : closedRead,
      ...here.show,
    },
  };
  const { data, error, isFetching, isPlaceholderData } = useQuery({
    ...issueListQuery(request, sender.csrf),
    enabled: sender.ready && arrived,
  });

  const [picking, setPicking] = useState<Picking>();
  const asked = JSON.stringify(request);
  const {
    list,
    steady,
    said: changes,
    onFocus,
    onBlur,
  } = useSteadyList(
    isPlaceholderData ? undefined : data,
    asked,
    picking?.issues.length === 1
      ? rowKey({ floorId: picking.floorId, issue: picking.issues[0] ?? 0 })
      : undefined,
  );
  // What is looked for is not in every group: only those it is in are shown.
  const groups = (steady ?? data?.groups)?.filter(
    ({ count, issues }) => !looking || count > 0 || issues.length > 0,
  );

  const [ticked, setTicked] = useState<Ticked>();
  const [busy, setBusy] = useState<string>();
  const [said, setSaid] = useState("");
  const [problem, setProblem] = useState<string>();
  const [refreshing, setRefreshing] = useState(false);

  // The address may ask for the picker, as the Notice that an Assigned
  // Agent is not available does: once, and it is then left out of it.
  const askedToChoose = choose ? opened : undefined;
  const [taken, setTaken] = useState<IssuesPlace["open"]>();
  if (askedToChoose !== taken) {
    setTaken(askedToChoose);
    if (askedToChoose !== undefined) {
      setPicking({
        floorId: askedToChoose.floorId,
        issues: [askedToChoose.issue],
      });
    }
  }
  useEffect(() => {
    if (askedToChoose !== undefined) {
      onPlace(place, { replace: true });
    }
  }, [askedToChoose, onPlace, place]);

  // Closing the panel gives the focus back to what opened it.
  const openKey = opened === undefined ? undefined : titleId(opened);
  const before = useRef(openKey);
  useEffect(() => {
    if (before.current !== undefined && openKey === undefined) {
      document.getElementById(before.current)?.focus();
    }
    before.current = openKey;
  }, [openKey]);

  const names = useMemo(
    () =>
      new Map(
        [...(data?.floors ?? []), ...(floors ?? [])].map(({ id, name }) => [
          id,
          name,
        ]),
      ),
    [data?.floors, floors],
  );
  const floorName = (id: string): string => names.get(id) ?? id;

  const letManagerChoose = async (row: IssueRow) => {
    setBusy(rowKey(row));
    setProblem(undefined);
    const answer = await sender.letManagerChoose(
      row.floorId,
      row.issue,
      row.mark,
    );
    setBusy(undefined);
    if (answer.ok) {
      setSaid(`The Manager chooses who works on #${String(row.issue)}.`);
      // The button pressed is gone: its row keeps the focus.
      if (opened === undefined) {
        document.getElementById(titleId(row))?.focus();
      }
    } else {
      setProblem(answer.message);
    }
  };
  const refresh = async () => {
    setRefreshing(true);
    setProblem(undefined);
    const answer = await sender.send(
      "POST",
      "/api/issues/refresh",
      floorId === undefined ? {} : { floorId },
    );
    setRefreshing(false);
    if (!answer.ok) {
      setProblem(answer.message);
    }
  };

  const listProps: IssueListProps | undefined =
    groups === undefined
      ? undefined
      : {
          groups,
          place,
          floorName,
          isOpen,
          onToggle: (state) => {
            setChosen({
              ...here,
              folded: { ...here.folded, [state]: !isOpen(state) },
            });
          },
          onMore: (state) => {
            const shown =
              groups.find((group) => group.state === state)?.issues.length ?? 0;
            setChosen({
              ...here,
              folded: { ...here.folded, [state]: true },
              show: {
                ...here.show,
                [state]: Math.max(shown, issuesShown) + issuesShown,
              },
            });
          },
          onPlace,
          ticked,
          onTicked: setTicked,
          onPick: (row) => {
            setPicking({ floorId: row.floorId, issues: [row.issue] });
          },
          onLetManager: (row) => void letManagerChoose(row),
          busy,
          now,
        };

  return (
    <section className="space-y-5">
      <PageHeader
        title="Issues"
        description="Every issue on GitHub, who is on it, and what it waits for."
        actions={
          <>
            <AppLink
              href="/overview"
              className="mr-2 text-sm pointer-coarse:min-h-11"
            >
              Overview
            </AppLink>
            <Button
              type="button"
              variant="outline"
              pending={refreshing}
              disabled={!sender.ready}
              onClick={() => void refresh()}
            >
              <RefreshCw aria-hidden />
              Refresh
            </Button>
            <NewMenu floors={floors ?? []} floorId={floorId} />
          </>
        }
      />
      <FloorButtons
        floors={floors ?? []}
        floorId={floorId}
        phone={phone}
        onFloor={(next) => {
          setTicked(undefined);
          // Another Floor has other Agents and Batches, and other issues.
          onPlace({
            ...place,
            floorId: next,
            filters: { ...filters, agent: undefined, batch: undefined },
            open: undefined,
          });
        }}
      />
      {floorsFailed && (
        <p role="alert" className="text-sm text-destructive">
          The Floors could not be loaded.
        </p>
      )}
      {floors?.length === 0 && (
        <p className="text-muted-foreground">
          No Floors yet. Add one in Floor Settings to see its issues here.
        </p>
      )}
      <Filters
        place={place}
        onPlace={onPlace}
        choices={data?.choices}
        floorName={floorName}
        phone={phone}
      />
      {data !== undefined && <Freshness floors={data.floors} />}
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {data === undefined
            ? `The issues could not be read: ${error.message}`
            : `The issues could not be read again: ${error.message} This is what they last were.`}
        </p>
      )}
      <p role="status" className="text-sm text-muted-foreground">
        {data === undefined
          ? error === null && floors?.length !== 0
            ? "Reading the issues…"
            : ""
          : isPlaceholderData && isFetching
            ? "Looking…"
            : countText(data.groups)}
      </p>
      <p role="status" className="sr-only" data-testid="issue-changes">
        {changes}
      </p>
      <p role="status" className="text-sm empty:hidden">
        {said}
      </p>
      <div
        className={
          opened === undefined
            ? ""
            : "lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:items-start lg:gap-4"
        }
      >
        <div
          ref={list}
          className={opened === undefined ? "" : "max-lg:hidden"}
          onFocus={onFocus}
          onBlur={onBlur}
        >
          {groups?.length === 0 && (
            <p className="rounded-xl border bg-card p-4 text-sm">
              No issue matches. Search for something else, or clear the filters.
            </p>
          )}
          {listProps !== undefined &&
            listProps.groups.length > 0 &&
            (phone ? (
              <IssueCards {...listProps} />
            ) : (
              <IssueTable {...listProps} />
            ))}
        </div>
        {opened !== undefined && (
          <IssuePanel
            key={titleId(opened)}
            floorId={opened.floorId}
            issue={opened.issue}
            now={now}
            busy={busy === rowKey(opened)}
            onClose={() => {
              onPlace({ ...place, open: undefined });
            }}
            onPick={(row) => {
              setPicking({ floorId: row.floorId, issues: [row.issue] });
            }}
            onLetManager={(row) => void letManagerChoose(row)}
            again={again}
            open={open}
          />
        )}
      </div>
      {(ticked !== undefined || problem !== undefined) && (
        <div className="sticky bottom-2 z-10 flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3 text-sm shadow-lg">
          {problem !== undefined && (
            <>
              <p role="alert" className="min-w-0 flex-1 text-destructive">
                {problem}
              </p>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setProblem(undefined);
                }}
              >
                Dismiss
              </Button>
            </>
          )}
          {ticked !== undefined && (
            <div
              role="group"
              aria-label="Issues ticked"
              className="flex w-full flex-wrap items-center gap-2"
            >
              <p role="status" className="mr-auto">
                {ticked.issues.length === 1
                  ? "1 issue"
                  : `${String(ticked.issues.length)} issues`}{" "}
                of {floorName(ticked.floorId)} ticked
              </p>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  open(startPath(ticked));
                }}
              >
                Start
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setPicking(ticked);
                }}
              >
                Give to one Agent
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setTicked(undefined);
                }}
              >
                Clear ticks
              </Button>
            </div>
          )}
        </div>
      )}
      <AgentPicker
        picking={picking}
        onClose={() => {
          setPicking(undefined);
        }}
        onDone={(what) => {
          setPicking(undefined);
          setSaid(what);
        }}
        open={open}
      />
    </section>
  );
}
