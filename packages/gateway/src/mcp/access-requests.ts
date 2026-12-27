import { randomUUID } from "node:crypto";

import {
  createRedactor,
  maxMcpAccessReason,
  mcpAskAgainMs,
  requestMcpAccessTool,
  visibleText,
  type McpCaller,
  type McpCallerRef,
  type Redactor,
} from "@ai-office/shared";
import { z } from "zod";

import type { McpAnswer, McpCalls, McpOfferedTool } from "./calls.ts";
import type { McpToolResult } from "./client.ts";
import { McpServerError } from "./connections.ts";
import type { McpServers } from "./servers.ts";
import type {
  McpAccessRequestRecord,
  McpServerRecord,
  McpServerStore,
} from "./store.ts";

// Agents asking for access to an MCP Server (MCP Servers PRD, §6.8). An
// Agent has none until the Owner gives it, so it is offered one tool of AI
// Office's own that asks its Floor's Manager; a Manager can ask for any
// Agent on its Floor, itself included. The Manager puts it to the Owner in a
// Notice, with Accept and Decline. Asking gives nothing: only the Owner's
// Accept does, by the same way as the switches.

/** What the Manager's Notice says. */
export interface McpAccessQuestion {
  readonly agent: McpCaller;
  /** Who asks the Owner: the Floor's Manager. */
  readonly manager: McpCaller;
  readonly server: { readonly id: string; readonly name: string };
  /** In the Agent's own words, with what cannot be seen written out. */
  readonly reason: string;
}

/** An Agent, as one that may ask, or be asked for. */
export interface McpAskingAgent {
  readonly agent: McpCaller;
  readonly manages: boolean;
}

export interface McpAccessRequestsOptions {
  readonly store: McpServerStore;
  readonly servers: Pick<McpServers, "setAccess">;
  /** Every Agent, and whether it is its Floor's Manager. */
  readonly agents: () => Promise<readonly McpAskingAgent[]>;
  readonly notices: {
    /** Raises the Notice; its id. */
    ask(question: McpAccessQuestion): Promise<string>;
    close(id: string): Promise<void>;
    isOpen(id: string): Promise<boolean>;
  };
  readonly redactor?: Redactor;
  readonly now?: () => Date;
  readonly newId?: () => string;
}

export interface McpAccessRequests {
  /** The tool that asks, for an Agent with a server to ask for. */
  tools(caller: McpCallerRef): Promise<McpOfferedTool[]>;
  /** Asks; undefined for a caller that is not offered the tool. */
  request(
    caller: McpCallerRef,
    args: Readonly<Record<string, unknown>>,
  ): Promise<McpToolResult | undefined>;
  /**
   * The Owner's answer to the Notice. `outdated` says why it could no longer
   * be given effect, so nothing was changed.
   */
  answer(
    noticeId: string,
    answer: McpAnswer,
    by: string | null,
  ): Promise<{ readonly outdated: string | null }>;
  /** Withdraws what an Agent that has gone asked for. */
  forgetAgent(agentId: string): Promise<void>;
  /** Withdraws requests a stop left with no Notice to answer. */
  recover(): Promise<void>;
}

/** The most requests of one Agent's before the Owner at once. */
const maxWaitingPerAgent = 5;

const argsSchema = z.object({
  server: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(maxMcpAccessReason),
  agent: z.string().trim().min(1).max(200).optional(),
});

const say = (text: string, isError = false): McpToolResult => ({
  content: [{ type: "text", text }],
  isError,
});

const same = (a: string, b: string): boolean =>
  a.toLowerCase() === b.toLowerCase();

