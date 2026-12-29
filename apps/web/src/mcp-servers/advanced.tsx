import {
  maxMcpAdvancedRows,
  mcpAdvancedInputSchema,
  mcpBodyFormatNames,
  mcpBodyFormats,
  mcpMessagePlaceholder,
  type McpAdvancedInput,
  type McpAdvancedRowInput,
  type McpBodyFormat,
  type McpServer,
  type McpShownAdvanced,
  type McpShownAdvancedRow,
} from "@ai-office/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { Select } from "@/components/ui/select.tsx";
import { cn } from "@/lib/utils.ts";

import { sendJson } from "../api.ts";
import { OwnerProofFields, useOwnerProof } from "../owner-proof.tsx";
import { sessionQuery } from "../session.ts";
import { plural } from "./look.tsx";
import { mcpDetailQuery, mcpServerPath, readMcpError } from "./queries.ts";
import { SavedNote } from "./saved-note.tsx";

// Advanced Configuration (MCP Servers PRD, §6.7): headers and query
// parameters sent with every request to an MCP Server, and a body to put
// its messages in, in any format. A secret's value is never shown again: it
// can be kept, replaced or removed.

interface DraftRow {
  readonly key: string;
  /** The saved row it was, if it was one. */
  readonly id?: string;
  readonly name: string;
  /** Undefined for a saved secret that is kept as it is. */
  readonly value: string | undefined;
  readonly secret: boolean;
}

/** What is typed so far. Each body format's text is one text. */
export interface AdvancedDraft {
  readonly headers: readonly DraftRow[];
  readonly query: readonly DraftRow[];
  readonly format: McpBodyFormat | "none";
  readonly text: string;
  readonly contentType: string;
  readonly fields: readonly DraftRow[];
}

const newRow = (row: Partial<DraftRow> = {}): DraftRow => ({
  key: crypto.randomUUID(),
  name: "",
  value: "",
  // Most of what a service asks for is a key, so hiding it is the start.
  secret: true,
  ...row,
});

/** What each format begins as, so the message's place is there to see. */
const starts: Readonly<Record<McpBodyFormat, string>> = {
  json: "{}",
  form_data: "",
  form_urlencoded: "",
  text: mcpMessagePlaceholder,
  xml: `<request>${mcpMessagePlaceholder}</request>`,
  html: `<pre>${mcpMessagePlaceholder}</pre>`,
  javascript: `const message = ${mcpMessagePlaceholder};`,
  yaml: `message: ${mcpMessagePlaceholder}`,
  graphql: `mutation {\n  mcp(message: ${mcpMessagePlaceholder})\n}`,
  other: mcpMessagePlaceholder,
};

const isForm = (
  format: AdvancedDraft["format"],
): format is "form_data" | "form_urlencoded" =>
  format === "form_data" || format === "form_urlencoded";

export const emptyAdvancedDraft: AdvancedDraft = {
  headers: [],
  query: [],
  format: "none",
  text: "",
  contentType: "",
  fields: [],
};

export function advancedDraftOf(shown: McpShownAdvanced): AdvancedDraft {
  const rows = (all: readonly McpShownAdvancedRow[]) =>
    all.map(({ id, name, value, secret }) => ({
      key: id,
      id,
      name,
      value: value ?? undefined,
      secret,
    }));
  const { body } = shown;
  return {
    headers: rows(shown.headers),
    query: rows(shown.query),
    format: body?.format ?? "none",
    text: body !== null && "text" in body ? body.text : "",
    contentType: body !== null && "contentType" in body ? body.contentType : "",
    fields: body !== null && "fields" in body ? rows(body.fields) : [],
  };
}

/** The draft as it is saved, or what is wrong with it. */
export function advancedInputOf(
  draft: AdvancedDraft,
):
  | { readonly input: McpAdvancedInput }
  | { readonly problems: readonly string[] } {
  const rows = (all: readonly DraftRow[]): McpAdvancedRowInput[] =>
    all.map(({ id, name, value, secret }) => ({
      ...(id === undefined ? {} : { id }),
      name,
      ...(value === undefined ? {} : { value }),
      secret,
    }));
  const { format, text, contentType } = draft;
  const parsed = mcpAdvancedInputSchema.safeParse({
    headers: rows(draft.headers),
    query: rows(draft.query),
    body:
      format === "none"
        ? null
        : isForm(format)
          ? { format, fields: rows(draft.fields) }
          : { format, text, ...(format === "other" ? { contentType } : {}) },
  });
  return parsed.success
    ? { input: parsed.data }
    : {
        problems: [
          ...new Set(parsed.error.issues.map(({ message }) => message)),
        ],
      };
}

/** What a configuration has in it, for its closed button; "" for nothing. */
const summaryOf = ({ headers, query, format }: AdvancedDraft): string =>
  [
    ...(headers.length === 0 ? [] : [plural(headers.length, "header")]),
    ...(query.length === 0 ? [] : [plural(query.length, "query parameter")]),
    ...(format === "none" ? [] : [`${mcpBodyFormatNames[format]} body`]),
  ].join(", ");

