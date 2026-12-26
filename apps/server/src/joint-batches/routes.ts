import {
  JointBatchError,
  FloorError,
  type FloorStore,
  type JointBatches,
} from "@ai-office/orchestrator";
import {
  floorErrorCodes,
  jointBatchErrorCodes,
  jointChangesRequestSchema,
  jointVersionRequestSchema,
  type ApiError,
  type JointBatchErrorCode,
  type JointBatchList,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { sendInvalidRequest } from "../auth/responses.ts";
import { sendFloorError } from "../floors/routes.ts";

// A Floor's Joint Batches (their PRD, FR-328, FR-332 to FR-335): those it
// leads and those it is part of, for its whiteboard. Every choice is made on
// the leading Floor: its Plan approved, sent back or discarded, and once it
// is under way the rest replanned or all of it stopped. Each answers the
// Floor's Joint Batches as they then are; planning and filing go on after
// it, and are followed by their events. Every route needs a signed-in
// session.

export type JointBatchChoices = Pick<
  JointBatches,
  "list" | "approve" | "requestChanges" | "discard" | "replan" | "stopJoint"
>;

const statusFor: Record<JointBatchErrorCode, number> = {
  [jointBatchErrorCodes.notFound]: 404,
  [jointBatchErrorCodes.notNow]: 409,
  [jointBatchErrorCodes.changed]: 409,
};

interface FloorParams {
  readonly floorId: string;
}
interface JointParams extends FloorParams {
  readonly jointBatchId: string;
}

export function registerJointBatchRoutes(
  app: FastifyInstance,
  options: {
    readonly floors: Pick<FloorStore, "get">;
    /** Absent without the GitHub App: no Floor has any. */
    readonly jointBatches?: JointBatchChoices | undefined;
  },
): void {
  const { floors, jointBatches } = options;
  const access = { config: { access: "owner" } } as const;

  const listed = async (floorId: string): Promise<JointBatchList> => ({
    jointBatches: (await jointBatches?.list(floorId)) ?? [],
  });

  app.get<{ Params: FloorParams }>(
    "/api/floors/:floorId/joint-batches",
    access,
    async (request, reply) => {
      const { floorId } = request.params;
      if ((await floors.get(floorId)) === undefined) {
        return sendFloorError(
          reply,
          new FloorError(
            floorErrorCodes.floorNotFound,
            `There is no Floor "${floorId}".`,
          ),
        );
      }
      return listed(floorId);
    },
  );

  /** Makes a choice, and answers the Floor's Joint Batches after it. */
  const choose = async (
    request: FastifyRequest<{ Params: JointParams }>,
    reply: FastifyReply,
    choice: (
      joint: JointBatchChoices,
      floorId: string,
      id: number,
    ) => Promise<void>,
  ): Promise<FastifyReply | JointBatchList> => {
    const { floorId, jointBatchId } = request.params;
    try {
      if (jointBatches === undefined || !/^[1-9]\d{0,14}$/.test(jointBatchId)) {
        throw new JointBatchError(
          jointBatchErrorCodes.notFound,
          "The Floor leads no such Joint Batch.",
        );
      }
      await choice(jointBatches, floorId, Number(jointBatchId));
    } catch (error) {
      if (error instanceof JointBatchError) {
        const body: ApiError = { error: error.code, message: error.message };
        return reply.code(statusFor[error.code]).send(body);
      }
      throw error;
    }
    return listed(floorId);
  };

  const path = (choice: string) =>
    `/api/floors/:floorId/joint-batches/:jointBatchId/${choice}`;

  app.post<{ Params: JointParams }>(
    path("approve"),
    access,
    async (request, reply) => {
      const parsed = jointVersionRequestSchema.safeParse(request.body);
      return parsed.success
        ? choose(request, reply, (joint, floorId, id) =>
            joint.approve(floorId, id, parsed.data.version),
          )
        : sendInvalidRequest(reply, parsed.error);
    },
  );
  app.post<{ Params: JointParams }>(
    path("request-changes"),
    access,
    async (request, reply) => {
      const parsed = jointChangesRequestSchema.safeParse(request.body);
      return parsed.success
        ? choose(request, reply, (joint, floorId, id) =>
            joint.requestChanges(floorId, id, parsed.data),
          )
        : sendInvalidRequest(reply, parsed.error);
    },
  );
  app.post<{ Params: JointParams }>(
    path("discard"),
    access,
    async (request, reply) => {
      const parsed = jointVersionRequestSchema.safeParse(request.body);
      return parsed.success
        ? choose(request, reply, (joint, floorId, id) =>
            joint.discard(floorId, id, parsed.data.version),
          )
        : sendInvalidRequest(reply, parsed.error);
    },
  );
  app.post<{ Params: JointParams }>(path("replan"), access, (request, reply) =>
    choose(request, reply, (joint, floorId, id) => joint.replan(floorId, id)),
  );
  app.post<{ Params: JointParams }>(path("stop"), access, (request, reply) =>
    choose(request, reply, (joint, floorId, id) =>
      joint.stopJoint(floorId, id),
    ),
  );
}
