import type { FloorStore, OwnerSendBacks } from "@ai-office/orchestrator";
import {
  floorErrorCodes,
  sendBackErrorCodes,
  sendBackToCoderRequestSchema,
  type ApiError,
  type SendBackToCoderResponse,
} from "@ai-office/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { sendInvalidRequest } from "../auth/responses.ts";

// "Send back to the coder" (Steering work in flight PRD, FR-189): from the
// action Notice for a `needs-human` pull request, or its issue's card on
// the wall board, the Owner sends the issue back to its coder with a note
// of up to 2,000 characters. It does what an Owner Comment does at
// `needs-human` (FR-184, FR-185): the issue goes to `needs-work`, the
// coder's next round takes the note first as a blocking comment from the
// Owner, and that round counts toward no Round Cap. The App posts the note
// on the pull request, headed "From the Owner, via AI Office:", and the
// issue's action Notices are dismissed. Only the Owner may; and only an
// issue at `needs-human`: elsewhere nothing is sent back.

const paramsSchema = z.object({
  floorId: z.string().min(1).max(200),
  issue: z.coerce.number().int().positive(),
});

/** Why nothing was sent back from an issue not at `needs-human`. */
const notNeedsHuman = (issue: number, where: string): ApiError => ({
  error: sendBackErrorCodes.notNeedsHuman,
  message: `Issue #${String(issue)} ${where}, not at needs-human: nothing was sent back.`,
});

export function registerSendBackRoutes(
  app: FastifyInstance,
  options: {
    readonly floors: Pick<FloorStore, "get">;
    /** Without it (no GitHub App), the route answers 503. */
    readonly sendBacks: Pick<OwnerSendBacks, "sendBack"> | undefined;
  },
): void {
  const { floors, sendBacks } = options;

  app.post(
    "/api/floors/:floorId/issues/:issue/send-back",
    { config: { access: "owner" } },
    async (request, reply) => {
      const params = paramsSchema.safeParse(request.params);
      if (!params.success) {
        return sendInvalidRequest(reply, params.error);
      }
      const body = sendBackToCoderRequestSchema.safeParse(request.body);
      if (!body.success) {
        return sendInvalidRequest(reply, body.error);
      }
      const { floorId, issue } = params.data;
      const floor = await floors.get(floorId);
      if (floor === undefined) {
        const missing: ApiError = {
          error: floorErrorCodes.floorNotFound,
          message: `There is no Floor "${floorId}".`,
        };
        return reply.code(404).send(missing);
      }
      if (sendBacks === undefined) {
        const unavailable: ApiError = {
          error: floorErrorCodes.githubNotConfigured,
          message:
            "Sending work back needs the GitHub App, which is not configured.",
        };
        return reply.code(503).send(unavailable);
      }
      const result = await sendBacks.sendBack({
        floorId,
        issue,
        instruction: { text: body.data.note },
        source: "ai-office",
        onlyFrom: ["needs-human"],
      });
      switch (result.status) {
        case "sent_back": {
          request.log.info(
            { floorId, issue, when: result.when },
            "The Owner sent an issue back to its coder.",
          );
          const sent: SendBackToCoderResponse = {
            from: result.from,
            when: result.when,
          };
          return sent;
        }
        case "not_at_stage":
          return reply
            .code(409)
            .send(notNeedsHuman(issue, `is at ${result.stage}`));
        case "nothing_to_send_back":
          return reply
            .code(409)
            .send(
              notNeedsHuman(
                issue,
                result.stage === "ready-to-merge"
                  ? "is ready to merge"
                  : `is ${result.stage}`,
              ),
            );
        case "not_in_pipeline":
          return reply
            .code(409)
            .send(notNeedsHuman(issue, "is not in the pipeline"));
      }
    },
  );
}
