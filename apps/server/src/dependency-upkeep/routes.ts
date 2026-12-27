import {
  DependencyUpkeepError,
  type DependencyUpkeep,
} from "@ai-office/orchestrator";
import {
  dependencyUpkeepErrorCodes,
  dependencyUpkeepSettingsSchema,
  fileMajorSchema,
  type ApiError,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import { sendInvalidRequest } from "../auth/responses.ts";
import { sendFloorError } from "../floors/routes.ts";

// A Floor's Dependency Upkeep (its PRD, FR-649 to FR-659), a thin adapter
// over the orchestrator's. Only the Owner reaches these.

const sendError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (!(error instanceof DependencyUpkeepError)) {
    return sendFloorError(reply, error);
  }
  const body: ApiError = { error: error.code, message: error.message };
  return reply
    .code(
      error.code === dependencyUpkeepErrorCodes.notFound
        ? 404
        : error.code === dependencyUpkeepErrorCodes.notNow
          ? 409
          : 400,
    )
    .send(body);
};

interface OnFloor {
  readonly Params: { readonly floorId: string };
}

export function registerDependencyUpkeepRoutes(
  app: FastifyInstance,
  options: { readonly dependencyUpkeep: DependencyUpkeep },
): void {
  const { dependencyUpkeep } = options;
  const owner = { config: { access: "owner" } } as const;
  const url = "/api/floors/:floorId/dependency-upkeep";

  app.get<OnFloor>(url, owner, async (request, reply) => {
    try {
      return await dependencyUpkeep.overview(request.params.floorId);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.put<OnFloor>(`${url}/settings`, owner, async (request, reply) => {
    const parsed = dependencyUpkeepSettingsSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendInvalidRequest(reply, parsed.error);
    }
    try {
      const { floorId } = request.params;
      await dependencyUpkeep.setSettings(floorId, parsed.data);
      return await dependencyUpkeep.overview(floorId);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<OnFloor>(`${url}/runs`, owner, async (request, reply) => {
    try {
      const { floorId } = request.params;
      await dependencyUpkeep.runNow(floorId);
      return await reply
        .code(202)
        .send(await dependencyUpkeep.overview(floorId));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<{
    Params: { readonly floorId: string; readonly runId: string };
  }>(`${url}/runs/:runId/majors`, owner, async (request, reply) => {
    const parsed = fileMajorSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendInvalidRequest(reply, parsed.error);
    }
    try {
      const { floorId, runId } = request.params;
      await dependencyUpkeep.fileMajor(floorId, runId, parsed.data.name);
      return await reply
        .code(201)
        .send(await dependencyUpkeep.overview(floorId));
    } catch (error) {
      return sendError(reply, error);
    }
  });
}
