import {
  loosensMcpTool,
  mcpServerDetailSchema,
  mcpToolSettings,
  suggestedMcpSetting,
  visibleText,
  type McpServer,
  type McpTool,
  type McpToolDefinition,
  type McpToolSetting,
  type SetMcpToolsRequest,
} from "@ai-office/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { cn } from "@/lib/utils.ts";

import { sendJson } from "../api.ts";
import { lineDiff } from "../line-diff.ts";
import { OwnerProofFields, useOwnerProof } from "../owner-proof.tsx";
import { sessionQuery } from "../session.ts";
import { plural } from "./look.tsx";
import {
  mcpDetailQuery,
  mcpOverviewQuery,
  mcpServerPath,
  readMcpError,
} from "./queries.ts";
import { SavedNote } from "./saved-note.tsx";

// A server's tools (MCP Servers PRD, FR-287 to FR-290): each is allow, ask
// or off for every caller with access. Everything a tool says of itself is
// its server's own text, shown as plain text with what cannot be seen
// written out, and its "only reads" label is only its server's word.

const settingNames: Readonly<Record<McpToolSetting, string>> = {
  allow: "Allow",
  ask: "Ask me",
  off: "Off",
};

const settingClasses: Readonly<Record<McpToolSetting, string>> = {
  allow: "has-checked:bg-tone-success has-checked:text-tone-success-foreground",
  ask: "has-checked:bg-tone-warning has-checked:text-tone-warning-foreground",
  off: "has-checked:bg-tone-neutral has-checked:text-tone-neutral-foreground",
};

/** More tools than this can be searched. */
const searchFrom = 10;

const labelWords = (readOnly: boolean | null): string =>
  readOnly === true
    ? "The server says it only reads"
    : readOnly === false
      ? "The server says it makes changes"
      : "The server does not say whether it only reads";

/**
 * Whether a tool's suggestion came from the configuration it was imported
 * with: it is not the one AI Office makes itself.
 */
const fromImport = ({ readOnly, suggestion }: McpTool): boolean =>
  suggestion !== suggestedMcpSetting(readOnly);

/** What a tool says, as text two versions of it are compared in. */
const definitionText = (tool: McpToolDefinition): string =>
  visibleText(
    [
      ...(tool.title === null ? [] : [`Title: ${tool.title}`]),
      labelWords(tool.readOnly),
      "",
      tool.description ?? "No description.",
      "",
      `Inputs: ${JSON.stringify(tool.inputSchema, null, 2)}`,
    ].join("\n"),
  );

const preClass =
  "max-h-72 overflow-auto rounded-md border bg-muted/50 p-2 font-mono text-xs break-words whitespace-pre-wrap";

/** What changed since the Owner last set it (FR-289). */
function Changes({ tool }: { tool: McpTool }) {
  if (tool.previous === null) {
    return null;
  }
  const lines = lineDiff(definitionText(tool.previous), definitionText(tool));
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium">What changed</p>
      <pre tabIndex={0} aria-label="What changed" className={preClass}>
        {lines.map(({ kind, text }, at) => (
          <span
            key={at}
            className={cn(
              "block",
              kind === "removed" &&
                "bg-tone-danger text-tone-danger-foreground",
              kind === "added" &&
                "bg-tone-success text-tone-success-foreground",
            )}
          >
            {kind === "same" ? "  " : kind === "removed" ? "− " : "+ "}
            {kind !== "same" && (
              <span className="sr-only">
                {kind === "removed" ? "Before: " : "Now: "}
              </span>
            )}
            {text}
          </span>
        ))}
      </pre>
    </div>
  );
}

function ToolRow({
  tool,
  chosen,
  onChoose,
}: {
  tool: McpTool;
  /** The setting picked and not yet saved. */
  chosen: McpToolSetting | undefined;
  onChoose: (setting: McpToolSetting) => void;
}) {
  const id = useId();
  const name = visibleText(tool.name);
  const now = chosen ?? (tool.review === null ? tool.setting : undefined);
  return (
    <li className="item-row space-y-2 px-3 py-3">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-52">
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-medium break-all">
              {name}
            </span>
            {tool.review === "new" && <Badge tone="info">New</Badge>}
            {tool.review === "changed" && (
              <Badge tone="warning">Changed: off until you review it</Badge>
            )}
          </p>
          <p className="text-xs text-muted-foreground">
            {labelWords(tool.readOnly)}.
          </p>
        </div>
        <fieldset className="flex shrink-0 overflow-hidden rounded-lg border border-input/60">
          <legend className="sr-only">{name}</legend>
          {mcpToolSettings.map((setting) => (
            <label
              key={setting}
              className={cn(
                "relative flex h-8 cursor-pointer items-center border-l px-3 text-xs font-medium first:border-l-0 has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-[var(--focus-ring)] pointer-coarse:h-11",
                settingClasses[setting],
              )}
            >
              <input
                type="radio"
                name={id}
                className="absolute inset-0 h-full! w-full! cursor-pointer appearance-none opacity-0"
                checked={now === setting}
                onChange={() => {
                  onChoose(setting);
                }}
                // One that waits for a review is confirmed off too.
                onClick={() => {
                  if (tool.review !== null) {
                    onChoose(setting);
                  }
                }}
              />
              {settingNames[setting]}
            </label>
          ))}
        </fieldset>
      </div>
      {tool.description !== null && (
        <p className="line-clamp-3 text-sm break-words whitespace-pre-line">
          {visibleText(tool.description)}
        </p>
      )}
      {tool.review === "changed" ? (
        <Changes tool={tool} />
      ) : (
        <details className="text-xs">
          <summary className="w-fit text-muted-foreground">
            All it says of itself
          </summary>
          <pre
            tabIndex={0}
            aria-label={`All ${name} says of itself`}
            className={cn(preClass, "mt-1")}
          >
            {definitionText(tool)}
          </pre>
        </details>
      )}
      {tool.setting !== tool.suggestion && chosen === undefined && (
        <p className="text-xs text-muted-foreground">
          {fromImport(tool)
            ? "Set in the configuration you imported"
            : "Suggested"}
          : {settingNames[tool.suggestion].toLowerCase()}.
        </p>
      )}
    </li>
  );
}

