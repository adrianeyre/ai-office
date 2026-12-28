import {
  mcpCallerKey,
  mcpErrorWords,
  mcpFixOf,
  mcpCatalogueEntry,
  mcpServerRemovedSchema,
  mcpSignInStartedSchema,
  updateMcpServerRequestSchema,
  visibleText,
  type McpOverview,
  type McpServer,
  type McpServerRemoved,
} from "@ai-office/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CirclePause,
  CirclePlay,
  LogIn,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { Tabs } from "@/components/ui/tabs.tsx";

import { browser, sendDelete, sendJson } from "../api.ts";
import { OwnerProofFields, useOwnerProof } from "../owner-proof.tsx";
import { sessionQuery } from "../session.ts";
import { AccessSwitches, RiskWarning } from "./access.tsx";
import { AdvancedSettings } from "./advanced.tsx";
import { RecentCalls } from "./calls.tsx";
import { DocsLink } from "./docs-link.tsx";
import { CopyText } from "./copy-text.tsx";
import {
  StateBadge,
  aboutTokensText,
  callerAbout,
  faultText,
  namesText,
  plural,
  tookText,
  whenText,
} from "./look.tsx";
import { groupsOf } from "./map-layout.ts";
import { mcpServerPath, readMcpError, type McpApiError } from "./queries.ts";
import { hostOf, SignInAt } from "./sign-in-at.tsx";
import { ToolSettings } from "./tools.tsx";

// One MCP Server (MCP Servers PRD): its state and what to do about it, who
// may use it, its tools, its recent calls and its settings.

/** Who a server's error stops: everyone with access, by name. */
export function affectedText(
  server: McpServer,
  callers: McpOverview["callers"],
): string {
  const names = server.access.map(
    ({ caller }) =>
      callers.find(({ kind, id }) => kind === caller.kind && id === caller.id)
        ?.name ?? "a caller since removed",
  );
  return names.length === 0
    ? "Nobody may use it, so nobody is affected."
    : `It affects ${namesText(names, 6)}.`;
}

/** Sends a change of `server`; what stopped it, or undefined. */
function useServerAction(server: McpServer) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<string>();
  return {
    ready: session !== undefined,
    busy,
    problem,
    async run(
      name: string,
      send: (csrfToken: string | undefined) => Promise<Response>,
      /** Shows a refusal elsewhere, as by the proof's fields; whether it did. */
      refused: (error: McpApiError) => boolean = () => false,
    ): Promise<boolean> {
      setBusy(name);
      setProblem(undefined);
      try {
        const response = await send(session?.csrfToken);
        if (!response.ok) {
          const error = await readMcpError(response);
          if (!refused(error)) {
            setProblem(
              error.problems?.join(" ") ??
                error.message ??
                `${server.name} was not changed.`,
            );
          }
          return false;
        }
        await queryClient.invalidateQueries({ queryKey: ["mcp-servers"] });
        return true;
      } finally {
        setBusy(undefined);
      }
    },
  };
}

