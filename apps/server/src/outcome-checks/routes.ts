import { OutcomeError, type OutcomeChecks } from "@ai-office/orchestrator";
import {
  outcomeErrorCodes,
  outcomeFiguresSchema,
  type ApiError,
  type OutcomeErrorCode,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import { sendInvalidRequest } from "../auth/responses.ts";
import { sendFloorError } from "../floors/routes.ts";

// Outcome Checks (their PRD, FR-519 to FR-521), a thin adapter over the
// orchestrator's: what each Spec was to change, and the Owner's figures.

const statusOf: Readonly<Record<OutcomeErrorCode, number>> = {
  [outcomeErrorCodes.notFound]: 404,
  [outcomeErrorCodes.wrongState]: 409,
};

const sendError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (!(error instanceof OutcomeError)) {
    return sendFloorError(reply, error);
  }
  const body: ApiError = { error: error.code, message: error.message };
  return reply.code(statusOf[error.code]).send(body);
};

interface FloorParams {
  readonly floorId: string;
}
type OutcomeParams = FloorParams & { readonly id: string };

export function registerOutcomeRoutes(
  app: FastifyInstance,
  { outcomes }: { readonly outcomes: OutcomeChecks },
): void {
  const owner = { config: { access: "owner" } } as const;
  const base = "/api/floors/:floorId/outcomes";
  const answer = async (
    reply: FastifyReply,
    work: () => Promise<unknown>,
  ): Promise<unknown> => {
    try {
      return await work();
    } catch (error) {
      return sendError(reply, error);
    }
  };

  app.get<{ Params: FloorParams }>(base, owner, (request, reply) =>
    answer(reply, async () => ({
      outcomes: await outcomes.list(request.params.floorId),
    })),
  );

  app.post<{ Params: OutcomeParams }>(
    `${base}/:id/live`,
    owner,
    (request, reply) =>
      answer(reply, () =>
        outcomes.live(request.params.floorId, request.params.id),
      ),
  );

  app.post<{ Params: OutcomeParams }>(
    `${base}/:id/figures`,
    owner,
    (request, reply) => {
      const body = outcomeFiguresSchema.safeParse(request.body);
      const { floorId, id } = request.params;
      return body.success
        ? answer(reply, () => outcomes.figures(floorId, id, body.data))
        : sendInvalidRequest(reply, body.error);
    },
  );
}
