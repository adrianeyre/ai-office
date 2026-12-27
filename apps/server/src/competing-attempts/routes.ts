import type { CompetitionViews } from "@ai-office/orchestrator";
import { competitionNotFound, type ApiError } from "@ai-office/shared";
import type { FastifyInstance } from "fastify";

import { sendFloorError } from "../floors/routes.ts";

// A Floor's Competing Attempts, as the Owner reads them (its PRD, FR-545).
// Only the Owner reaches these. The setting is the Floor's own, saved as
// its others are.

export function registerCompetingAttemptRoutes(
  app: FastifyInstance,
  options: {
    readonly competingAttempts: CompetitionViews;
  },
): void {
  const { competingAttempts } = options;
  const owner = { config: { access: "owner" } } as const;
  const path = "/api/floors/:floorId/competing-attempts";

  app.get<{ Params: { readonly floorId: string } }>(
    path,
    owner,
    async (request, reply) => {
      try {
        return await competingAttempts.list(request.params.floorId);
      } catch (error) {
        return sendFloorError(reply, error);
      }
    },
  );

  app.get<{ Params: { readonly floorId: string; readonly id: string } }>(
    `${path}/:id`,
    owner,
    async (request, reply) => {
      try {
        const { floorId, id } = request.params;
        const found = /^[1-9]\d{0,14}$/.test(id)
          ? await competingAttempts.get(floorId, Number(id))
          : undefined;
        if (found === undefined) {
          const body: ApiError = {
            error: competitionNotFound,
            message: "There are no such Competing Attempts on this Floor.",
          };
          return await reply.code(404).send(body);
        }
        return found;
      } catch (error) {
        return sendFloorError(reply, error);
      }
    },
  );
}
