import {
  addMcpServerRequestSchema,
  isEmptyMcpAdvanced,
  mcpBlankProblem,
  mcpCatalogueUrl,
  mcpServerAddedSchema,
  mcpServerErrorCodes,
  mcpSignInTypes,
  visibleText,
  type AddMcpServerRequest,
  type McpCatalogueEntry,
  type McpServer,
} from "@ai-office/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { selectClass } from "@/lib/utils.ts";

import { browser, sendJson } from "../api.ts";
import { OwnerProofFields, useOwnerProof } from "../owner-proof.tsx";
import { sessionQuery } from "../session.ts";
import {
  advancedInputOf,
  AdvancedFields,
  AdvancedSection,
  emptyAdvancedDraft,
} from "./advanced.tsx";
import { CopyText } from "./copy-text.tsx";
import { mcpOverviewQuery, readMcpError } from "./queries.ts";
import { hostOf, SignInAt } from "./sign-in-at.tsx";

// Adding an MCP Server (MCP Servers PRD, FR-278 to FR-280 and FR-340): one
// from the MCP Catalogue, which fills in its address and says what to do at
// the service first, or any other by its address.

const checkedOn = new Intl.DateTimeFormat("en-GB", { dateStyle: "long" });

type AuthKind = "none" | "token" | "oauth";

