import {
  McpServerError,
  shownDetails,
  type McpServers,
} from "@ai-office/gateway";
import {
  addMcpServerRequestSchema,
  createRedactor,
  mcpCallbackRequestSchema,
  mcpCallerRefSchema,
  mcpLivePath,
  mcpServerErrorCodes,
  mcpSignInRequestSchema,
  setMcpAccessRequestSchema,
  setMcpToolsRequestSchema,
  updateMcpServerRequestSchema,
  type ApiError,
  type McpServerErrorCode,
  type Redactor,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import type { ProveOwner } from "../auth/owner-proof.ts";
import { sendInvalidRequest } from "../auth/responses.ts";
import { openSse } from "../gateway-requests/sse.ts";

// The MCP Servers API (MCP Servers PRD), a thin adapter over the Gateway's
// MCP Servers: what the page shows and, live, what changes; adding, signing
// in to, changing and removing a server; its tools' settings; and who may
// use it. Whatever loosens anything needs a fresh proof of the Owner
// (FR-290), which a session begun with an API key cannot give. No answer
// holds a credential. Every route needs a signed-in session.

const statusFor: Record<McpServerErrorCode, number> = {
  [mcpServerErrorCodes.notFound]: 404,
  [mcpServerErrorCodes.nameTaken]: 409,
  [mcpServerErrorCodes.notUsable]: 422,
  [mcpServerErrorCodes.clientNeeded]: 422,
  [mcpServerErrorCodes.signInFailed]: 422,
  [mcpServerErrorCodes.signInElsewhere]: 422,
  [mcpServerErrorCodes.callerUnable]: 409,
  [mcpServerErrorCodes.callerNotFound]: 404,
  [mcpServerErrorCodes.toolChanged]: 409,
  [mcpServerErrorCodes.wrongAuth]: 409,
  [mcpServerErrorCodes.advancedInvalid]: 422,
};

/** What each change does, as a refused proof says it. */
const does = {
  add: "lets AI Office use an outside service",
  signIn: "signs AI Office in to an outside service",
  update: "lets callers use an outside service, or use more of it",
  advanced: "changes what AI Office sends to an outside service",
  tools: "lets Agents and API keys do more with an outside service",
  access: "lets an Agent or API key use an outside service",
};

interface ServerParams {
  readonly serverId: string;
}

export function registerMcpServerRoutes(
  app: FastifyInstance,
  options: {
    readonly servers: McpServers;
    readonly proveOwner: ProveOwner;
    readonly heartbeatMs: number;
    readonly signedIn: (request: FastifyRequest) => Promise<boolean>;
    readonly redactor?: Redactor;
  },
): void {
  const { servers, proveOwner } = options;
  const redactor = options.redactor ?? createRedactor();
  const owner = { config: { access: "owner" } } as const;

  /** Answers a `McpServerError` with its status; anything else is rethrown. */
  const answering = async (
    reply: FastifyReply,
    work: () => Promise<unknown>,
  ): Promise<unknown> => {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof McpServerError)) {
        throw error;
      }
      const body: ApiError & { details?: string; signInAt?: string } = {
        error: error.code,
        message: redactor.redactText(error.message),
        // The server's own words, for the page's Details: plain text.
        ...(error.details === undefined
          ? {}
          : { details: shownDetails(redactor, error.details) }),
        ...(error.signInAt === undefined ? {} : { signInAt: error.signInAt }),
      };
      return reply.code(statusFor[error.code]).send(body);
    }
  };

  app.get("/api/mcp-servers", owner, () => servers.overview());

  const open = new Set<() => void>();
  app.addHook("preClose", (done) => {
    for (const end of [...open]) {
      end();
    }
    done();
  });
  app.get(mcpLivePath, owner, (request, reply) => {
    const watching: { stop?: () => void } = {};
    const stream = openSse(request, reply, {
      heartbeatMs: options.heartbeatMs,
      signedIn: options.signedIn,
      open,
      onEnd: () => watching.stop?.(),
    });
    watching.stop = servers.watch((message) => {
      stream.sendData(message);
    });
    if (stream.ended) {
      watching.stop();
    }
    return reply;
  });

  app.get<{ Params: ServerParams }>(
    "/api/mcp-servers/:serverId",
    owner,
    (request, reply) =>
      answering(reply, () => servers.detail(request.params.serverId)),
  );

  app.get<{ Params: ServerParams; Querystring: Record<string, unknown> }>(
    "/api/mcp-servers/:serverId/calls",
    owner,
    async (request, reply) => {
      const { kind, id } = request.query;
      const caller = mcpCallerRefSchema
        .optional()
        .safeParse(
          kind === undefined && id === undefined ? undefined : { kind, id },
        );
      if (!caller.success) {
        return sendInvalidRequest(reply, caller.error);
      }
      return answering(reply, async () => ({
        calls: await servers.calls(request.params.serverId, caller.data),
      }));
    },
  );

  app.post("/api/mcp-servers", owner, async (request, reply) => {
    const parsed = addMcpServerRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendInvalidRequest(reply, parsed.error);
    }
    const { currentPassword, code, ...added } = parsed.data;
    if (
      !(await proveOwner(
        request,
        reply,
        { currentPassword, code },
        { does: does.add },
      ))
    ) {
      return reply;
    }
    return answering(reply, async () => {
      const answer = await servers.add(added);
      request.log.info(
        { mcpServerId: answer.server.id },
        "An MCP Server was added.",
      );
      return reply.code(201).send(answer);
    });
  });

  app.patch<{ Params: ServerParams }>(
    "/api/mcp-servers/:serverId",
    owner,
    async (request, reply) => {
      const parsed = updateMcpServerRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      const { currentPassword, code, ...changes } = parsed.data;
      const { serverId } = request.params;
      return answering(reply, async () => {
        // Pausing, and lowering a limit, need none: they only tighten.
        const needed = await servers.needsProof(serverId, changes);
        if (
          needed &&
          !(await proveOwner(
            request,
            reply,
            { currentPassword, code },
            {
              does:
                changes.token !== undefined
                  ? does.signIn
                  : changes.advanced !== undefined
                    ? does.advanced
                    : does.update,
            },
          ))
        ) {
          return reply;
        }
        return servers.update(serverId, changes, { proved: needed });
      });
    },
  );

  app.delete<{ Params: ServerParams }>(
    "/api/mcp-servers/:serverId",
    owner,
    (request, reply) =>
      answering(reply, async () => {
        const removed = await servers.remove(request.params.serverId);
        request.log.info(
          { mcpServerId: request.params.serverId, ...removed },
          "An MCP Server was removed.",
        );
        return removed;
      }),
  );

  app.post<{ Params: ServerParams }>(
    "/api/mcp-servers/:serverId/sign-in",
    owner,
    async (request, reply) => {
      const parsed = mcpSignInRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      const { currentPassword, code, ...own } = parsed.data;
      if (
        !(await proveOwner(
          request,
          reply,
          { currentPassword, code },
          { does: does.signIn },
        ))
      ) {
        return reply;
      }
      return answering(reply, async () => ({
        url: await servers.signIn(request.params.serverId, own),
      }));
    },
  );

  // What the service sent the Owner's browser back with. Its `state` stands
  // for the sign-in that was proved, once, for ten minutes (FR-280).
  app.post("/api/mcp-servers/callback", owner, async (request, reply) => {
    const parsed = mcpCallbackRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendInvalidRequest(reply, parsed.error);
    }
    return answering(reply, () => servers.completeSignIn(parsed.data));
  });

  app.post<{ Params: ServerParams }>(
    "/api/mcp-servers/:serverId/test",
    owner,
    (request, reply) =>
      answering(reply, () => servers.test(request.params.serverId)),
  );

  app.put<{ Params: ServerParams }>(
    "/api/mcp-servers/:serverId/tools",
    owner,
    async (request, reply) => {
      const parsed = setMcpToolsRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      const { currentPassword, code, tools } = parsed.data;
      const { serverId } = request.params;
      return answering(reply, async () => {
        const loosens = await servers.loosens(serverId, tools);
        if (
          loosens &&
          !(await proveOwner(
            request,
            reply,
            { currentPassword, code },
            { does: does.tools },
          ))
        ) {
          return reply;
        }
        return servers.setTools(serverId, tools, { proved: loosens });
      });
    },
  );

  app.put("/api/mcp-servers/access", owner, async (request, reply) => {
    const parsed = setMcpAccessRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendInvalidRequest(reply, parsed.error);
    }
    const { currentPassword, code, changes } = parsed.data;
    if (
      changes.some(({ allowed }) => allowed) &&
      !(await proveOwner(
        request,
        reply,
        { currentPassword, code },
        { does: does.access },
      ))
    ) {
      return reply;
    }
    return answering(reply, async () => {
      await servers.setAccess(changes);
      return servers.overview();
    });
  });
}
