import {
  mcpCallerKey,
  mcpOverviewSchema,
  mcpRiskOf,
  type McpCaller,
  type McpServer,
  type SetMcpAccessRequest,
} from "@ai-office/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/utils.ts";

import { sendJson } from "../api.ts";
import { OwnerProofFields, useOwnerProof } from "../owner-proof.tsx";
import { sessionQuery } from "../session.ts";
import { namesText } from "./look.tsx";
import { mcpOverviewQuery, readMcpError } from "./queries.ts";
import { SavedNote } from "./saved-note.tsx";

// Who may use what (MCP Servers PRD, FR-284 to FR-286, FR-290, FR-291):
// the same switches on the MCP Servers page, in an Agent's settings and on
// an API key's card. Switches are turned together and saved at once, so
// one proof of the Owner covers them; taking access away needs none.

/** One server and one caller: a switch. */
export interface AccessSwitch {
  readonly server: McpServer;
  readonly caller: McpCaller;
  readonly label: ReactNode;
  /** Its name to a screen reader, such as "Ada may use Slack". */
  readonly name: string;
  readonly about?: ReactNode;
}

const switchKey = ({
  server,
  caller,
}: Pick<AccessSwitch, "server" | "caller">) =>
  `${server.id}\0${mcpCallerKey(caller)}`;

export const mayUse = (server: McpServer, caller: McpCaller): boolean => {
  const key = mcpCallerKey(caller);
  return server.access.some((given) => mcpCallerKey(given.caller) === key);
};

/** A switch: a checkbox underneath, so a keyboard and a reader know it. */
export function Switch({
  checked,
  disabled = false,
  id,
  describedBy,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  id?: string;
  describedBy?: string | undefined;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <span className="relative inline-flex h-6 w-10 shrink-0 items-center pointer-coarse:h-11">
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-label={label}
        aria-describedby={describedBy}
        checked={checked}
        disabled={disabled}
        className="peer h-6 w-10 cursor-pointer appearance-none rounded-full border border-input bg-muted transition-colors checked:border-mcp-working checked:bg-mcp-working disabled:cursor-not-allowed disabled:opacity-50"
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
      <span
        aria-hidden
        className="pointer-events-none absolute left-1 size-4 rounded-full bg-input transition-transform peer-checked:translate-x-4 peer-checked:bg-background"
      />
    </span>
  );
}

