import {
  issueSizes,
  issueSorts,
  pipelineStages,
  stageNames,
  workStateNames,
  workStates,
  type IssueFilters,
  type IssueList,
  type IssueSort,
  type IssuesPlace,
} from "@ai-office/shared";
import { ChevronDown, Search } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { selectClass } from "@/lib/utils.ts";

import { sizeNames } from "./issue-parts.tsx";

// The Issues page's search and filters (its PRD, FR-795), all kept in its
// address: they cover every issue, not only those shown.

/** How long the search waits for typing to pause, in milliseconds. */
export const searchDebounceMs = 300;

/** The filters set, besides the search. */
export const filtersSet = (filters: IssueFilters = {}): number =>
  Object.entries(filters).filter(
    ([key, value]) => key !== "text" && value !== undefined,
  ).length;

/** `filters` with one set to `value`, or left out when it is empty. */
export const withFilter = (
  filters: IssueFilters | undefined,
  key: keyof IssueFilters,
  value: string,
): IssueFilters =>
  Object.fromEntries(
    Object.entries({
      ...filters,
      [key]: value === "" ? undefined : key === "batch" ? Number(value) : value,
    }).filter(([, each]) => each !== undefined),
  );

const sortNames: Readonly<Record<IssueSort, string>> = {
  number: "Number",
  title: "Title",
  stage: "Stage",
  agent: "Agent",
  size: "Size",
  opened_by: "Opened by",
  changed: "Last changed",
};

function Choice({
  label,
  value,
  options,
  onChange,
  any = "Any",
}: {
  label: string;
  value: string | number | undefined;
  options: readonly { readonly value: string; readonly name: string }[];
  onChange: (value: string) => void;
  /** What none chosen says. */
  any?: string;
}) {
  const id = useId();
  const chosen = value === undefined ? "" : String(value);
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      <select
        id={id}
        className={selectClass}
        value={chosen}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        <option value="">{any}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.name}
          </option>
        ))}
        {/* The address may name one that nothing has now. */}
        {chosen !== "" && !options.some((each) => each.value === chosen) && (
          <option value={chosen}>{chosen}</option>
        )}
      </select>
    </div>
  );
}

const same = (value: string) => ({ value, name: value });

export function Filters({
  place,
  onPlace,
  choices,
  floorName,
  phone,
}: {
  place: IssuesPlace;
  onPlace: (place: IssuesPlace, options?: { replace?: boolean }) => void;
  choices: IssueList["choices"] | undefined;
  floorName: (floorId: string) => string;
  phone: boolean;
}) {
  const { filters = {} } = place;
  const id = useId();
  const [text, setText] = useState(filters.text ?? "");
  // What the address last had, or was last sent: anything else there came
  // from elsewhere, such as Back or Clear, and goes in the box.
  const [known, setKnown] = useState(filters.text ?? "");
  if ((filters.text ?? "") !== known) {
    setKnown(filters.text ?? "");
    setText(filters.text ?? "");
  }
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const search = useEffectEvent((value: string) => {
    const wanted = value.trim();
    if (wanted !== known) {
      setKnown(wanted);
      onPlace(
        { ...place, filters: withFilter(place.filters, "text", wanted) },
        { replace: true },
      );
    }
  });
  useEffect(() => {
    timer.current = setTimeout(() => {
      search(text);
    }, searchDebounceMs);
    return () => {
      clearTimeout(timer.current);
    };
  }, [text]);

  const set = (key: keyof IssueFilters) => (value: string) => {
    onPlace({ ...place, filters: withFilter(place.filters, key, value) });
  };
  const allFloors = place.floorId === undefined;
  const of = (name: string, floorId: string): string =>
    allFloors ? `${name} (${floorName(floorId)})` : name;
  const count = filtersSet(filters);

  const selects = (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
      <Choice
        label="Work State"
        value={filters.state}
        options={workStates.map((value) => ({
          value,
          name: workStateNames[value],
        }))}
        onChange={set("state")}
      />
      <Choice
        label="Stage"
        value={filters.stage}
        options={pipelineStages.map((value) => ({
          value,
          name: stageNames[value],
        }))}
        onChange={set("stage")}
      />
      <Choice
        label="Agent"
        value={filters.agent}
        options={(choices?.agents ?? []).map((agent) => ({
          value: agent.id,
          name: of(agent.name, agent.floorId),
        }))}
        onChange={set("agent")}
      />
      <Choice
        label="Label"
        value={filters.label}
        options={(choices?.labels ?? []).map(same)}
        onChange={set("label")}
      />
      <Choice
        label="Size"
        value={filters.size}
        options={issueSizes.map((value) => ({ value, name: sizeNames[value] }))}
        onChange={set("size")}
      />
      <Choice
        label="Batch"
        value={filters.batch}
        options={(choices?.batches ?? []).map((batch) => ({
          value: String(batch.id),
          name: of(`Batch ${String(batch.id)}`, batch.floorId),
        }))}
        onChange={set("batch")}
      />
      <Choice
        label="Opened by"
        value={filters.openedBy}
        options={(choices?.openedBy ?? []).map(same)}
        onChange={set("openedBy")}
      />
      <Choice
        label="Sort by"
        any="Default order"
        value={place.sort}
        options={issueSorts.map((value) => ({
          value,
          name: sortNames[value],
        }))}
        onChange={(value) => {
          const sort = issueSorts.find((each) => each === value);
          onPlace({
            ...place,
            sort,
            // The latest change first is what is looked for.
            descending: sort === undefined ? undefined : sort === "changed",
          });
        }}
      />
    </div>
  );
  let shown: ReactNode = selects;
  if (phone) {
    shown = (
      <details className="group">
        <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
          <ChevronDown
            aria-hidden
            className="size-4 shrink-0 -rotate-90 group-open:rotate-0"
          />
          Filters and order{count > 0 ? ` (${String(count)} set)` : ""}
        </summary>
        {selects}
      </details>
    );
  }

  return (
    <search aria-label="Issues" className="block space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <form
          className="min-w-0 flex-1 basis-60 space-y-1 sm:max-w-md"
          onSubmit={(event) => {
            event.preventDefault();
            clearTimeout(timer.current);
            const wanted = text.trim();
            setKnown(wanted);
            onPlace(
              { ...place, filters: withFilter(place.filters, "text", wanted) },
              { replace: true },
            );
          }}
        >
          <Label htmlFor={id} className="text-xs">
            Search
          </Label>
          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              id={id}
              type="search"
              maxLength={200}
              value={text}
              placeholder="Number, title or description"
              className="pl-8"
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
          </div>
        </form>
        {(count > 0 || (filters.text ?? "") !== "") && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setText("");
              onPlace({ ...place, filters: {} });
            }}
          >
            Clear
          </Button>
        )}
      </div>
      {shown}
    </search>
  );
}
