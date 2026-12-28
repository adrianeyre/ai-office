import {
  AssignedAgentError,
  IssuesError,
  type AssignedAgents,
  type Issues,
} from "@ai-office/orchestrator";
import {
  chooseAgentRequestSchema,
  floorErrorCodes,
  issueErrorCodes,
  issueListRequestSchema,
  issueMarkHeader,
  refreshIssuesRequestSchema,
  undoAgentRequestSchema,
  type ApiError,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";

import { sendInvalidRequest } from "../auth/responses.ts";
import { sendFloorError } from "../floors/routes.ts";

// The Issues page's API (its PRD, FR-788 to FR-813), a thin adapter over the
// orchestrator's: the list, one issue's panel, reading GitHub again, and the
// Agent the Owner chooses for an issue. Only the Owner's session reaches
// these: no API key, Agent or Runner can choose.
//
// The actions on an issue that are offered elsewhere too (answering, Send
// back to the coder, Start anyway) keep their own routes. Sent from here
// they carry what the page read of the issue (`If-Match`), and are refused
// when it no longer holds (FR-802).

const paramsSchema = z.object({
  floorId: z.string().min(1).max(200),
  issue: z.coerce.number().int().positive().max(2_147_483_647),
});

/** The routes elsewhere that act on one issue. */
const guardedRoutes: ReadonlySet<string> = new Set([
  "/api/floors/:floorId/issues/:issue/answer",
  "/api/floors/:floorId/issues/:issue/send-back",
  "/api/floors/:floorId/issues/:issue/start-anyway",
]);

const statusOf: Readonly<Record<string, number>> = {
  [issueErrorCodes.notFound]: 404,
  [floorErrorCodes.floorNotFound]: 404,
};

const sendError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (error instanceof IssuesError || error instanceof AssignedAgentError) {
    const body: ApiError = { error: error.code, message: error.message };
    return reply.code(statusOf[error.code] ?? 409).send(body);
  }
  return sendFloorError(reply, error);
};

export function registerIssueRoutes(
  app: FastifyInstance,
  options: {
    readonly issues: Issues;
    /** Without it (no GitHub App), choosing an Agent answers 503. */
    readonly assignedAgents:
      Pick<AssignedAgents, "choices" | "choose" | "undo"> | undefined;
  },
): void {
  const { issues, assignedAgents } = options;
  const owner = { config: { access: "owner" } } as const;

  const unavailable = (reply: FastifyReply): FastifyReply => {
    const body: ApiError = {
      error: floorErrorCodes.githubNotConfigured,
      message:
        "Choosing an Agent needs the GitHub App, which is not configured.",
    };
    return reply.code(503).send(body);
  };

  app.addHook("preHandler", async (request, reply) => {
    const mark = request.headers[issueMarkHeader];
    if (
      typeof mark !== "string" ||
      !guardedRoutes.has(request.routeOptions.url ?? "")
    ) {
      return;
    }
    const params = paramsSchema.safeParse(request.params);
    if (!params.success) {
      return sendInvalidRequest(reply, params.error);
    }
    try {
      await issues.unchanged(params.data.floorId, params.data.issue, mark);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post("/api/issues/list", owner, async (request, reply) => {
    const parsed = issueListRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendInvalidRequest(reply, parsed.error);
    }
    try {
      return await issues.list(parsed.data);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post("/api/issues/refresh", owner, async (request, reply) => {
    const parsed = refreshIssuesRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendInvalidRequest(reply, parsed.error);
    }
    try {
      await issues.refresh(parsed.data.floorId);
      return await reply.code(204).send();
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.get(
    "/api/floors/:floorId/issues/:issue",
    owner,
    async (request, reply) => {
      const params = paramsSchema.safeParse(request.params);
      if (!params.success) {
        return sendInvalidRequest(reply, params.error);
      }
      try {
        return await issues.detail(params.data.floorId, params.data.issue);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.get(
    "/api/floors/:floorId/issues/:issue/agents",
    owner,
    async (request, reply) => {
      const params = paramsSchema.safeParse(request.params);
      if (!params.success) {
        return sendInvalidRequest(reply, params.error);
      }
      if (assignedAgents === undefined) {
        return unavailable(reply);
      }
      const { floorId, issue } = params.data;
      try {
        // The mark first: a change while the Agents are read is refused.
        const { mark } = await issues.row(floorId, issue);
        return { ...(await assignedAgents.choices(floorId, issue)), mark };
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.put(
    "/api/floors/:floorId/issues/:issue/agent",
    owner,
    async (request, reply) => {
      const params = paramsSchema.safeParse(request.params);
      if (!params.success) {
        return sendInvalidRequest(reply, params.error);
      }
      const body = chooseAgentRequestSchema.safeParse(request.body);
      if (!body.success) {
        return sendInvalidRequest(reply, body.error);
      }
      if (assignedAgents === undefined) {
        return unavailable(reply);
      }
      const { floorId, issue } = params.data;
      const { agentId, mark, handOver } = body.data;
      try {
        await issues.unchanged(floorId, issue, mark);
        await assignedAgents.choose(floorId, issue, agentId, { handOver });
        request.log.info(
          { floorId, issue, agentId, handOver },
          "The Owner chose an issue's Agent.",
        );
        return await issues.row(floorId, issue);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.delete(
    "/api/floors/:floorId/issues/:issue/agent",
    owner,
    async (request, reply) => {
      const params = paramsSchema.safeParse(request.params);
      if (!params.success) {
        return sendInvalidRequest(reply, params.error);
      }
      const body = undoAgentRequestSchema.safeParse(request.body);
      if (!body.success) {
        return sendInvalidRequest(reply, body.error);
      }
      if (assignedAgents === undefined) {
        return unavailable(reply);
      }
      const { floorId, issue } = params.data;
      try {
        await issues.unchanged(floorId, issue, body.data.mark);
        await assignedAgents.undo(floorId, issue);
        request.log.info(
          { floorId, issue },
          "The Owner let the Manager choose an issue's Agent.",
        );
        return await issues.row(floorId, issue);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );
}
