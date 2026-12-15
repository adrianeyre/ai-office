import { FloorSecretError, type FloorSecrets } from "@ai-office/orchestrator";
import {
  floorSecretCreateSchema,
  floorSecretErrorCodes,
  floorSecretUpdateSchema,
  type ApiError,
  type FloorSecret,
  type FloorSecretErrorCode,
  type FloorSecretList,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import { sendInvalidRequest } from "../auth/responses.ts";
import { sendFloorError } from "../floors/routes.ts";

// A Floor's Floor Secrets in Floor settings (Steering work in flight PRD,
// FR-190 to FR-192; ADR 0023), a thin adapter over the orchestrator's:
// list them, add one, give one a new value or new Stages, delete one. Only
// the Owner reaches these: every route needs the Owner's session, and
// nothing else in AI Office sets a Floor Secret. No answer ever carries a
// value, and none is logged: only the secret's name and Stages.

interface SecretParams {
  readonly floorId: string;
  readonly name: string;
}

/** Each refusal's status. */
const statusOf: Readonly<Record<FloorSecretErrorCode, number>> = {
  [floorSecretErrorCodes.notFound]: 404,
  [floorSecretErrorCodes.nameTaken]: 409,
  [floorSecretErrorCodes.nameReserved]: 400,
  [floorSecretErrorCodes.valueRefused]: 400,
};

/** Answers a `FloorSecretError` or `FloorError`; anything else is rethrown. */
const sendSecretError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (!(error instanceof FloorSecretError)) {
    return sendFloorError(reply, error);
  }
  const body: ApiError = { error: error.code, message: error.message };
  return reply.code(statusOf[error.code]).send(body);
};

export function registerFloorSecretRoutes(
  app: FastifyInstance,
  options: { readonly secrets: FloorSecrets },
): void {
  const { secrets } = options;

  app.get<{ Params: { readonly floorId: string } }>(
    "/api/floors/:floorId/secrets",
    { config: { access: "owner" } },
    async (request, reply) => {
      try {
        const list: FloorSecretList = {
          secrets: await secrets.list(request.params.floorId),
        };
        return list;
      } catch (error) {
        return sendSecretError(reply, error);
      }
    },
  );

  app.post<{ Params: { readonly floorId: string } }>(
    "/api/floors/:floorId/secrets",
    { config: { access: "owner" } },
    async (request, reply) => {
      const parsed = floorSecretCreateSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      try {
        const added: FloorSecret = await secrets.add(
          request.params.floorId,
          parsed.data,
        );
        request.log.info(
          {
            floorId: request.params.floorId,
            name: added.name,
            stages: added.stages,
          },
          "A Floor Secret was added.",
        );
        return await reply.code(201).send(added);
      } catch (error) {
        return sendSecretError(reply, error);
      }
    },
  );

  app.patch<{ Params: SecretParams }>(
    "/api/floors/:floorId/secrets/:name",
    { config: { access: "owner" } },
    async (request, reply) => {
      const parsed = floorSecretUpdateSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      try {
        const updated: FloorSecret = await secrets.update(
          request.params.floorId,
          request.params.name,
          parsed.data,
        );
        request.log.info(
          {
            floorId: request.params.floorId,
            name: updated.name,
            stages: updated.stages,
            newValue: parsed.data.value !== undefined,
          },
          "A Floor Secret was changed.",
        );
        return updated;
      } catch (error) {
        return sendSecretError(reply, error);
      }
    },
  );

  app.delete<{ Params: SecretParams }>(
    "/api/floors/:floorId/secrets/:name",
    { config: { access: "owner" } },
    async (request, reply) => {
      try {
        await secrets.remove(request.params.floorId, request.params.name);
        request.log.info(
          { floorId: request.params.floorId, name: request.params.name },
          "A Floor Secret was deleted.",
        );
        return await reply.code(204).send();
      } catch (error) {
        return sendSecretError(reply, error);
      }
    },
  );
}
