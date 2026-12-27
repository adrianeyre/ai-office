import { RolloutError, type StagedRollouts } from "@ai-office/orchestrator";
import {
  newRolloutSchema,
  rolloutChangeSchema,
  rolloutErrorCodes,
  type ApiError,
  type RolloutErrorCode,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import { sendInvalidRequest } from "../auth/responses.ts";
import { sendFloorError } from "../floors/routes.ts";

// Staged Rollouts (their PRD, FR-506 to FR-517), a thin adapter over the
// orchestrator's. Only the Owner reaches these, and nothing else in AI
// Office changes a flag (FR-513).

const statusOf: Readonly<Record<RolloutErrorCode, number>> = {
  [rolloutErrorCodes.notConfigured]: 409,
  [rolloutErrorCodes.noToken]: 409,
  [rolloutErrorCodes.notFound]: 404,
  [rolloutErrorCodes.flagTaken]: 409,
  [rolloutErrorCodes.changed]: 409,
  [rolloutErrorCodes.invalidStep]: 400,
  [rolloutErrorCodes.serviceFailed]: 502,
};

const sendError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (!(error instanceof RolloutError)) {
    return sendFloorError(reply, error);
  }
  const body: ApiError = { error: error.code, message: error.message };
  return reply.code(statusOf[error.code]).send(body);
};

interface FloorParams {
  readonly floorId: string;
}
type RolloutParams = FloorParams & { readonly id: string };

export function registerStagedRolloutRoutes(
  app: FastifyInstance,
  { rollouts }: { readonly rollouts: StagedRollouts },
): void {
  const owner = { config: { access: "owner" } } as const;
  const base = "/api/floors/:floorId/rollouts";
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
    answer(reply, () => rollouts.overview(request.params.floorId)),
  );

  app.post<{ Params: FloorParams }>(`${base}/test`, owner, (request, reply) =>
    answer(reply, () => rollouts.test(request.params.floorId)),
  );

  app.post<{ Params: FloorParams }>(base, owner, (request, reply) => {
    const body = newRolloutSchema.safeParse(request.body);
    return body.success
      ? answer(reply, () => rollouts.begin(request.params.floorId, body.data))
      : sendInvalidRequest(reply, body.error);
  });

  app.post<{ Params: RolloutParams }>(
    `${base}/:id/change`,
    owner,
    (request, reply) => {
      const body = rolloutChangeSchema.safeParse(request.body);
      const { floorId, id } = request.params;
      return body.success
        ? answer(reply, () => rollouts.change(floorId, id, body.data))
        : sendInvalidRequest(reply, body.error);
    },
  );

  app.post<{ Params: RolloutParams }>(
    `${base}/:id/end`,
    owner,
    (request, reply) =>
      answer(reply, async () => {
        const { floorId, id } = request.params;
        await rollouts.end(floorId, id);
        return reply.code(204).send();
      }),
  );
}