export function createMcpAccessRequests(
  options: McpAccessRequestsOptions,
): McpAccessRequests {
  const { store, notices } = options;
  const redactor = options.redactor ?? createRedactor();
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? (() => `mcp-access-${randomUUID()}`);
  /** Requests whose Notice is being raised: an answer waits for them. */
  const raising = new Set<Promise<unknown>>();

  /** An Agent able to use tools, with its Floor's team and Manager. */
  const asking = async (ref: McpCallerRef) => {
    if (ref.kind !== "agent") {
      return undefined;
    }
    const agents = await options.agents();
    const found = agents.find(({ agent }) => agent.id === ref.id);
    if (found?.agent.unable !== null) {
      return undefined;
    }
    const { agent: caller, manages } = found;
    const floor = agents.filter(
      ({ agent }) => agent.floorId === caller.floorId,
    );
    return {
      caller,
      manages,
      team: floor.map(({ agent }) => agent),
      manager: floor.find((each) => each.manages)?.agent,
    };
  };

  const lacking = async (
    agents: readonly McpCaller[],
  ): Promise<McpServerRecord[]> => {
    const [all, access] = await Promise.all([store.list(), store.access()]);
    return all.filter(
      ({ id, paused }) =>
        !paused &&
        agents.some(
          (agent) =>
            agent.unable === null &&
            !access.some(
              ({ serverId, caller }) =>
                serverId === id &&
                caller.kind === "agent" &&
                caller.id === agent.id,
            ),
        ),
    );
  };

  const waitingOf = async (
    agentId: string,
  ): Promise<McpAccessRequestRecord[]> =>
    (await store.waitingAccessRequests()).filter(
      (each) => each.agentId === agentId,
    );

  const end = async (request: McpAccessRequestRecord): Promise<void> => {
    if (
      (await store.endAccessRequest(request.id, "withdrawn", now(), null)) &&
      request.noticeId !== null
    ) {
      await notices.close(request.noticeId);
    }
  };

  return {
    async tools(ref) {
      const found = await asking(ref);
      if (found === undefined) {
        return [];
      }
      const { caller, manages, team } = found;
      const servers = await lacking(manages ? team : [caller]);
      if (servers.length === 0) {
        return [];
      }
      const names = servers.map(({ name }) => name);
      return [
        {
          name: requestMcpAccessTool,
          title: "Ask for an MCP Server",
          description: `${
            manages
              ? "Asks the Owner, as this Floor's Manager, to let you or another Agent on your Floor use an MCP Server"
              : "Asks your Floor's Manager for access to an MCP Server you may not use yet. The Manager puts it to the Owner"
          }, who accepts or declines it in a Notice. Ask only when the work needs it, and say why. It does not wait for the answer: carry on without the server meanwhile. Once it is accepted, the server's tools are there the next time work starts.\n\nMCP Servers to ask for: ${names.join(", ")}.`,
          inputSchema: {
            type: "object",
            properties: {
              server: {
                type: "string",
                enum: names,
                description: "The MCP Server's name.",
              },
              reason: {
                type: "string",
                maxLength: maxMcpAccessReason,
                description:
                  "What it is needed for, for the Owner to decide on.",
              },
              ...(manages
                ? {
                    agent: {
                      type: "string",
                      description:
                        "The name of the Agent who needs it. Leave it out to ask for yourself.",
                    },
                  }
                : {}),
            },
            required: ["server", "reason"],
          },
          readOnly: false,
        },
      ];
    },

    async request(ref, args) {
      const found = await asking(ref);
      if (found === undefined) {
        return undefined;
      }
      const { caller, manages, manager, team } = found;
      const parsed = argsSchema.safeParse(args);
      if (!parsed.success) {
        return say(
          `Name the MCP Server, and give a reason of at most ${String(maxMcpAccessReason)} characters.`,
          true,
        );
      }
      const { server: named, reason, agent: other } = parsed.data;
      let agent = caller;
      if (other !== undefined && !same(other, caller.name)) {
        if (!manages) {
          return say("You can ask only for yourself.", true);
        }
        const member = team.find(({ name }) => same(name, other));
        if (member === undefined) {
          return say(
            `There is no Agent called “${other}” on your Floor.`,
            true,
          );
        }
        if (member.unable !== null) {
          return say(`${member.name} cannot use tools: ${member.unable}`, true);
        }
        agent = member;
      }
      if (manager === undefined) {
        return say(
          "Your Floor has no Manager to ask. Carry on without it, and say so.",
          true,
        );
      }
      const server = (await store.list()).find(
        ({ name, slug, paused }) =>
          !paused && (same(name, named) || same(slug, named)),
      );
      if (server === undefined) {
        return say(
          `There is no MCP Server called “${named}” to ask for.`,
          true,
        );
      }
      const whose = agent.id === caller.id ? "You" : agent.name;
      if (
        (await store.serversOf({ kind: "agent", id: agent.id })).includes(
          server.id,
        )
      ) {
        return say(
          `${whose} may use ${server.name} already. Its tools that are on are listed when work starts.`,
        );
      }
      const waits = `The Owner has been asked whether ${agent.id === caller.id ? "you" : agent.name} may use ${server.name}, and has not answered yet. Carry on without it, and say so.`;
      const waiting = await waitingOf(agent.id);
      if (waiting.some(({ serverId }) => serverId === server.id)) {
        return say(waits);
      }
      if (waiting.length >= maxWaitingPerAgent) {
        return say(
          `The Owner already has ${String(maxWaitingPerAgent)} such requests to answer. Carry on without ${server.name}, and say so.`,
          true,
        );
      }
      const declined = await store.lastDeclined(server.id, agent.id);
      if (
        declined?.answeredAt != null &&
        now().getTime() - declined.answeredAt.getTime() < mcpAskAgainMs
      ) {
        return say(
          `The Owner declined this within the last day. Do not ask again: carry on without ${server.name}, and say so.`,
          true,
        );
      }
      const said = visibleText(redactor.redactText(reason)).replaceAll(
        "\0",
        "",
      );
      const request: McpAccessRequestRecord = {
        id: newId(),
        serverId: server.id,
        agentId: agent.id,
        reason: said,
        status: "waiting",
        noticeId: null,
        createdAt: now(),
        answeredAt: null,
        answeredBy: null,
      };
      // Asked twice at once, only one is added.
      if ((await store.addAccessRequest(request)) === "waiting") {
        return say(waits);
      }
      const raise = (async () => {
        try {
          const noticeId = await notices.ask({
            agent,
            manager,
            server: { id: server.id, name: server.name },
            reason: said,
          });
          await store.setAccessRequestNotice(request.id, noticeId);
        } catch (error) {
          await end(request);
          throw error;
        }
      })();
      raising.add(raise);
      try {
        await raise;
      } finally {
        raising.delete(raise);
      }
      return say(
        `${
          manager.id === caller.id
            ? "The Owner has a Notice"
            : `${manager.name}, your Floor's Manager, has asked the Owner in a Notice`
        } whether ${agent.id === caller.id ? "you" : agent.name} may use ${server.name}. Do not wait: carry on without it, and say so. If the Owner accepts, its tools are there the next time work starts.`,
      );
    },

    async answer(noticeId, answer, by) {
      await Promise.allSettled([...raising]);
      const request = (await store.waitingAccessRequests()).find(
        (each) => each.noticeId === noticeId,
      );
      const outdated = "the request no longer stands, so nothing was changed.";
      if (request === undefined) {
        return { outdated };
      }
      const accepted = answer === "allowed";
      // Ended first, so that it is given effect once however often it is
      // pressed, and the access given does not close the Notice acted on.
      if (
        !(await store.endAccessRequest(
          request.id,
          accepted ? "accepted" : "declined",
          now(),
          by,
        ))
      ) {
        return { outdated };
      }
      if (accepted) {
        try {
          await options.servers.setAccess([
            {
              serverId: request.serverId,
              caller: { kind: "agent", id: request.agentId },
              allowed: true,
            },
          ]);
        } catch (error) {
          if (error instanceof McpServerError) {
            // The Agent or the server went, or its Role changed.
            return { outdated: error.message };
          }
          throw error;
        }
      }
      return { outdated: null };
    },

    async forgetAgent(agentId) {
      for (const request of await waitingOf(agentId)) {
        await end(request);
      }
    },

    async recover() {
      for (const request of await store.waitingAccessRequests()) {
        if (
          request.noticeId === null ||
          !(await notices.isOpen(request.noticeId))
        ) {
          await end(request);
        }
      }
    },
  };
}

/**
 * A caller's calls with the tool that asks for access beside the servers'
 * own, which the Gateway's MCP address then serves as one list.
 */
export const withAccessRequests = (
  calls: McpCalls,
  requests: Pick<McpAccessRequests, "tools" | "request">,
): McpCalls => ({
  ...calls,
  tools: async (caller) => [
    ...(await calls.tools(caller)),
    ...(await requests.tools(caller)),
  ],
  call: async (caller, name, args, given) =>
    name === requestMcpAccessTool
      ? requests.request(caller.ref, args)
      : calls.call(caller, name, args, given),
});
