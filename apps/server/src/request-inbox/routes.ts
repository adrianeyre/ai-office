import {
  RequestInboxError,
  type RequestInboxService,
} from "@ai-office/orchestrator";
import {
  adoptRequestSchema,
  dismissRequestsSchema,
  requestInboxErrorCodes,
  type ApiError,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import { sendInvalidRequest } from "../auth/responses.ts";
import { sendFloorError } from "../floors/routes.ts";

// A Floor's Request Inbox (Request inbox PRD; ADR 0028), a thin adapter
// over the orchestrator's: list the issues other people opened, adopt one
// in the Owner's words, or dismiss several. Only the Owner reaches these.

const sendError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (!(error instanceof RequestInboxError)) {
    return sendFloorError(reply, error);
  }
  const body: ApiError = { error: error.code, message: error.message };
  return reply
    .code(error.code === requestInboxErrorCodes.notFound ? 404 : 400)
    .send(body);
};

export function registerRequestInboxRoutes(
  app: FastifyInstance,
  options: { readonly requestInbox: RequestInboxService },
): void {
  const { requestInbox } = options;
  const owner = { config: { access: "owner" } } as const;

  app.get<{ Params: { readonly floorId: string } }>(
    "/api/floors/:floorId/requests",
    owner,
    async (request, reply) => {
      try {
        return await requestInbox.list(request.params.floorId);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.post<{ Params: { readonly floorId: string; readonly issue: string } }>(
    "/api/floors/:floorId/requests/:issue/adopt",
    owner,
    async (request, reply) => {
      const parsed = adoptRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      const { floorId, issue } = request.params;
      try {
        if (!/^[1-9]\d{0,8}$/.test(issue)) {
          throw new RequestInboxError(
            requestInboxErrorCodes.notFound,
            "There is no such issue in the inbox.",
          );
        }
        return await reply
          .code(201)
          .send(await requestInbox.adopt(floorId, Number(issue), parsed.data));
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.post<{ Params: { readonly floorId: string } }>(
    "/api/floors/:floorId/requests/dismiss",
    owner,
    async (request, reply) => {
      const parsed = dismissRequestsSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      try {
        await requestInbox.dismiss(request.params.floorId, parsed.data.issues);
        return await reply.code(204).send();
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );
}
