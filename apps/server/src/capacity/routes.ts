import type {
  BatchStore,
  CapacityGate,
  FloorStore,
  OfficeSettings,
} from "@ai-office/orchestrator";
import {
  batchErrorCodes,
  floorErrorCodes,
  headroomSettingsSchema,
  type ApiError,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";

import { sendInvalidRequest } from "../auth/responses.ts";

// Capacity (Capacity and forecasts PRD): the Headroom Check's switch
// (FR-235), and "Start anyway" for an issue (past its Token Caps once, and
// past closed Work Hours until it ends, FR-234, FR-238) or for a Batch (past
// Work Hours until it ends). None of it changes a setting but the switch.

const issueParams = z.object({
  floorId: z.string().min(1).max(200),
  issue: z.coerce.number().int().positive(),
});
const batchParams = z.object({
  floorId: z.string().min(1).max(200),
  batchId: z.coerce.number().int().positive(),
});

const sendMissing = (
  reply: FastifyReply,
  error: ApiError["error"],
  message: string,
) => reply.code(404).send({ error, message } satisfies ApiError);

export function registerCapacityRoutes(
  app: FastifyInstance,
  options: {
    readonly settings: Pick<
      OfficeSettings,
      "headroomSettings" | "setHeadroomSettings"
    >;
    readonly floors: Pick<FloorStore, "get">;
    readonly batches: Pick<BatchStore, "get">;
    readonly gate: Pick<CapacityGate, "startIssue" | "startBatch"> | undefined;
  },
): void {
  const { settings, floors, batches, gate } = options;

  app.get("/api/office/headroom-check", { config: { access: "owner" } }, () =>
    settings.headroomSettings(),
  );

  app.put(
    "/api/office/headroom-check",
    { config: { access: "owner" } },
    async (request, reply) => {
      const parsed = headroomSettingsSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      const headroom = await settings.setHeadroomSettings(parsed.data);
      request.log.info(headroom, "The Headroom Check was set.");
      return headroom;
    },
  );

  app.post(
    "/api/floors/:floorId/issues/:issue/start-anyway",
    { config: { access: "owner" } },
    async (request, reply) => {
      const params = issueParams.safeParse(request.params);
      if (!params.success) {
        return sendInvalidRequest(reply, params.error);
      }
      const { floorId } = params.data;
      if ((await floors.get(floorId)) === undefined) {
        return sendMissing(
          reply,
          floorErrorCodes.floorNotFound,
          `There is no Floor "${floorId}".`,
        );
      }
      await gate?.startIssue(params.data);
      request.log.info(params.data, "The Owner started an issue anyway.");
      return reply.code(204).send();
    },
  );

  app.post(
    "/api/floors/:floorId/batches/:batchId/start-anyway",
    { config: { access: "owner" } },
    async (request, reply) => {
      const params = batchParams.safeParse(request.params);
      if (!params.success) {
        return sendInvalidRequest(reply, params.error);
      }
      const { floorId, batchId } = params.data;
      const batch = await batches.get(batchId);
      if (batch?.floorId !== floorId || batch.status === "finished") {
        return sendMissing(
          reply,
          batchErrorCodes.batchNotFound,
          `There is no Batch ${String(batchId)} to work on this Floor.`,
        );
      }
      await gate?.startBatch(floorId, batchId);
      request.log.info(params.data, "The Owner started a Batch anyway.");
      return reply.code(204).send();
    },
  );
}