/** "Advanced Configuration": opens what is under it, closed at first. */
export function AdvancedSection({
  draft,
  children,
}: {
  draft: AdvancedDraft | undefined;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const summary = draft === undefined ? "" : summaryOf(draft);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => {
            setOpen(!open);
          }}
        >
          <ChevronDown
            aria-hidden
            className={cn("transition-transform", open && "rotate-180")}
          />
          Advanced Configuration
        </Button>
        {summary !== "" && (
          <span className="text-xs text-muted-foreground">{summary}</span>
        )}
      </div>
      <div id={id} hidden={!open}>
        {open && children}
      </div>
    </div>
  );
}

function Rows({
  legend,
  hint,
  one,
  rows,
  onChange,
}: {
  legend: string;
  hint: string;
  /** What one row is, such as "header". */
  one: string;
  rows: readonly DraftRow[];
  onChange: (rows: readonly DraftRow[]) => void;
}) {
  const id = useId();
  const change = (key: string, to: Partial<DraftRow>) => {
    onChange(rows.map((row) => (row.key === key ? { ...row, ...to } : row)));
  };
  return (
    <fieldset className="space-y-2" aria-describedby={`${id}-hint`}>
      <legend className="text-sm font-medium">{legend}</legend>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {hint}
      </p>
      {rows.map((row, at) => {
        const which = `${one} ${String(at + 1)}`;
        const kept = row.value === undefined;
        return (
          <div
            key={row.key}
            role="group"
            aria-label={which}
            className="flex flex-wrap items-center gap-2"
          >
            <Input
              aria-label={`Name of ${which}`}
              placeholder="Name"
              autoComplete="off"
              spellCheck={false}
              className="min-w-24 flex-1"
              value={row.name}
              onChange={(event) => {
                change(row.key, { name: event.target.value });
              }}
            />
            <Input
              aria-label={`Value of ${which}`}
              placeholder={kept ? "Saved, not shown" : "Value"}
              type={row.secret ? "password" : "text"}
              autoComplete="off"
              spellCheck={false}
              className="min-w-24 flex-1"
              value={row.value ?? ""}
              onChange={(event) => {
                change(row.key, { value: event.target.value });
              }}
            />
            <Label className="flex items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                aria-label={`${which} is secret`}
                className="size-4"
                checked={row.secret}
                onChange={({ target }) => {
                  change(row.key, {
                    secret: target.checked,
                    // A kept secret is not shown by calling it none.
                    ...(kept ? { value: "" } : {}),
                  });
                }}
              />
              Secret
            </Label>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={`Remove ${which}`}
              onClick={() => {
                onChange(rows.filter(({ key }) => key !== row.key));
              }}
            >
              <Trash2 aria-hidden />
            </Button>
          </div>
        );
      })}
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={rows.length >= maxMcpAdvancedRows}
        onClick={() => {
          onChange([...rows, newRow()]);
        }}
      >
        <Plus aria-hidden />
        Add a {one}
      </Button>
    </fieldset>
  );
}

const bodyHint = (format: AdvancedDraft["format"]): string => {
  switch (format) {
    case "none":
      return "The MCP message is sent as it is, which is what most servers need.";
    case "json":
      return `These fields are added to each MCP message, whose own fields win. Or write "${mcpMessagePlaceholder}" as a value, to put the whole message there.`;
    default:
      return `${mcpMessagePlaceholder} stands for the MCP message, and has to be there.`;
  }
};

