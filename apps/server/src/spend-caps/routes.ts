import { SpendCapError, type SpendCapService } from "@ai-office/orchestrator";
import {
  apiErrorCodes,
  floorSpendCapsRequestSchema,
  officeSpendCapsRequestSchema,
  type ApiError,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import { sendInvalidRequest } from "../auth/responses.ts";
import { sendFloorError } from "../floors/routes.ts";

// The Spend Caps API (Capacity and forecasts PRD, FR-244 to FR-249), a thin
// adapter over the orchestrator's Spend Caps: every cap with what was spent
// against it, and setting the Office's and each Floor's. Every route needs
// a signed-in session.

const sendError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (!(error instanceof SpendCapError)) {
    return sendFloorError(reply, error);
  }
  const body: ApiError = {
    error: apiErrorCodes.invalidRequest,
    problems: [error.message],
  };
  return reply.code(400).send(body);
};

export function registerSpendCapRoutes(
  app: FastifyInstance,
  options: { readonly spendCaps: SpendCapService },
): void {
  const { spendCaps } = options;

  app.get("/api/office/spend-caps", { config: { access: "owner" } }, () =>
    spendCaps.view(),
  );

  app.put(
    "/api/office/spend-caps",
    { config: { access: "owner" } },
    async (request, reply) => {
      const parsed = officeSpendCapsRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      try {
        return await spendCaps.setOffice(parsed.data);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.put<{ Params: { readonly floorId: string } }>(
    "/api/floors/:floorId/spend-caps",
    { config: { access: "owner" } },
    async (request, reply) => {
      const parsed = floorSpendCapsRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      try {
        return await spendCaps.setFloor(request.params.floorId, parsed.data);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );
}
