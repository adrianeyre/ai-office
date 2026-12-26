import {
  mcpCallerKey,
  mcpServerStateNames,
  mcpServerStates,
  type McpCaller,
} from "@ai-office/shared";
import { useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import { cn, selectClass } from "@/lib/utils.ts";

import type { FakeMcpOffice } from "../../src/testing/fake-mcp-office.ts";

// The prototype's own bar: which made-up office, light or dark, and what
// to play on one line. It is no part of the page.

export function Controls({
  office,
  which,
}: {
  office: FakeMcpOffice;
  which: string;
}) {
  const lines = office.servers.flatMap(({ server }) =>
    server.access.flatMap(({ caller }) => {
      const who = office.callers.find(
        (each) => mcpCallerKey(each) === mcpCallerKey(caller),
      );
      return who === undefined
        ? []
        : [{ id: `${mcpCallerKey(caller)}>${server.id}`, who, server }];
    }),
  );
  const [chosen, setChosen] = useState(lines[0]?.id ?? "");
  const line = lines.find(({ id }) => id === chosen) ?? lines[0];
  const play =
    (given: Parameters<FakeMcpOffice["call"]>[2], tool?: string) => () => {
      if (line !== undefined) {
        const who: McpCaller = line.who;
        void office.call(who, line.server.id, {
          ...given,
          ...(tool === undefined ? {} : { tool }),
        });
      }
    };
  const go = (name: string, value: string) => {
    const to = new URLSearchParams(window.location.search);
    to.set(name, value);
    window.location.search = to.toString();
  };
  return (
    <div
      role="region"
      aria-label="Prototype controls"
      className="flex flex-wrap items-center gap-2 border-b bg-muted px-4 py-3 text-sm"
    >
      <strong>Prototype, on made-up data</strong>
      <select
        aria-label="Which office"
        className={cn(selectClass, "w-auto bg-card")}
        value={which}
        onChange={(event) => {
          go("office", event.target.value);
        }}
      >
        <option value="small">A small office</option>
        <option value="busy">50 Agents, 20 keys, 15 servers</option>
        <option value="empty">No servers yet</option>
      </select>
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          document.documentElement.classList.toggle("dark");
        }}
      >
        Light or dark
      </Button>
      {line !== undefined && (
        <>
          <select
            aria-label="Which line"
            className={cn(selectClass, "w-auto bg-card")}
            value={line.id}
            onChange={(event) => {
              setChosen(event.target.value);
            }}
          >
            {lines.map(({ id, who, server }) => (
              <option key={id} value={id}>
                {who.name} ({who.floorName ?? "API key"}) to {server.name}
              </option>
            ))}
          </select>
          <Button size="sm" onClick={play({})}>
            Play a call
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={play({
              place: "caller",
              refusal: "too_many_calls",
              ms: 300,
            })}
          >
            Fail at the caller
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={play({
              place: "ai_office",
              errorKind: "internal",
              ms: 500,
            })}
          >
            Fail at AI Office
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={play({ place: "server", errorKind: "timed_out" })}
          >
            Fail at the server
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={play(
              {
                ask: true,
                inputs: { channel: "general", text: "The build is green." },
              },
              "send_message",
            )}
          >
            Ask you first
          </Button>
          <select
            aria-label={`${line.server.name}'s state`}
            className={cn(selectClass, "w-auto bg-card")}
            value=""
            onChange={(event) => {
              const state = event.target
                .value as (typeof mcpServerStates)[number];
              office.setState(
                line.server.id,
                state,
                state === "sign_in_needed"
                  ? { kind: "sign_in_rejected", details: "HTTP 401" }
                  : state === "not_working"
                    ? { kind: "unreachable", details: "ECONNREFUSED" }
                    : undefined,
              );
            }}
          >
            <option value="">Set {line.server.name}&apos;s state</option>
            {mcpServerStates.map((state) => (
              <option key={state} value={state}>
                {mcpServerStateNames[state]}
              </option>
            ))}
          </select>
        </>
      )}
    </div>
  );
}
