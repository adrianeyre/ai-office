import {
  SkillProposalError,
  type SkillProposals,
} from "@ai-office/orchestrator";
import { skillProposalErrorCodes, type ApiError } from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import { sendFloorError } from "../floors/routes.ts";

// The Skills the weekly run proposed (Skill Proposals PRD, FR-762, FR-763),
// a thin adapter over the orchestrator's: list those waiting on a Floor,
// open one as a pull request, or reject it. One that is gone is a 404; one
// settled already, or already on the default branch, a 409. Every route
// needs a signed-in session.

const sendProposalError = (
  reply: FastifyReply,
  error: unknown,
): FastifyReply => {
  if (!(error instanceof SkillProposalError)) {
    return sendFloorError(reply, error);
  }
  const body: ApiError = {
    error: {
      not_found: skillProposalErrorCodes.notFound,
      settled: skillProposalErrorCodes.settled,
      unchanged: skillProposalErrorCodes.unchanged,
    }[error.code],
    message: error.message,
  };
  return reply.code(error.code === "not_found" ? 404 : 409).send(body);
};

export function registerSkillProposalRoutes(
  app: FastifyInstance,
  options: { readonly proposals: SkillProposals },
): void {
  const { proposals } = options;

  app.get<{ Params: { readonly floorId: string } }>(
    "/api/floors/:floorId/skill-proposals",
    { config: { access: "owner" } },
    async (request, reply) => {
      try {
        return await proposals.list(request.params.floorId);
      } catch (error) {
        return sendProposalError(reply, error);
      }
    },
  );

  for (const action of ["open", "reject"] as const) {
    app.post<{ Params: { readonly floorId: string; readonly id: string } }>(
      `/api/floors/:floorId/skill-proposals/:id/${action}`,
      { config: { access: "owner" } },
      async (request, reply) => {
        const { floorId, id } = request.params;
        try {
          if (!/^[1-9]\d{0,14}$/.test(id)) {
            throw new SkillProposalError(
              "not_found",
              "There is no such proposal.",
            );
          }
          return await proposals[action](floorId, Number(id));
        } catch (error) {
          return sendProposalError(reply, error);
        }
      },
    );
  }
}