/** Signs in at the service, or puts a new token in, with a proof. */
function SignInForm({
  server,
  callbackUrl,
  onDone,
}: {
  server: McpServer;
  callbackUrl: string;
  onDone: () => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const proof = useOwnerProof();
  const ownApp = server.clientId !== null;
  const [clientId, setClientId] = useState(server.clientId ?? "");
  const [secret, setSecret] = useState("");
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const token = server.auth === "token";
  /** Where it would sign the Owner in, if not plainly at the server. */
  const [signInAt, setSignInAt] = useState<string>();
  const [agreed, setAgreed] = useState(false);

  const send = async () => {
    setProblem(undefined);
    if (token && secret.trim() === "") {
      setProblem("Paste the token.");
      return;
    }
    if (signInAt !== undefined && !agreed) {
      setProblem(`Say that you know ${signInAt}, or cancel.`);
      return;
    }
    if (!proof.ready()) {
      return;
    }
    setBusy(true);
    try {
      const response = await (token
        ? sendJson(
            "PATCH",
            mcpServerPath(server.id),
            { token: secret, ...proof.proof },
            session?.csrfToken,
          )
        : sendJson(
            "POST",
            `${mcpServerPath(server.id)}/sign-in`,
            {
              ...(ownApp && clientId.trim() !== "" ? { clientId } : {}),
              ...(secret.trim() === "" ? {} : { clientSecret: secret }),
              ...(signInAt === undefined ? {} : { signInAt }),
              ...proof.proof,
            },
            session?.csrfToken,
          ));
      if (!response.ok) {
        const error = await readMcpError(response);
        if (error.signInAt !== undefined) {
          setSignInAt(error.signInAt);
          setAgreed(false);
        }
        if (!proof.refused(error)) {
          setProblem(
            error.problems?.join(" ") ??
              error.message ??
              "The sign-in could not begin.",
          );
        }
        return;
      }
      if (token) {
        await queryClient.invalidateQueries({ queryKey: ["mcp-servers"] });
        onDone();
        return;
      }
      browser.load(mcpSignInStartedSchema.parse(await response.json()).url);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      noValidate
      aria-label={token ? "Replace the token" : `Sign in to ${server.name}`}
      className="space-y-3 rounded-lg border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <p className="text-sm">
        {token ? "The token is sent only to " : "This signs AI Office in to "}
        <strong className="font-mono text-xs break-all">
          {hostOf(server.url) ?? server.url}
        </strong>
        . Check that it is {server.name}&apos;s.
      </p>
      {ownApp && !token && (
        <>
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
          <p className="text-xs text-muted-foreground">
            Its app at the service must allow this address:
          </p>
          <CopyText text={callbackUrl} what="the callback address" />
        </>
      )}
      {(token || ownApp) && (
        <div className="space-y-1">
          <Label htmlFor={`${id}-secret`}>
            {token ? "New token" : "Client secret"}
          </Label>
          <Input
            id={`${id}-secret`}
            type="password"
            autoComplete="off"
            placeholder={token ? undefined : "Unchanged"}
            value={secret}
            onChange={(event) => {
              setSecret(event.target.value);
            }}
          />
        </div>
      )}
      {signInAt !== undefined && (
        <SignInAt host={signInAt} agreed={agreed} onAgree={setAgreed} />
      )}
      <OwnerProofFields
        id={`${id}-proof`}
        reason="Signing in lets AI Office use the service as you, so confirm it with the password you sign in with."
        state={proof}
      />
      {problem !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="sm"
          pending={busy}
          disabled={session === undefined || !proof.canProve}
        >
          <LogIn aria-hidden />
          {token ? "Save the token" : `Go to ${server.name}`}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Lets callers use a paused server again, with a proof (FR-290). */
function ResumeForm({
  server,
  onDone,
}: {
  server: McpServer;
  onDone: () => void;
}) {
  const id = useId();
  const action = useServerAction(server);
  const proof = useOwnerProof();
  const resume = async () => {
    if (
      proof.ready() &&
      (await action.run(
        "resume",
        (csrf) =>
          sendJson(
            "PATCH",
            mcpServerPath(server.id),
            { paused: false, ...proof.proof },
            csrf,
          ),
        proof.refused,
      ))
    ) {
      onDone();
    }
  };
  return (
    <form
      noValidate
      aria-label={`Resume ${server.name}`}
      className="space-y-3 rounded-lg border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void resume();
      }}
    >
      <OwnerProofFields
        id={`${id}-proof`}
        reason={`Everyone with access can use ${server.name} again, so confirm it with the password you sign in with.`}
        state={proof}
      />
      {action.problem !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {action.problem}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="sm"
          pending={action.busy !== undefined}
          disabled={!action.ready || !proof.canProve}
        >
          <CirclePlay aria-hidden />
          Resume {server.name}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Its name and limits. */
function ServerSettings({ server }: { server: McpServer }) {
  const id = useId();
  const action = useServerAction(server);
  const proof = useOwnerProof();
  const [name, setName] = useState(server.name);
  const [calls, setCalls] = useState(String(server.callsPerMinute));
  const [size, setSize] = useState(
    String(Math.round(server.maxResultBytes / 1024)),
  );
  const [problems, setProblems] = useState<readonly string[]>([]);
  const [saved, setSaved] = useState(false);
  const changes = {
    ...(name.trim() === server.name ? {} : { name }),
    ...(Number(calls) === server.callsPerMinute
      ? {}
      : { callsPerMinute: Number(calls) }),
    ...(Number(size) === Math.round(server.maxResultBytes / 1024)
      ? {}
      : { maxResultBytes: Number(size) * 1024 }),
  };
  const dirty = Object.keys(changes).length > 0;
  /** Raising a limit lets callers do more (FR-290). */
  const raises =
    (changes.callsPerMinute ?? 0) > server.callsPerMinute ||
    (changes.maxResultBytes ?? 0) > server.maxResultBytes;
  const save = async () => {
    const parsed = updateMcpServerRequestSchema.safeParse(changes);
    if (!parsed.success) {
      setProblems(parsed.error.issues.map(({ message }) => message));
      return;
    }
    setProblems([]);
    if (raises && !proof.ready()) {
      return;
    }
    if (
      await action.run(
        "save",
        (csrf) =>
          sendJson(
            "PATCH",
            mcpServerPath(server.id),
            { ...parsed.data, ...(raises ? proof.proof : {}) },
            csrf,
          ),
        proof.refused,
      )
    ) {
      setSaved(true);
      proof.reset();
    }
  };
  const entry = mcpCatalogueEntry(server.service);
  const edit = (set: (value: string) => void) => (value: string) => {
    setSaved(false);
    set(value);
  };
  return (
    <form
      noValidate
      aria-label={`${server.name}'s settings`}
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">Address</dt>
        <dd className="font-mono text-xs leading-5 break-all">{server.url}</dd>
        <dt className="text-muted-foreground">Sign-in</dt>
        <dd>
          {
            {
              none: "None needed",
              token: "A token you pasted",
              oauth:
                server.clientId === null
                  ? "Signed in at the service"
                  : "Signed in at the service, with your own app",
            }[server.auth]
          }
        </dd>
        {entry !== undefined && (
          <>
            <dt className="text-muted-foreground">Service</dt>
            <dd>
              {entry.name} · <DocsLink entry={entry} />
            </dd>
          </>
        )}
        <dt className="text-muted-foreground">Added</dt>
        <dd>{whenText(server.createdAt)}</dd>
      </dl>
      <div className="space-y-1">
        <Label htmlFor={`${id}-name`}>Name</Label>
        <Input
          id={`${id}-name`}
          autoComplete="off"
          aria-describedby={`${id}-name-hint`}
          value={name}
          onChange={(event) => {
            edit(setName)(event.target.value);
          }}
        />
        <p id={`${id}-name-hint`} className="text-xs text-muted-foreground">
          Callers see its tools named with it, such as{" "}
          <code>{server.slug}__…</code>.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`${id}-calls`}>Calls a minute, each caller</Label>
          <Input
            id={`${id}-calls`}
            inputMode="numeric"
            autoComplete="off"
            value={calls}
            onChange={(event) => {
              edit(setCalls)(event.target.value);
            }}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-size`}>Largest result, in KB</Label>
          <Input
            id={`${id}-size`}
            inputMode="numeric"
            autoComplete="off"
            value={size}
            onChange={(event) => {
              edit(setSize)(event.target.value);
            }}
          />
        </div>
      </div>
      {raises && (
        <OwnerProofFields
          id={`${id}-proof`}
          reason="Raising a limit lets callers do more, so confirm it with the password you sign in with."
          state={proof}
        />
      )}
      {(problems.length > 0 || action.problem !== undefined) && (
        <ul role="alert" className="text-sm text-destructive">
          {[
            ...problems,
            ...((action.problem ?? "") ? [action.problem] : []),
          ].map((each) => (
            <li key={each}>{each}</li>
          ))}
        </ul>
      )}
      {entry !== undefined && (
        <p className="text-sm">
          <a
            href={entry.docs}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-4"
          >
            {entry.name}&apos;s own guide to its MCP Server
          </a>
        </p>
      )}
      <Button
        type="submit"
        size="sm"
        variant="outline"
        pending={action.busy === "save"}
        disabled={!dirty || !action.ready || (raises && !proof.canProve)}
      >
        Save settings
      </Button>
      {saved && !dirty && (
        <p role="status" className="text-sm">
          Saved.
        </p>
      )}
    </form>
  );
}

export function ServerPanel({
  server,
  overview,
  tab,
  onRemoved,
}: {
  server: McpServer;
  overview: McpOverview;
  /** The tab to open first. */
  tab?: string | undefined;
  onRemoved: (name: string, removed: McpServerRemoved) => void;
}) {
  const action = useServerAction(server);
  const [signingIn, setSigningIn] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [resuming, setResuming] = useState(false);
  const paused = server.state === "paused";
  const { error } = server;
  const words =
    error === null ? undefined : mcpErrorWords(error.kind, server.name);
  const fix = error === null ? undefined : mcpFixOf(error.kind, server.auth);
  /** The error's own button already asks to sign in. */
  const asksToSignIn =
    !paused && (fix === "sign_in" || fix === "replace_token");
  const signInLabel =
    server.auth === "token" ? "Replace the token" : "Sign in again";
  /** Those allowed it with tools to use, and how each is given them. */
  const givenTo = overview.given.filter(
    ({ caller, tools }) =>
      tools > 0 &&
      server.access.some(
        (access) => mcpCallerKey(access.caller) === mcpCallerKey(caller),
      ),
  );
  const lookedUp = givenTo.filter(({ given }) => given === "looked_up").length;
  const review =
    server.toolCounts.review > 0
      ? ` (${String(server.toolCounts.review)} to review)`
      : "";

  const test = () =>
    void action.run("test", (csrf) =>
      sendJson("POST", `${mcpServerPath(server.id)}/test`, {}, csrf),
    );
  const remove = async () => {
    await action.run("remove", async (csrf) => {
      const response = await sendDelete(mcpServerPath(server.id), csrf);
      if (response.ok) {
        onRemoved(
          server.name,
          mcpServerRemovedSchema.parse(await response.clone().json()),
        );
      }
      return response;
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StateBadge state={server.state} />
        <span className="text-muted-foreground">
          since {whenText(server.stateSince)}
          {server.latencyMs !== null &&
            `, last answered in ${tookText(server.latencyMs)}`}
        </span>
      </div>
      <p className="text-sm">
        Describing its tools takes {aboutTokensText(server.toolTokens)}
        {givenTo.length > 0 &&
          `. Of the ${String(givenTo.length)} who may use it, ${String(lookedUp)} ${lookedUp === 1 ? "looks" : "look"} tools up and ${String(givenTo.length - lookedUp)} ${givenTo.length - lookedUp === 1 ? "is" : "are"} given them whole`}
        .
      </p>
      {error !== null && words !== undefined && !paused && (
        <div
          role="group"
          aria-label="What is wrong"
          data-testid="mcp-error"
          className="space-y-2 rounded-lg bg-tone-danger p-3 text-sm text-tone-danger-foreground"
        >
          <p className="font-medium">{visibleText(words.what)}</p>
          <p>
            Since {whenText(error.since)}.{" "}
            {affectedText(server, overview.callers)} {words.advice}
          </p>
          {error.details !== null && (
            <details>
              <summary className="w-fit font-medium">Details</summary>
              <pre
                tabIndex={0}
                aria-label="The server's own words"
                className="mt-1 max-h-48 overflow-auto rounded-md border border-current/20 p-2 font-mono text-xs break-words whitespace-pre-wrap"
              >
                {visibleText(error.details)}
              </pre>
            </details>
          )}
          {asksToSignIn && !signingIn && (
            <Button
              size="sm"
              disabled={!action.ready}
              onClick={() => {
                setSigningIn(true);
              }}
            >
              <LogIn aria-hidden />
              {signInLabel}
            </Button>
          )}
        </div>
      )}
      {signingIn && (
        <SignInForm
          server={server}
          callbackUrl={overview.callbackUrl}
          onDone={() => {
            setSigningIn(false);
          }}
        />
      )}
      {paused && resuming && (
        <ResumeForm
          server={server}
          onDone={() => {
            setResuming(false);
          }}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          pending={action.busy === "test"}
          disabled={!action.ready || paused || action.busy !== undefined}
          onClick={test}
        >
          <RefreshCw aria-hidden />
          Test now
        </Button>
        {!(paused && resuming) && (
          <Button
            size="sm"
            variant="outline"
            pending={action.busy === "pause"}
            disabled={!action.ready || action.busy !== undefined}
            onClick={() => {
              if (paused) {
                setResuming(true);
                return;
              }
              void action.run("pause", (csrf) =>
                sendJson(
                  "PATCH",
                  mcpServerPath(server.id),
                  { paused: true },
                  csrf,
                ),
              );
            }}
          >
            {paused ? <CirclePlay aria-hidden /> : <CirclePause aria-hidden />}
            {paused ? "Resume" : "Pause"}
          </Button>
        )}
        {server.auth !== "none" && !signingIn && !asksToSignIn && (
          <Button
            size="sm"
            variant="outline"
            disabled={!action.ready}
            onClick={() => {
              setSigningIn(true);
            }}
          >
            <LogIn aria-hidden />
            {server.signedIn
              ? signInLabel
              : server.auth === "token"
                ? "Paste a token"
                : "Sign in"}
          </Button>
        )}
        {!removing && (
          <Button
            size="sm"
            variant="outline"
            disabled={!action.ready}
            onClick={() => {
              setRemoving(true);
            }}
          >
            <Trash2 aria-hidden />
            Remove
          </Button>
        )}
      </div>
      {removing && (
        <div
          role="group"
          aria-label={`Remove ${server.name}`}
          className="space-y-2 rounded-lg border border-destructive/50 p-3 text-sm"
        >
          <p>
            Remove {server.name}? AI Office deletes its sign-in, its tools&apos;
            settings and who may use it. The record of its calls stays.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="destructive"
              pending={action.busy === "remove"}
              onClick={() => void remove()}
            >
              Yes, remove {server.name}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setRemoving(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {action.problem !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {action.problem}
        </p>
      )}
      {overview.callers
        .filter(({ kind, id }) =>
          server.access.some(
            ({ caller }) => caller.kind === kind && caller.id === id,
          ),
        )
        .map((caller) => (
          <RiskWarning
            key={`${caller.kind}:${caller.id}`}
            caller={caller}
            servers={overview.servers}
          />
        ))}
      <Tabs
        label={`${server.name}'s details`}
        initial={tab}
        tabs={[
          {
            id: "access",
            label: "Access",
            content: (
              <AccessSwitches
                servers={overview.servers}
                empty="There are no Agents or API keys yet."
                groups={groupsOf(overview.callers).map((group) => ({
                  id: group.id,
                  name: group.name,
                  switches: group.callers.map((caller) => {
                    const access = server.access.find(
                      ({ caller: { kind, id } }) =>
                        kind === caller.kind && id === caller.id,
                    );
                    return {
                      server,
                      caller,
                      label: caller.name,
                      name: `${caller.name} may use ${server.name}`,
                      about: (
                        <>
                          {callerAbout(caller)}
                          {access !== undefined && access.lastCallAt !== null
                            ? `. ${plural(access.calls, "call")}, last ${whenText(access.lastCallAt)}`
                            : ""}
                          .
                          {access?.fault != null && (
                            <span className="block font-medium text-mcp-broken">
                              {faultText(access.fault, server.name)}
                            </span>
                          )}
                        </>
                      ),
                    };
                  }),
                }))}
              />
            ),
          },
          {
            id: "tools",
            label: `Tools${review}`,
            content: <ToolSettings server={server} />,
          },
          {
            id: "calls",
            label: "Calls",
            content: <RecentCalls servers={[server]} />,
          },
          {
            id: "settings",
            label: "Settings",
            content: (
              <div className="space-y-6">
                <ServerSettings key={server.name} server={server} />
                <AdvancedSettings key={server.id} server={server} />
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}
