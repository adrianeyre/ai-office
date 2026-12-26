import {
  mcpCatalogue,
  mcpCategories,
  mcpSignInTypes,
  type McpCatalogueEntry,
  type McpCategory,
  type McpServer,
  type McpSignInType,
} from "@ai-office/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Plug } from "lucide-react";
import { useCallback, useId, useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { PageHeader } from "@/components/ui/page-header.tsx";
import { selectClass } from "@/lib/utils.ts";

import { AddServer } from "./add-server.tsx";
import { searchCatalogue, type CatalogueSearch } from "./catalogue-search.ts";
import { DocsLink } from "./docs-link.tsx";
import { plural, ServiceIcon } from "./look.tsx";
import { mcpOverviewQuery } from "./queries.ts";

// The MCP Catalogue (`/mcp-servers/catalogue`; MCP Servers PRD, FR-309 to
// FR-313): every service AI Office knows how to connect to, by category,
// with a search and filters kept in the address. Choosing one opens what to
// do there and the form that adds it.

/** A service: its name chooses it, anywhere on the card but its links. */
function Service({
  entry,
  added,
  onChoose,
}: {
  entry: McpCatalogueEntry;
  added: readonly McpServer[];
  onChoose: (entry: McpCatalogueEntry) => void;
}) {
  const id = useId();
  return (
    <li className="relative flex flex-col gap-3 rounded-xl border bg-card p-3 transition-colors hover:border-input hover:bg-accent">
      <div className="flex items-start gap-3">
        <ServiceIcon service={entry.id} />
        <div className="min-w-0">
          <button
            type="button"
            aria-describedby={id}
            className="text-left text-sm font-semibold after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-ring"
            onClick={() => {
              onChoose(entry);
            }}
          >
            {entry.name}
          </button>
          <p id={id} className="text-xs text-muted-foreground">
            {entry.about}
          </p>
        </div>
      </div>
      <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
        <Badge tone="neutral">{mcpSignInTypes[entry.signIn]}</Badge>
        {entry.tried !== undefined && <Badge tone="info">Tried</Badge>}
        {added.map((server) => (
          <Link
            key={server.id}
            to="/mcp-servers"
            search={{ server: server.id }}
            className="relative z-10 underline underline-offset-4"
          >
            Added{server.name === entry.name ? "" : ` as ${server.name}`}
            {server.name === entry.name && (
              <span className="sr-only">: open {server.name}</span>
            )}
          </Link>
        ))}
        <DocsLink entry={entry} className="relative z-10 ml-auto" />
      </div>
    </li>
  );
}

function Filter<Value extends string>({
  label,
  all,
  value,
  options,
  onChange,
}: {
  label: string;
  all: string;
  value: Value | undefined;
  options: readonly {
    readonly value: Value;
    readonly name: string;
    readonly count: number;
  }[];
  onChange: (value: Value | undefined) => void;
}) {
  const id = useId();
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        className={selectClass}
        value={value ?? ""}
        onChange={(event) => {
          onChange(
            options.find((each) => each.value === event.target.value)?.value,
          );
        }}
      >
        <option value="">{all}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.name} ({option.count})
          </option>
        ))}
      </select>
    </div>
  );
}

export function McpCataloguePage({
  search: { q = "", category, type },
  onSearchChange,
  onAdded,
}: {
  search: CatalogueSearch;
  onSearchChange: (search: CatalogueSearch) => void;
  onAdded: (server: McpServer) => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const { data: overview, isError } = useQuery(mcpOverviewQuery);
  const [chosen, setChosen] = useState<McpCatalogueEntry | "other">();
  // Typed here at once; the address follows.
  const [words, setWords] = useState(q);
  const found = useMemo(
    () => searchCatalogue({ q: words, category, type }),
    [words, category, type],
  );
  const change = (next: {
    readonly q?: string;
    readonly category?: McpCategory | undefined;
    readonly type?: McpSignInType | undefined;
  }) => {
    const all = { q: words, category, type, ...next };
    onSearchChange({ ...all, q: all.q.trim() === "" ? undefined : all.q });
  };
  const close = useCallback(() => {
    setChosen(undefined);
  }, []);
  const entry = chosen === "other" ? undefined : chosen;
  const other = (
    <Button
      variant="outline"
      onClick={() => {
        setChosen("other");
      }}
    >
      <Plug aria-hidden />
      Another server
    </Button>
  );

  return (
    <section className="space-y-6">
      <PageHeader
        eyebrow={<Link to="/mcp-servers">MCP Servers</Link>}
        title="MCP Catalogue"
        description={`${String(mcpCatalogue.length)} services AI Office knows how to connect to. Choose one to see what to do there and add it, or add any other server by its address.`}
        actions={other}
      />
      {isError && (
        <p role="alert" className="text-sm text-destructive">
          The MCP Servers you have could not be loaded, so none can be added
          now.
        </p>
      )}
      <div
        role="search"
        aria-label="MCP Catalogue"
        className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr]"
      >
        <div className="space-y-1 sm:col-span-2 lg:col-span-1">
          <Label htmlFor={`${id}-q`}>Search</Label>
          <Input
            id={`${id}-q`}
            type="search"
            autoComplete="off"
            placeholder="A name, category, type or task"
            value={words}
            onChange={(event) => {
              setWords(event.target.value);
              change({ q: event.target.value });
            }}
          />
        </div>
        <Filter
          label="Category"
          all="Every category"
          value={category}
          options={found.categories}
          onChange={(next) => {
            change({ category: next });
          }}
        />
        <Filter
          label="Type"
          all="Every type"
          value={type}
          options={found.types}
          onChange={(next) => {
            change({ type: next });
          }}
        />
      </div>
      <p role="status" className="text-sm text-muted-foreground">
        {found.count === 0
          ? "No service matches. Try fewer words, or add it by its address with Another server."
          : `${plural(found.count, "service")} found.`}
      </p>
      {found.groups.map((group) => (
        <section
          key={group.category}
          aria-labelledby={`${id}-${group.category}`}
          className="space-y-3"
        >
          <h2 id={`${id}-${group.category}`} className="text-lg font-semibold">
            {mcpCategories[group.category]}{" "}
            <span className="text-sm font-normal text-muted-foreground">
              {group.entries.length}
            </span>
          </h2>
          <ul
            role="list"
            className="grid auto-rows-fr gap-3 sm:grid-cols-2 xl:grid-cols-3"
          >
            {group.entries.map((each) => (
              <Service
                key={each.id}
                entry={each}
                added={(overview?.servers ?? []).filter(
                  ({ service }) => service === each.id,
                )}
                onChoose={setChosen}
              />
            ))}
          </ul>
        </section>
      ))}
      <Dialog
        open={chosen !== undefined && overview !== undefined}
        onClose={close}
        title={entry === undefined ? "Add another server" : `Add ${entry.name}`}
        closeLabel="Close"
      >
        {chosen !== undefined && overview !== undefined && (
          <AddServer
            key={entry?.id ?? "other"}
            entry={entry}
            servers={overview.servers}
            callbackUrl={overview.callbackUrl}
            onAdded={(server) => {
              void queryClient.invalidateQueries(mcpOverviewQuery);
              onAdded(server);
            }}
          />
        )}
      </Dialog>
    </section>
  );
}
