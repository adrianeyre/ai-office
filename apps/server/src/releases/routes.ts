import { ReleaseError, type Releases } from "@ai-office/orchestrator";
import {
  releaseApprovalSchema,
  releaseErrorCodes,
  type ApiError,
  type PublishedRelease,
  type ReleaseErrorCode,
  type ReleaseResponse,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import { sendInvalidRequest } from "../auth/responses.ts";
import { sendFloorError } from "../floors/routes.ts";

// A Floor's release proposal (Releases PRD, FR-381, FR-386 to FR-393), a
// thin adapter over the orchestrator's Releases: read the open one, approve
// it with the version and notes as the Owner left them, or discard it. One
// is asked for in the Manager chat. Only the Owner reaches these: every
// route needs the Owner's session, and nothing else in AI Office approves
// a release (FR-389).

interface ProposalParams {
  readonly floorId: string;
  readonly id: string;
}

const statusOf: Readonly<Record<ReleaseErrorCode, number>> = {
  [releaseErrorCodes.notFound]: 404,
  [releaseErrorCodes.closed]: 409,
  [releaseErrorCodes.versionTaken]: 409,
  [releaseErrorCodes.checksFailing]: 409,
  [releaseErrorCodes.permissionMissing]: 409,
  [releaseErrorCodes.githubFailed]: 502,
};

/** Answers a `ReleaseError` or `FloorError`; anything else is rethrown. */
const sendError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (!(error instanceof ReleaseError)) {
    return sendFloorError(reply, error);
  }
  if (error.code === releaseErrorCodes.githubFailed) {
    reply.log.warn({ err: error }, "GitHub did not take a release.");
  }
  const body: ApiError = { error: error.code, message: error.message };
  return reply.code(statusOf[error.code]).send(body);
};

/** An id from the path; undefined unless a positive integer. */
const idOf = (id: string): number | undefined =>
  /^[1-9]\d{0,14}$/.test(id) ? Number(id) : undefined;

const notFound = () =>
  new ReleaseError(
    releaseErrorCodes.notFound,
    "The Floor has no such release proposal.",
  );

export function registerReleaseRoutes(
  app: FastifyInstance,
  { releases }: { readonly releases: Releases },
): void {
  const current = async (floorId: string): Promise<ReleaseResponse> => ({
    proposal: await releases.current(floorId),
  });

  app.get<{ Params: { readonly floorId: string } }>(
    "/api/floors/:floorId/release",
    { config: { access: "owner" } },
    async (request, reply) => {
      try {
        return await current(request.params.floorId);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.post<{ Params: ProposalParams }>(
    "/api/floors/:floorId/release/:id/approve",
    { config: { access: "owner" } },
    async (request, reply): Promise<PublishedRelease | FastifyReply> => {
      const id = idOf(request.params.id);
      if (id === undefined) {
        return sendError(reply, notFound());
      }
      const parsed = releaseApprovalSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      try {
        return await releases.approve(request.params.floorId, id, parsed.data);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.post<{ Params: ProposalParams }>(
    "/api/floors/:floorId/release/:id/discard",
    { config: { access: "owner" } },
    async (request, reply) => {
      const id = idOf(request.params.id);
      if (id === undefined) {
        return sendError(reply, notFound());
      }
      try {
        await releases.discard(request.params.floorId, id);
        return await current(request.params.floorId);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );
}
