import {
  ModelRecommendationError,
  type ModelRecommendationsService,
} from "@ai-office/orchestrator";
import { approveRecommendationSchema, type ApiError } from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import { sendAgentError } from "../agents/routes.ts";
import { sendInvalidRequest } from "../auth/responses.ts";

// A Floor's Model Recommendations (their own PRD), a thin adapter over the
// orchestrator's. Only the Owner reaches these. An approved one is Put back
// through the Activity Feed's own route, as any setting.

const sendError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (!(error instanceof ModelRecommendationError)) {
    return sendAgentError(reply, error);
  }
  const body: ApiError = { error: error.code, message: error.message };
  return reply.code(409).send(body);
};

interface OnFloor {
  readonly Params: { readonly floorId: string };
}

export function registerModelRecommendationRoutes(
  app: FastifyInstance,
  options: { readonly modelRecommendations: ModelRecommendationsService },
): void {
  const { modelRecommendations } = options;
  const owner = { config: { access: "owner" } } as const;
  const path = "/api/floors/:floorId/model-recommendations";

  app.get<OnFloor>(path, owner, async (request, reply) => {
    try {
      return await modelRecommendations.list(request.params.floorId);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<OnFloor>(`${path}/approve`, owner, async (request, reply) => {
    const body = approveRecommendationSchema.safeParse(request.body);
    if (!body.success) {
      return sendInvalidRequest(reply, body.error);
    }
    try {
      return await modelRecommendations.approve(
        request.params.floorId,
        body.data,
      );
    } catch (error) {
      return sendError(reply, error);
    }
  });
}
