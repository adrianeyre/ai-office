import {
  ProductionWatchError,
  ServiceTokenError,
  type ProductionWatch,
  type ServiceTokens,
} from "@ai-office/orchestrator";
import {
  confirmCauseSchema,
  floorServices,
  productionWatchErrorCodes,
  serviceTokenErrorCodes,
  serviceTokenRequestSchema,
  type ApiError,
  type ProductionWatchErrorCode,
  type ServiceTokenErrorCode,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";

import { sendInvalidRequest } from "../auth/responses.ts";
import { sendFloorError } from "../floors/routes.ts";

// Production Watch (its PRD, FR-449 to FR-459) and the tokens of a Floor's
// services, thin adapters over the orchestrator's. Only the Owner reaches
// these. A token goes in and never comes out: no answer has one, and none
// is logged.

const statusOf: Readonly<
  Record<ProductionWatchErrorCode | ServiceTokenErrorCode, number>
> = {
  [productionWatchErrorCodes.notConfigured]: 409,
  [productionWatchErrorCodes.noToken]: 409,
  [productionWatchErrorCodes.notFound]: 404,
  [productionWatchErrorCodes.notMerged]: 400,
  [serviceTokenErrorCodes.notConfigured]: 409,
  [serviceTokenErrorCodes.notFound]: 404,
};

const sendError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (
    !(error instanceof ProductionWatchError) &&
    !(error instanceof ServiceTokenError)
  ) {
    return sendFloorError(reply, error);
  }
  const body: ApiError = { error: error.code, message: error.message };
  return reply.code(statusOf[error.code]).send(body);
};

interface FloorParams {
  readonly floorId: string;
}
type TokenParams = FloorParams & { readonly service: string };
type ErrorParams = FloorParams & { readonly id: string };

const serviceSchema = z.enum(floorServices);

export function registerProductionWatchRoutes(
  app: FastifyInstance,
  {
    productionWatch,
    tokens,
  }: {
    readonly productionWatch: ProductionWatch;
    readonly tokens: ServiceTokens;
  },
): void {
  const owner = { config: { access: "owner" } } as const;
  const base = "/api/floors/:floorId/production-watch";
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
    answer(reply, () => productionWatch.overview(request.params.floorId)),
  );

  app.post<{ Params: FloorParams }>(`${base}/test`, owner, (request, reply) =>
    answer(reply, () => productionWatch.test(request.params.floorId)),
  );

  app.put<{ Params: ErrorParams }>(
    `${base}/errors/:id/cause`,
    owner,
    (request, reply) => {
      const body = confirmCauseSchema.safeParse(request.body);
      const { floorId, id } = request.params;
      return body.success
        ? answer(reply, async () => {
            await productionWatch.confirm(floorId, id, body.data.pullRequest);
            return productionWatch.overview(floorId);
          })
        : sendInvalidRequest(reply, body.error);
    },
  );

  const tokenPath = "/api/floors/:floorId/service-tokens/:service";
  app.put<{ Params: TokenParams }>(tokenPath, owner, (request, reply) => {
    const service = serviceSchema.safeParse(request.params.service);
    if (!service.success) {
      return sendInvalidRequest(reply, service.error);
    }
    const body = serviceTokenRequestSchema.safeParse(request.body);
    return body.success
      ? answer(reply, async () => {
          await tokens.set(
            request.params.floorId,
            service.data,
            body.data.token,
          );
          return reply.code(204).send();
        })
      : sendInvalidRequest(reply, body.error);
  });

  app.delete<{ Params: TokenParams }>(tokenPath, owner, (request, reply) => {
    const service = serviceSchema.safeParse(request.params.service);
    return service.success
      ? answer(reply, async () => {
          await tokens.remove(request.params.floorId, service.data);
          return reply.code(204).send();
        })
      : sendInvalidRequest(reply, service.error);
  });
}