/** Every field of a configuration. */
export function AdvancedFields({
  draft,
  onChange,
}: {
  draft: AdvancedDraft;
  onChange: (draft: AdvancedDraft) => void;
}) {
  const id = useId();
  const { format } = draft;
  const change = (to: Partial<AdvancedDraft>) => {
    onChange({ ...draft, ...to });
  };
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">
        Sent with every request to this server. A secret is stored encrypted and
        never shown again.
      </p>
      <Rows
        legend="Headers"
        hint="Such as X-Api-Key. AI Office sets those that MCP and its sign-in need."
        one="header"
        rows={draft.headers}
        onChange={(headers) => {
          change({ headers });
        }}
      />
      <Rows
        legend="Query parameters"
        hint="Added to the end of the server's address."
        one="query parameter"
        rows={draft.query}
        onChange={(query) => {
          change({ query });
        }}
      />
      <div className="space-y-2">
        <Label htmlFor={`${id}-format`}>Body</Label>
        <Select
          id={`${id}-format`}
          aria-describedby={`${id}-body-hint`}
          value={format}
          onChange={(event) => {
            const to = event.target.value as AdvancedDraft["format"];
            const untouched =
              draft.text === "" || Object.values(starts).includes(draft.text);
            change({
              format: to,
              ...(to !== "none" && !isForm(to) && untouched
                ? { text: starts[to] }
                : {}),
              ...(isForm(to) && draft.fields.length === 0
                ? {
                    fields: [
                      newRow({
                        name: "message",
                        value: mcpMessagePlaceholder,
                        secret: false,
                      }),
                    ],
                  }
                : {}),
            });
          }}
        >
          <option value="none">None</option>
          {mcpBodyFormats.map((each) => (
            <option key={each} value={each}>
              {mcpBodyFormatNames[each]}
            </option>
          ))}
        </Select>
        <p id={`${id}-body-hint`} className="text-xs text-muted-foreground">
          {bodyHint(format)}
        </p>
        {format === "other" && (
          <div className="space-y-1">
            <Label htmlFor={`${id}-type`}>Content type</Label>
            <Input
              id={`${id}-type`}
              autoComplete="off"
              spellCheck={false}
              placeholder="application/vnd.example+json"
              value={draft.contentType}
              onChange={(event) => {
                change({ contentType: event.target.value });
              }}
            />
          </div>
        )}
        {isForm(format) ? (
          <Rows
            legend="Form fields"
            hint="One that is not secret holds the message."
            one="form field"
            rows={draft.fields}
            onChange={(fields) => {
              change({ fields });
            }}
          />
        ) : (
          format !== "none" && (
            <div className="space-y-1">
              <Label htmlFor={`${id}-text`}>
                {mcpBodyFormatNames[format]} body
              </Label>
              <textarea
                id={`${id}-text`}
                rows={6}
                autoComplete="off"
                spellCheck={false}
                aria-describedby={`${id}-text-hint`}
                className="w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-xs"
                value={draft.text}
                onChange={(event) => {
                  change({ text: event.target.value });
                }}
              />
              <p
                id={`${id}-text-hint`}
                className="text-xs text-muted-foreground"
              >
                The body is shown here again, so keep keys out of it: put them
                in a secret header or query parameter.
              </p>
            </div>
          )
        )}
      </div>
    </div>
  );
}

export function Problems({ problems }: { problems: readonly string[] }) {
  return problems.length === 0 ? null : (
    <ul role="alert" className="text-sm text-destructive">
      {problems.map((problem) => (
        <li key={problem}>{problem}</li>
      ))}
    </ul>
  );
}

/** A kept server's Advanced Configuration, saved by itself with a proof. */
export function AdvancedSettings({ server }: { server: McpServer }) {
  const id = useId();
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const { data: detail, isError } = useQuery(mcpDetailQuery(server.id));
  const proof = useOwnerProof();
  // Undefined until something is changed: what is saved is shown meanwhile.
  const [changed, setChanged] = useState<AdvancedDraft>();
  const [problems, setProblems] = useState<readonly string[]>([]);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const kept =
    detail === undefined
      ? undefined
      : detail.advanced === null
        ? emptyAdvancedDraft
        : advancedDraftOf(detail.advanced);
  const draft = changed ?? kept;

  const forget = () => {
    setChanged(undefined);
    setProblems([]);
    proof.reset();
  };
  const save = async () => {
    if (draft === undefined) {
      return;
    }
    const given = advancedInputOf(draft);
    if ("problems" in given) {
      setProblems(given.problems);
      return;
    }
    setProblems([]);
    if (!proof.ready()) {
      return;
    }
    setSaving(true);
    try {
      const response = await sendJson(
        "PATCH",
        mcpServerPath(server.id),
        { advanced: given.input, ...proof.proof },
        session?.csrfToken,
      );
      if (!response.ok) {
        const error = await readMcpError(response);
        if (!proof.refused(error)) {
          setProblems(error.problems ?? [error.message ?? "It was not saved."]);
        }
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ["mcp-servers"] });
      forget();
      setSaved(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <AdvancedSection draft={draft}>
      {isError && (
        <p role="alert" className="text-sm text-destructive">
          The Advanced Configuration could not be loaded.
        </p>
      )}
      {draft !== undefined && (
        <form
          noValidate
          aria-label={`${server.name}'s Advanced Configuration`}
          className="space-y-4 rounded-lg border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {detail?.advanced === null && (
            <p role="note" className="text-sm text-destructive">
              What was saved was sealed with an ENCRYPTION_KEY AI Office no
              longer has, so it cannot be opened. Enter it again.
            </p>
          )}
          <AdvancedFields
            draft={draft}
            onChange={(to) => {
              setSaved(false);
              setChanged(to);
            }}
          />
          {changed !== undefined && (
            <OwnerProofFields
              id={`${id}-proof`}
              reason={`This changes what AI Office sends to ${server.name}, so confirm it with the password you sign in with.`}
              state={proof}
            />
          )}
          <Problems problems={problems} />
          {changed !== undefined && (
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                size="sm"
                pending={saving}
                disabled={session === undefined || !proof.canProve}
              >
                {saving ? "Saving…" : "Save Advanced Configuration"}
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={forget}>
                Cancel
              </Button>
            </div>
          )}
          {saved && changed === undefined && (
            <SavedNote>Saved. The server was checked with it.</SavedNote>
          )}
        </form>
      )}
    </AdvancedSection>
  );
}