export function ToolSettings({ server }: { server: McpServer }) {
  const id = useId();
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const { data, isError } = useQuery(mcpDetailQuery(server.id));
  const proof = useOwnerProof();
  const [chosen, setChosen] = useState<ReadonlyMap<string, McpToolSetting>>(
    new Map(),
  );
  const [search, setSearch] = useState("");
  const [problem, setProblem] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [said, setSaid] = useState<string>();

  if (isError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        The tools could not be loaded.
      </p>
    );
  }
  if (data === undefined) {
    return <p className="text-sm text-muted-foreground">Loading the tools…</p>;
  }
  const { tools } = data;
  if (tools.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {server.state === "sign_in_needed"
          ? `Sign in to ${server.name} to see its tools.`
          : `${server.name} has listed no tools.`}
      </p>
    );
  }
  const changes = tools.flatMap((tool) => {
    const setting = chosen.get(tool.name);
    return setting === undefined ||
      (setting === tool.setting && tool.review === null)
      ? []
      : [{ tool, setting }];
  });
  const loosens = changes.some(({ tool, setting }) =>
    loosensMcpTool(tool.setting, setting),
  );
  const waiting = tools.filter(
    ({ review, setting, suggestion }) =>
      review !== null || (setting === "off" && suggestion !== "off"),
  );
  const needle = search.trim().toLowerCase();
  const shown = tools
    .filter(
      ({ name, description }) =>
        name.toLowerCase().includes(needle) ||
        (description ?? "").toLowerCase().includes(needle),
    )
    // Those that wait for the Owner come first.
    .sort((a, b) => Number(b.review !== null) - Number(a.review !== null));

  const forget = () => {
    setChosen(new Map());
    setProblem(undefined);
    proof.reset();
  };
  const save = async () => {
    setProblem(undefined);
    if (loosens && !proof.ready()) {
      return;
    }
    setSaving(true);
    try {
      const response = await sendJson(
        "PUT",
        `${mcpServerPath(server.id)}/tools`,
        {
          tools: changes.map(({ tool: { name, version }, setting }) => ({
            name,
            version,
            setting,
          })),
          ...(loosens ? proof.proof : {}),
        } satisfies SetMcpToolsRequest,
        session?.csrfToken,
      );
      if (!response.ok) {
        const error = await readMcpError(response);
        if (!proof.refused(error)) {
          setProblem(error.message ?? "The tools were not changed.");
          // One changed since it was looked at: show it as it is now.
          await queryClient.invalidateQueries(mcpDetailQuery(server.id));
        }
        return;
      }
      queryClient.setQueryData(
        mcpDetailQuery(server.id).queryKey,
        mcpServerDetailSchema.parse(await response.json()),
      );
      await queryClient.invalidateQueries(mcpOverviewQuery);
      forget();
      setSaid("Saved. It applies from the next call.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="text-sm text-muted-foreground">
        For everyone who may use {server.name}. <strong>Ask me</strong> holds a
        call until you answer its Notice. Whether a tool only reads is the
        server&apos;s own word, so check what each does.
      </p>
      {waiting.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg bg-tone-info p-3 text-sm text-tone-info-foreground">
          <p className="min-w-0 flex-1 basis-48">
            {plural(waiting.length, "tool")}{" "}
            {waiting.length === 1 ? "is" : "are"} off until you choose. AI
            Office suggests allowing those said to only read, and asking for the
            rest.
            {waiting.some(fromImport) &&
              " Where the configuration you imported says something else, that is what is suggested: check each."}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="text-foreground"
            onClick={() => {
              setSaid(undefined);
              setChosen(
                new Map([
                  ...chosen,
                  ...waiting.map(
                    ({ name, suggestion }) => [name, suggestion] as const,
                  ),
                ]),
              );
            }}
          >
            Choose what is suggested
          </Button>
        </div>
      )}
      {tools.length > searchFrom && (
        <div className="space-y-1">
          <Label htmlFor={`${id}-search`}>Find a tool</Label>
          <Input
            id={`${id}-search`}
            type="search"
            autoComplete="off"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
            }}
          />
        </div>
      )}
      <ul aria-label="Tools" className="divide-y rounded-lg border">
        {shown.map((tool) => (
          <ToolRow
            key={tool.name}
            tool={tool}
            chosen={chosen.get(tool.name)}
            onChoose={(setting) => {
              setSaid(undefined);
              setChosen(new Map(chosen).set(tool.name, setting));
            }}
          />
        ))}
        {shown.length === 0 && (
          <li className="p-3 text-sm text-muted-foreground">
            No tool is called that.
          </li>
        )}
      </ul>
      {loosens && (
        <OwnerProofFields
          id={`${id}-proof`}
          reason="Letting Agents and API keys do more needs the password you sign in with."
          state={proof}
        />
      )}
      {problem !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      {changes.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            size="sm"
            pending={saving}
            disabled={session === undefined || (loosens && !proof.canProve)}
          >
            {saving ? "Saving…" : `Save ${plural(changes.length, "tool")}`}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={forget}>
            Cancel
          </Button>
        </div>
      )}
      {said !== undefined && changes.length === 0 && (
        <SavedNote>{said}</SavedNote>
      )}
    </form>
  );
}