export function Warning({ children }: { children: ReactNode }) {
  return (
    <p
      role="note"
      className="flex gap-2 rounded-lg bg-tone-warning p-3 text-sm text-tone-warning-foreground"
    >
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** FR-291: what an Agent that reads outside content could be made to do. */
export function RiskWarning({
  caller,
  servers,
}: {
  caller: McpCaller;
  servers: readonly McpServer[];
}) {
  const risk = mcpRiskOf(servers, caller);
  return risk === undefined ? null : (
    <Warning>
      {caller.name} can read outside content ({namesText(risk.reads)}) and also
      change things without asking you ({namesText(risk.acts)}). A message or
      page it reads could try to make it act. Set those tools to ask, or take
      one of them away.
    </Warning>
  );
}

/** `servers` as they would be with these switches turned. */
function withChanges(
  servers: readonly McpServer[],
  changes: ReadonlyMap<string, boolean>,
  switches: readonly AccessSwitch[],
): McpServer[] {
  return servers.map((server) => {
    let { access } = server;
    for (const each of switches) {
      const to = changes.get(switchKey(each));
      if (each.server.id !== server.id || to === undefined) {
        continue;
      }
      const key = mcpCallerKey(each.caller);
      access = access.filter(({ caller }) => mcpCallerKey(caller) !== key);
      if (to) {
        access = [
          ...access,
          {
            caller: { kind: each.caller.kind, id: each.caller.id },
            since: new Date(0).toISOString(),
            calls: 0,
            lastCallAt: null,
            fault: null,
            waitingNoticeId: null,
          },
        ];
      }
    }
    return { ...server, access };
  });
}

/** A group of switches, saved together. */
export function AccessSwitches({
  groups,
  servers,
  empty,
}: {
  groups: readonly {
    readonly id: string;
    readonly name: string | null;
    readonly switches: readonly AccessSwitch[];
  }[];
  /** Every server, to warn of what the switches together would allow. */
  servers: readonly McpServer[];
  empty: string;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const proof = useOwnerProof();
  const [changes, setChanges] = useState<ReadonlyMap<string, boolean>>(
    new Map(),
  );
  const [problem, setProblem] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [said, setSaid] = useState<string>();
  const switches = groups.flatMap((group) => group.switches);
  // One since turned the same way elsewhere is no change any more.
  const turned = switches.filter((each) => {
    const to = changes.get(switchKey(each));
    return to !== undefined && to !== mayUse(each.server, each.caller);
  });
  const given = turned.filter((each) => changes.get(switchKey(each)) === true);
  const keys = [
    ...new Set(
      given
        .filter(({ caller }) => caller.kind === "key")
        .map(({ caller }) => caller.name),
    ),
  ];
  const after = withChanges(servers, changes, switches);
  const risky = [
    ...new Map(
      given.map(({ caller }) => [mcpCallerKey(caller), caller]),
    ).values(),
  ].filter((caller) => mcpRiskOf(after, caller) !== undefined);

  const forget = () => {
    setChanges(new Map());
    setProblem(undefined);
    proof.reset();
  };
  const save = async () => {
    setProblem(undefined);
    if (given.length > 0 && !proof.ready()) {
      return;
    }
    setSaving(true);
    try {
      const response = await sendJson(
        "PUT",
        "/api/mcp-servers/access",
        {
          changes: turned.map(({ server, caller }) => ({
            serverId: server.id,
            caller: { kind: caller.kind, id: caller.id },
            allowed: !mayUse(server, caller),
          })),
          ...(given.length > 0 ? proof.proof : {}),
        } satisfies SetMcpAccessRequest,
        session?.csrfToken,
      );
      if (!response.ok) {
        const error = await readMcpError(response);
        if (!proof.refused(error)) {
          setProblem(error.message ?? "The access was not changed.");
        }
        return;
      }
      queryClient.setQueryData(
        mcpOverviewQuery.queryKey,
        mcpOverviewSchema.parse(await response.json()),
      );
      forget();
      setSaid("Saved. It applies from the next call.");
    } finally {
      setSaving(false);
    }
  };

  if (switches.length === 0) {
    return <p className="text-sm text-muted-foreground">{empty}</p>;
  }
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {groups
        .filter((group) => group.switches.length > 0)
        .map((group) => (
          <div
            key={group.id}
            role="group"
            aria-label={group.name ?? "Who may use it"}
          >
            {group.name !== null && (
              <p className="mb-1 text-xs font-medium text-muted-foreground">
                {group.name}
              </p>
            )}
            <ul className="divide-y rounded-lg border">
              {group.switches.map((each) => {
                const key = switchKey(each);
                const now = mayUse(each.server, each.caller);
                const checked = changes.get(key) ?? now;
                const { unable } = each.caller;
                const about = `${id}-${key.replaceAll("\0", "-")}`;
                return (
                  <li
                    key={key}
                    className="item-row flex items-center gap-3 px-3 py-2"
                  >
                    <span className="min-w-0 flex-1 text-sm">
                      <span
                        className={cn(
                          "block font-medium break-words",
                          unable !== null && "text-muted-foreground",
                        )}
                      >
                        {each.label}
                      </span>
                      <span
                        id={about}
                        className="block text-xs text-muted-foreground"
                      >
                        {unable === null
                          ? each.about
                          : `Cannot use tools: ${unable}`}
                        {checked !== now && (
                          <span className="font-medium text-foreground">
                            {" "}
                            {checked ? "To be allowed." : "To be stopped."}
                          </span>
                        )}
                      </span>
                    </span>
                    <Switch
                      label={each.name}
                      describedBy={about}
                      checked={checked}
                      // Access an Agent can no longer use can be taken away.
                      disabled={(unable !== null && !now) || saving}
                      onChange={(to) => {
                        setSaid(undefined);
                        setChanges(new Map(changes).set(key, to));
                      }}
                    />
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      {keys.length > 0 && (
        <Warning>
          Whoever holds {keys.length === 1 ? "the key" : "the keys"}{" "}
          {namesText(keys)} will act as the account AI Office is signed in with
          there.
        </Warning>
      )}
      {risky.map((caller) => (
        <RiskWarning
          key={mcpCallerKey(caller)}
          caller={caller}
          servers={after}
        />
      ))}
      {given.length > 0 && (
        <OwnerProofFields
          id={`${id}-proof`}
          reason="Giving access lets it use an outside service as you, so confirm it with the password you sign in with."
          state={proof}
        />
      )}
      {problem !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      {turned.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            size="sm"
            pending={saving}
            disabled={
              session === undefined || (given.length > 0 && !proof.canProve)
            }
          >
            {saving ? "Saving…" : "Save access"}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={forget}>
            Cancel
          </Button>
        </div>
      )}
      {said !== undefined && turned.length === 0 && (
        <SavedNote>{said}</SavedNote>
      )}
    </form>
  );
}
