import {
  maxSearchLength,
  searchKindNames,
  searchKinds,
  searchResultsSchema,
  searchWordsOf,
  type OfficeSearchRequest,
  type SearchKind,
  type SearchResult,
} from "@ai-office/shared";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { ExternalLink, Search } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";

import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { cn } from "@/lib/utils.ts";

import { postJson, readApiError } from "./api.ts";
import { floorsQuery } from "./floors.ts";
import { sessionQuery } from "./session.ts";
import { useDebounced } from "./use-debounced.ts";

// The search box (Office search PRD, FR-362 to FR-364, FR-369): Ctrl+K, or
// Cmd+K on a Mac, opens it on any page, and so does a button. What is typed
// is searched for as the typing pauses. The arrows choose a result and
// Enter opens it, the box keeping the keyboard throughout; a screen reader
// is told how many there are and which is chosen. On a phone it fills the
// screen.

const selectClass =
  "h-9 w-full rounded-lg border border-input bg-card px-2 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm pointer-coarse:min-h-11 dark:bg-input/30";

const isExternal = (href: string): boolean => href.startsWith("https://");

function Result({
  result,
  id,
  chosen,
  onOpen,
  onChoose,
}: {
  readonly result: SearchResult;
  readonly id: string;
  readonly chosen: boolean;
  readonly onOpen: () => void;
  readonly onChoose: () => void;
}) {
  const router = useRouter();
  const element = useRef<HTMLAnchorElement>(null);
  const external = isExternal(result.href);
  useEffect(() => {
    if (chosen) {
      element.current?.scrollIntoView({ block: "nearest" });
    }
  }, [chosen]);
  const open = (event: MouseEvent) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey) {
      // In a new tab, as any link.
      return;
    }
    if (!external) {
      event.preventDefault();
      router.history.push(result.href);
    }
    onOpen();
  };
  return (
    <a
      ref={element}
      id={id}
      role="option"
      aria-selected={chosen}
      tabIndex={-1}
      href={result.href}
      {...(external && { target: "_blank", rel: "noreferrer" })}
      onClick={open}
      onMouseMove={onChoose}
      className={cn(
        "block space-y-1 rounded-lg px-3 py-2 outline-none",
        chosen && "bg-accent text-accent-foreground",
      )}
    >
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Badge tone="neutral">{searchKindNames[result.kind].one}</Badge>
        <span className="min-w-0 font-medium break-words">{result.title}</span>
        {external && (
          <>
            <ExternalLink aria-hidden className="size-3.5 shrink-0" />
            <span className="sr-only">(on GitHub)</span>
          </>
        )}
      </span>{" "}
      <span className="block text-xs text-muted-foreground">
        {result.floor === null
          ? "The Office"
          : `${result.floor.name}${result.floor.archived ? " (archived)" : ""}`}
        {result.at !== null &&
          ` · ${new Date(result.at).toLocaleDateString("en-GB", { dateStyle: "medium" })}`}
      </span>{" "}
      <span className="line-clamp-2 block text-xs break-words">
        {result.extract}
      </span>
    </a>
  );
}

