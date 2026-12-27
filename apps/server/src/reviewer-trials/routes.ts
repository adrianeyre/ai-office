import {
  ReviewerTrialError,
  type ReviewerTrialsService,
} from "@ai-office/orchestrator";
import {
  addKnownBugSchema,
  reviewerTrialErrorCodes,
  startReviewerTrialSchema,
  type ApiError,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import { sendInvalidRequest } from "../auth/responses.ts";
import { sendFloorError } from "../floors/routes.ts";

// A Floor's Known Bugs and Reviewer Trials (Reviewer trials PRD), a thin
// adapter over the orchestrator's. Only the Owner reaches these.

const sendError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (!(error instanceof ReviewerTrialError)) {
    return sendFloorError(reply, error);
  }
  const body: ApiError = { error: error.code, message: error.message };
  return reply
    .code(error.code === reviewerTrialErrorCodes.notFound ? 404 : 400)
    .send(body);
};

const idIn = (text: string): number => {
  if (!/^[1-9]\d{0,14}$/.test(text)) {
    throw new ReviewerTrialError(
      reviewerTrialErrorCodes.notFound,
      "There is no such thing on this Floor.",
    );
  }
  return Number(text);
};

interface OnFloor {
  readonly Params: { readonly floorId: string };
}
interface OnFloorWithId {
  readonly Params: { readonly floorId: string; readonly id: string };
}

export function registerReviewerTrialRoutes(
  app: FastifyInstance,
  options: { readonly reviewerTrials: ReviewerTrialsService },
): void {
  const { reviewerTrials } = options;
  const owner = { config: { access: "owner" } } as const;
  const trials = "/api/floors/:floorId/reviewer-trials";
  const bugs = "/api/floors/:floorId/known-bugs";

  app.get<OnFloor>(trials, owner, async (request, reply) => {
    try {
      return await reviewerTrials.list(request.params.floorId);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<OnFloor>(bugs, owner, async (request, reply) => {
    const parsed = addKnownBugSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendInvalidRequest(reply, parsed.error);
    }
    try {
      await reviewerTrials.addBug(request.params.floorId, parsed.data);
      return await reply.code(201).send({});
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.delete<OnFloorWithId>(`${bugs}/:id`, owner, async (request, reply) => {
    try {
      const { floorId, id } = request.params;
      await reviewerTrials.deleteBug(floorId, idIn(id));
      return await reply.code(204).send();
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<OnFloor>(trials, owner, async (request, reply) => {
    const parsed = startReviewerTrialSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendInvalidRequest(reply, parsed.error);
    }
    try {
      return await reply
        .code(201)
        .send(await reviewerTrials.begin(request.params.floorId, parsed.data));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<OnFloorWithId>(
    `${trials}/:id/stop`,
    owner,
    async (request, reply) => {
      try {
        const { floorId, id } = request.params;
        return await reviewerTrials.halt(floorId, idIn(id));
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.delete<OnFloorWithId>(`${trials}/:id`, owner, async (request, reply) => {
    try {
      const { floorId, id } = request.params;
      await reviewerTrials.delete(floorId, idIn(id));
      return await reply.code(204).send();
    } catch (error) {
      return sendError(reply, error);
    }
  });
}
