import { DeploymentError, type Deployments } from "@ai-office/orchestrator";
import {
  deploymentErrorCodes,
  deployRequestSchema,
  environmentNameSchema,
  rollBackRequestSchema,
  type ApiError,
  type DeploymentErrorCode,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";

import { sendInvalidRequest } from "../auth/responses.ts";
import { sendFloorError } from "../floors/routes.ts";

// A Floor's Deployments (their PRD, FR-435 to FR-448), a thin adapter over
// the orchestrator's: what is live and ready, the workflows to choose from,
// and the Owner's three choices. Only the Owner reaches these: every route
// needs the Owner's session, and nothing else in AI Office deploys to
// production or rolls it back (FR-443).

const statusOf: Readonly<Record<DeploymentErrorCode, number>> = {
  [deploymentErrorCodes.notConfigured]: 409,
  [deploymentErrorCodes.notFound]: 404,
  [deploymentErrorCodes.notReady]: 409,
  [deploymentErrorCodes.underWay]: 409,
  [deploymentErrorCodes.githubFailed]: 502,
};

/** Answers a `DeploymentError` or `FloorError`; the rest is rethrown. */
const sendError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (!(error instanceof DeploymentError)) {
    return sendFloorError(reply, error);
  }
  if (error.code === deploymentErrorCodes.githubFailed) {
    reply.log.warn({ err: error }, "GitHub could not be asked to deploy.");
  }
  const body: ApiError = { error: error.code, message: error.message };
  return reply.code(statusOf[error.code]).send(body);
};

interface FloorParams {
  readonly floorId: string;
}
type DeploymentParams = FloorParams & { readonly id: string };

const namesSchema = z.strictObject({
  production: environmentNameSchema.optional(),
  staging: environmentNameSchema.optional(),
});

export function registerDeploymentRoutes(
  app: FastifyInstance,
  { deployments }: { readonly deployments: Deployments },
): void {
  const owner = { config: { access: "owner" } } as const;
  const base = "/api/floors/:floorId/deployments";
  /** `work`'s answer, or what stopped it. */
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
    answer(reply, () => deployments.overview(request.params.floorId)),
  );

  app.get<{ Params: FloorParams }>(
    `${base}/workflows`,
    owner,
    (request, reply) => {
      const names = namesSchema.safeParse(request.query);
      if (!names.success) {
        return sendInvalidRequest(reply, names.error);
      }
      const { production, staging } = names.data;
      return answer(reply, () =>
        deployments.workflows(
          request.params.floorId,
          production === undefined
            ? undefined
            : { production, staging: staging ?? null },
        ),
      );
    },
  );

  app.get<{ Params: FloorParams }>(`${base}/merged`, owner, (request, reply) =>
    answer(reply, () => deployments.merged(request.params.floorId)),
  );

  app.post<{ Params: FloorParams }>(base, owner, (request, reply) => {
    const body = deployRequestSchema.safeParse(request.body);
    return body.success
      ? answer(reply, () =>
          deployments.deploy(request.params.floorId, body.data.commitSha),
        )
      : sendInvalidRequest(reply, body.error);
  });

  app.post<{ Params: DeploymentParams }>(
    `${base}/:id/roll-back`,
    owner,
    (request, reply) => {
      const body = rollBackRequestSchema.safeParse(request.body);
      const { floorId, id } = request.params;
      return body.success
        ? answer(reply, () =>
            deployments.rollBack(floorId, id, body.data.commitSha),
          )
        : sendInvalidRequest(reply, body.error);
    },
  );

  app.post<{ Params: DeploymentParams }>(
    `${base}/:id/seen`,
    owner,
    (request, reply) => {
      const { floorId, id } = request.params;
      return answer(reply, async () => {
        await deployments.seen(floorId, id);
        return deployments.overview(floorId);
      });
    },
  );
}