function SearchForm({ onClose }: { readonly onClose: () => void }) {
  const id = useId();
  const { data: session } = useQuery(sessionQuery);
  const { data: floors } = useQuery(floorsQuery);
  const [text, setText] = useState("");
  const [kind, setKind] = useState<SearchKind>();
  const [floorId, setFloorId] = useState<string>();
  const [includeArchived, setIncludeArchived] = useState(false);
  const [chosen, setChosen] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  const settled = useDebounced(text.trim(), 150);
  const request: OfficeSearchRequest = {
    text: settled,
    ...(kind === undefined ? {} : { kind }),
    ...(floorId === undefined ? {} : { floorId }),
    ...(includeArchived ? { includeArchived } : {}),
  };
  const asked = searchWordsOf(settled).length > 0;
  const { data, error, isPlaceholderData } = useQuery({
    queryKey: ["office-search", request],
    queryFn: async () => {
      const response = await postJson(
        "/api/search",
        request,
        session?.csrfToken,
      );
      if (!response.ok) {
        const { message } = await readApiError(response);
        throw new Error(message ?? "The search did not work.");
      }
      return searchResultsSchema.parse(await response.json());
    },
    enabled: asked && session !== undefined,
    placeholderData: keepPreviousData,
    // What was found may change or go, and is not kept in the browser.
    gcTime: 0,
    retry: false,
  });
  // Archived ones too, once they are searched.
  const choices = (asked ? data?.floors : undefined) ?? floors;
  const results = asked ? (data?.results ?? []) : [];
  const current = Math.min(chosen, results.length - 1);
  const optionId = (index: number) => `${id}-option-${String(index)}`;

  const onKeyDown = (event: KeyboardEvent) => {
    const step =
      event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step !== 0 && results.length > 0) {
      event.preventDefault();
      setChosen((current + step + results.length) % results.length);
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      // Not a result of what was typed before.
      if (!isPlaceholderData && settled === text.trim()) {
        list.current
          ?.querySelector<HTMLElement>("[aria-selected=true]")
          ?.click();
      }
    }
  };

  const status = !asked
    ? ""
    : data === undefined || isPlaceholderData
      ? "Searching…"
      : results.length === 0
        ? "Nothing found."
        : data.more
          ? `The best ${String(results.length)} results. There are more: add a word, or narrow by kind or Floor.`
          : results.length === 1
            ? "1 result."
            : `${String(results.length)} results.`;

  return (
    <div className="space-y-3">
      <Input
        type="search"
        role="combobox"
        aria-label="Search the Office"
        aria-expanded={results.length > 0}
        aria-controls={`${id}-results`}
        aria-autocomplete="list"
        aria-describedby={`${id}-hint`}
        {...(results.length > 0 && {
          "aria-activedescendant": optionId(current),
        })}
        data-autofocus
        autoComplete="off"
        spellCheck={false}
        maxLength={maxSearchLength}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setChosen(0);
        }}
        onKeyDown={onKeyDown}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`${id}-kind`}>Kind</Label>
          <select
            id={`${id}-kind`}
            className={selectClass}
            value={kind ?? ""}
            onChange={(event) => {
              setKind(searchKinds.find((each) => each === event.target.value));
              setChosen(0);
            }}
          >
            <option value="">Every kind</option>
            {searchKinds.map((each) => (
              <option key={each} value={each}>
                {searchKindNames[each].several}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-floor`}>Floor</Label>
          <select
            id={`${id}-floor`}
            className={selectClass}
            value={floorId ?? ""}
            onChange={(event) => {
              setFloorId(
                event.target.value === "" ? undefined : event.target.value,
              );
              setChosen(0);
            }}
          >
            <option value="">Every Floor</option>
            {choices?.map((floor) => (
              <option key={floor.id} value={floor.id}>
                {floor.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          className="size-4"
          checked={includeArchived}
          onChange={(event) => {
            setIncludeArchived(event.target.checked);
            setChosen(0);
          }}
        />
        Include archived Floors
      </label>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        Issues, chats, Plans, Notices, Guidelines and settings. The arrow keys
        choose a result and Enter opens it.
      </p>
      <p role="status" className="text-xs text-muted-foreground">
        {error === null ? status : ""}
      </p>
      {error !== null && asked && (
        <p role="alert" className="text-destructive">
          {error.message}
        </p>
      )}
      <div
        ref={list}
        id={`${id}-results`}
        role="listbox"
        aria-label="Results"
        className={cn("space-y-1", isPlaceholderData && "opacity-60")}
      >
        {results.map((result, index) => (
          <Result
            key={result.key}
            result={result}
            id={optionId(index)}
            chosen={index === current}
            onOpen={onClose}
            onChoose={() => {
              setChosen(index);
            }}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * The search box, closed until Ctrl+K, Cmd+K or a button opens it. One for
 * the whole app, in its layout.
 */
export function OfficeSearch({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onOpenChange]);
  const close = () => {
    onOpenChange(false);
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title="Search"
      closeLabel="Close search"
      className="max-sm:m-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-screen max-sm:max-w-none max-sm:rounded-none max-sm:border-0"
    >
      <SearchForm onClose={close} />
    </Dialog>
  );
}

/** The button that opens the search box, saying its shortcut. */
export function SearchButton({
  collapsed = false,
  className,
  onOpen,
}: {
  /** Only its icon, as in the phone's header and the collapsed menu. */
  readonly collapsed?: boolean;
  readonly className?: string;
  readonly onOpen: () => void;
}) {
  const mac = /Mac|iPhone|iPad/.test(navigator.userAgent);
  return (
    <Button
      variant={collapsed ? "ghost" : "outline"}
      size={collapsed ? "icon" : "sm"}
      className={cn(!collapsed && "w-full justify-start", className)}
      aria-label={collapsed ? "Search the Office" : undefined}
      aria-keyshortcuts="Control+K Meta+K"
      title={`Search the Office (${mac ? "⌘K" : "Ctrl+K"})`}
      onClick={onOpen}
    >
      <Search aria-hidden />
      {!collapsed && (
        <>
          <span className="flex-1 text-left">Search the Office</span>
          <kbd aria-hidden className="font-sans text-xs text-muted-foreground">
            {mac ? "⌘K" : "Ctrl K"}
          </kbd>
        </>
      )}
    </Button>
  );
}