/** What to do at the service first, with what to copy there. */
function Steps({
  entry,
  callbackUrl,
}: {
  entry: McpCatalogueEntry;
  callbackUrl: string;
}) {
  return (
    <section aria-label={`Before you add ${entry.name}`} className="space-y-3">
      <ol className="space-y-3 text-sm">
        {entry.steps.map((step, at) => (
          <li key={step.text} className="flex gap-3">
            <span
              aria-hidden
              className="flex size-6 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-semibold tabular-nums"
            >
              {at + 1}
            </span>
            <div className="min-w-0 flex-1 space-y-1.5">
              <p>
                {step.text}{" "}
                {step.url !== undefined && (
                  <a
                    href={step.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 underline underline-offset-4"
                  >
                    Open {new URL(step.url).hostname}
                    <ExternalLink aria-hidden className="size-3" />
                  </a>
                )}
              </p>
              {step.copy !== undefined && (
                <CopyText
                  text={
                    step.copy === "callback"
                      ? callbackUrl
                      : step.copy.join("\n")
                  }
                  what={
                    step.copy === "callback"
                      ? "the callback address"
                      : `what step ${String(at + 1)} needs`
                  }
                />
              )}
            </div>
          </li>
        ))}
      </ol>
      <p className="text-xs text-muted-foreground">
        From{" "}
        <a
          href={entry.docs}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-4"
        >
          {entry.name}&apos;s MCP documentation
        </a>
        , last checked {checkedOn.format(new Date(entry.checked))}.
      </p>
    </section>
  );
}

/** `name`, or `name 2` and so on where it is taken. */
function freeName(name: string, servers: readonly McpServer[]): string {
  const taken = new Set(servers.map((each) => each.name.toLowerCase()));
  let free = name;
  for (let at = 2; taken.has(free.toLowerCase()); at += 1) {
    free = `${name} ${String(at)}`;
  }
  return free;
}

function AddForm({
  entry,
  servers,
  callbackUrl,
  onAdded,
}: {
  entry: McpCatalogueEntry | undefined;
  servers: readonly McpServer[];
  callbackUrl: string;
  onAdded: (server: McpServer) => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const proof = useOwnerProof();
  const [name, setName] = useState(
    entry === undefined ? "" : freeName(entry.name, servers),
  );
  const blanks = entry?.blanks ?? [];
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const [typed, setUrl] = useState(entry?.url ?? "");
  const url =
    entry === undefined || blanks.length === 0
      ? typed
      : mcpCatalogueUrl(entry, values);
  const [auth, setAuth] = useState<AuthKind>(
    entry?.signIn === "token" || entry?.signIn === "none"
      ? entry.signIn
      : "oauth",
  );
  const [token, setToken] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  // Asked for only where the service cannot register AI Office by itself.
  const [needsClient, setNeedsClient] = useState(entry?.signIn === "oauth_app");
  /** Where it would sign the Owner in, if not plainly at the server. */
  const [signInAt, setSignInAt] = useState<string>();
  const [agreed, setAgreed] = useState(false);
  const host = hostOf(url);
  const [problems, setProblems] = useState<readonly string[]>([]);
  const [details, setDetails] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [advanced, setAdvanced] = useState(emptyAdvancedDraft);

  const add = async () => {
    setDetails(undefined);
    const unfilled =
      entry === undefined
        ? []
        : blanks.flatMap(
            (blank) =>
              mcpBlankProblem(
                entry,
                blank,
                values[blank.key] ?? blank.options?.[0]?.value ?? "",
              ) ?? [],
          );
    if (unfilled.length > 0) {
      setProblems(unfilled);
      return;
    }
    if (needsClient && auth === "oauth" && clientId.trim() === "") {
      setProblems(["Paste the client ID."]);
      return;
    }
    if (auth === "oauth" && signInAt !== undefined && !agreed) {
      setProblems([`Say that you know ${signInAt}, or choose another server.`]);
      return;
    }
    const more = advancedInputOf(advanced);
    if ("problems" in more) {
      setProblems(more.problems);
      return;
    }
    const request: AddMcpServerRequest = {
      name,
      service: entry?.id ?? null,
      url,
      auth:
        auth === "token"
          ? { kind: "token", token }
          : auth === "none"
            ? { kind: "none" }
            : {
                kind: "oauth",
                ...(needsClient ? { clientId } : {}),
                ...(needsClient && clientSecret.trim() !== ""
                  ? { clientSecret }
                  : {}),
                ...(signInAt === undefined ? {} : { signInAt }),
              },
      ...(isEmptyMcpAdvanced(more.input) ? {} : { advanced: more.input }),
    };
    const parsed = addMcpServerRequestSchema.safeParse(request);
    if (!parsed.success) {
      setProblems([
        ...new Set(parsed.error.issues.map(({ message }) => message)),
      ]);
      return;
    }
    setProblems([]);
    if (!proof.ready()) {
      return;
    }
    setBusy(true);
    try {
      const response = await sendJson(
        "POST",
        "/api/mcp-servers",
        { ...parsed.data, ...proof.proof },
        session?.csrfToken,
      );
      if (!response.ok) {
        const error = await readMcpError(response);
        if (error.error === mcpServerErrorCodes.clientNeeded) {
          setNeedsClient(true);
        }
        if (error.signInAt !== undefined) {
          setSignInAt(error.signInAt);
          setAgreed(false);
        }
        if (!proof.refused(error)) {
          setProblems(
            error.problems ?? [error.message ?? "The server was not added."],
          );
          setDetails(error.details);
        }
        return;
      }
      const { server, signInUrl } = mcpServerAddedSchema.parse(
        await response.json(),
      );
      if (signInUrl !== null) {
        browser.load(signInUrl);
        return;
      }
      await queryClient.invalidateQueries(mcpOverviewQuery);
      onAdded(server);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      noValidate
      aria-label={
        entry === undefined ? "Add an MCP Server" : `Add ${entry.name}`
      }
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void add();
      }}
    >
      <div className="space-y-1">
        <Label htmlFor={`${id}-name`}>Name</Label>
        <Input
          id={`${id}-name`}
          autoComplete="off"
          aria-describedby={`${id}-name-hint`}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
        <p id={`${id}-name-hint`} className="text-xs text-muted-foreground">
          How you and your Agents will know it. Add a service twice under two
          names to use two accounts.
        </p>
      </div>
      {blanks.map((blank) => {
        const fill = (value: string) => {
          setValues((before) => ({ ...before, [blank.key]: value }));
          setSignInAt(undefined);
        };
        const field = {
          id: `${id}-blank-${blank.key}`,
          "aria-describedby": `${id}-blank-${blank.key}-hint`,
        };
        return (
          <div key={blank.key} className="space-y-1">
            <Label htmlFor={field.id}>{blank.label}</Label>
            {blank.options === undefined ? (
              <Input
                {...field}
                autoComplete="off"
                spellCheck={false}
                value={values[blank.key] ?? ""}
                onChange={(event) => {
                  fill(event.target.value);
                }}
              />
            ) : (
              <select
                {...field}
                className={selectClass}
                value={values[blank.key] ?? blank.options[0]?.value}
                onChange={(event) => {
                  fill(event.target.value);
                }}
              >
                {blank.options.map(({ label, value }) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            )}
            <p
              id={field["aria-describedby"]}
              className="text-xs text-muted-foreground"
            >
              {blank.hint}
            </p>
          </div>
        );
      })}
      {blanks.length > 0 ? (
        <p className="text-sm">
          Address: <span className="font-mono text-xs break-all">{url}</span>
        </p>
      ) : (
        <div className="space-y-1">
          <Label htmlFor={`${id}-url`}>Address</Label>
          <Input
            id={`${id}-url`}
            type="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://mcp.example.com/mcp"
            value={url}
            onChange={(event) => {
              setUrl(event.target.value);
              setSignInAt(undefined);
            }}
          />
        </div>
      )}
      {entry === undefined && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">
            How AI Office signs in
          </legend>
          <div className="flex flex-wrap gap-4">
            {(["oauth", "token", "none"] as const).map((kind) => (
              <div key={kind} className="flex items-center gap-2">
                <input
                  id={`${id}-auth-${kind}`}
                  type="radio"
                  name={`${id}-auth`}
                  className="size-4"
                  checked={auth === kind}
                  onChange={() => {
                    setAuth(kind);
                    setProblems([]);
                  }}
                />
                <Label htmlFor={`${id}-auth-${kind}`}>
                  {mcpSignInTypes[kind]}
                </Label>
              </div>
            ))}
          </div>
        </fieldset>
      )}
      {auth === "token" && (
        <div className="space-y-1">
          <Label htmlFor={`${id}-token`}>Token</Label>
          <Input
            id={`${id}-token`}
            type="password"
            autoComplete="off"
            aria-describedby={`${id}-token-hint`}
            value={token}
            onChange={(event) => {
              setToken(event.target.value);
            }}
          />
          <p id={`${id}-token-hint`} className="text-xs text-muted-foreground">
            Stored encrypted, sent only to{" "}
            {host === undefined ? (
              "this server"
            ) : (
              <strong className="break-all">{host}</strong>
            )}
            , and never shown again.
          </p>
        </div>
      )}
      {auth === "oauth" && needsClient && (
        <div className="space-y-3">
          {entry === undefined && (
            <div className="space-y-1 text-sm">
              <p>
                This service needs an app of your own. Register one there with
                this callback address, then paste its client ID and secret.
              </p>
              <CopyText text={callbackUrl} what="the callback address" />
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={`${id}-client`}>Client ID</Label>
              <Input
                id={`${id}-client`}
                autoComplete="off"
                value={clientId}
                onChange={(event) => {
                  setClientId(event.target.value);
                }}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${id}-secret`}>Client secret</Label>
              <Input
                id={`${id}-secret`}
                type="password"
                autoComplete="off"
                value={clientSecret}
                onChange={(event) => {
                  setClientSecret(event.target.value);
                }}
              />
            </div>
          </div>
        </div>
      )}
      {auth === "oauth" && signInAt !== undefined && (
        <SignInAt host={signInAt} agreed={agreed} onAgree={setAgreed} />
      )}
      <AdvancedSection draft={advanced}>
        <div className="rounded-lg border p-3">
          <AdvancedFields draft={advanced} onChange={setAdvanced} />
        </div>
      </AdvancedSection>
      <OwnerProofFields
        id={`${id}-proof`}
        reason="AI Office will use the service as you, so confirm it with the password you sign in with."
        state={proof}
      />
      {problems.length > 0 && (
        <div role="alert" className="space-y-1 text-sm text-destructive">
          {problems.map((problem) => (
            <p key={problem}>{problem}</p>
          ))}
        </div>
      )}
      {details !== undefined && (
        <details className="text-sm">
          <summary className="w-fit">Details</summary>
          <pre
            tabIndex={0}
            aria-label="The server's own words"
            className="mt-1 max-h-48 overflow-auto rounded-md bg-muted p-2 font-mono text-xs break-words whitespace-pre-wrap"
          >
            {visibleText(details)}
          </pre>
        </details>
      )}
      <Button
        type="submit"
        pending={busy}
        disabled={session === undefined || !proof.canProve}
      >
        {busy
          ? "Checking the server…"
          : auth === "oauth"
            ? "Add and sign in"
            : "Add"}
      </Button>
      <p className="text-xs text-muted-foreground">
        Nobody may use it, and all its tools are off, until you say so.
      </p>
    </form>
  );
}

/** Adding `entry`, or, with none, any server by its address. */
export function AddServer({
  entry,
  servers,
  callbackUrl,
  onAdded,
}: {
  entry: McpCatalogueEntry | undefined;
  servers: readonly McpServer[];
  callbackUrl: string;
  onAdded: (server: McpServer) => void;
}) {
  return (
    <div className="space-y-5">
      {entry !== undefined && <Steps entry={entry} callbackUrl={callbackUrl} />}
      <AddForm
        entry={entry}
        servers={servers}
        callbackUrl={callbackUrl}
        onAdded={onAdded}
      />
    </div>
  );
}
