import {
  AgentError,
  CoderTrialError,
  type CoderTrialsService,
} from "@ai-office/orchestrator";
import {
  coderTrialErrorCodes,
  markUnfairSchema,
  startCoderTrialSchema,
  useSetupSchema,
  type ApiError,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import { sendInvalidRequest } from "../auth/responses.ts";
import { sendFloorError } from "../floors/routes.ts";

// A Floor's Coder Trials (Coder Trials PRD), a thin adapter over the
// orchestrator's. Only the Owner reaches these.

const sendError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (error instanceof AgentError) {
    // A Set-up the live Agent cannot be given, such as a Model gone since.
    const body: ApiError = {
      error: coderTrialErrorCodes.cannotUse,
      message: error.message,
    };
    return reply.code(400).send(body);
  }
  if (!(error instanceof CoderTrialError)) {
    return sendFloorError(reply, error);
  }
  const body: ApiError = { error: error.code, message: error.message };
  return reply
    .code(error.code === coderTrialErrorCodes.notFound ? 404 : 400)
    .send(body);
};

const numberIn = (text: string): number => {
  if (!/^\d{1,15}$/.test(text)) {
    throw new CoderTrialError(
      coderTrialErrorCodes.notFound,
      "There is no such trial.",
    );
  }
  return Number(text);
};

interface OnFloor {
  readonly Params: { readonly floorId: string };
}
interface OnTrial {
  readonly Params: { readonly floorId: string; readonly id: string };
}
interface OnAttempt {
  readonly Params: {
    readonly floorId: string;
    readonly id: string;
    readonly issue: string;
    readonly setup: string;
  };
}

export function registerCoderTrialRoutes(
  app: FastifyInstance,
  options: { readonly coderTrials: CoderTrialsService },
): void {
  const { coderTrials } = options;
  const owner = { config: { access: "owner" } } as const;
  const trials = "/api/floors/:floorId/coder-trials";

  /** Answers with what `does` gives, or why it could not. */
  const answer = async (
    reply: FastifyReply,
    does: () => Promise<unknown>,
    code = 200,
  ): Promise<FastifyReply> => {
    try {
      const given = await does();
      return await reply.code(code).send(given);
    } catch (error) {
      return sendError(reply, error);
    }
  };

  app.get<OnFloor>(trials, owner, (request, reply) =>
    answer(reply, () => coderTrials.list(request.params.floorId)),
  );

  app.post<OnFloor>(`${trials}/check`, owner, (request, reply) =>
    answer(
      reply,
      async () => {
        await coderTrials.check(request.params.floorId);
        return {};
      },
      202,
    ),
  );

  app.post<OnFloor>(trials, owner, (request, reply) => {
    const parsed = startCoderTrialSchema.safeParse(request.body);
    return parsed.success
      ? answer(
          reply,
          () => coderTrials.begin(request.params.floorId, parsed.data),
          201,
        )
      : sendInvalidRequest(reply, parsed.error);
  });

  app.post<OnTrial>(`${trials}/:id/stop`, owner, (request, reply) =>
    answer(reply, () =>
      coderTrials.halt(request.params.floorId, numberIn(request.params.id)),
    ),
  );

  app.get<OnAttempt>(
    `${trials}/:id/attempts/:issue/:setup`,
    owner,
    (request, reply) =>
      answer(reply, () => {
        const { floorId, id, issue, setup } = request.params;
        return coderTrials.attempt(
          floorId,
          numberIn(id),
          numberIn(issue),
          numberIn(setup),
        );
      }),
  );

  app.post<OnTrial>(`${trials}/:id/unfair`, owner, (request, reply) => {
    const parsed = markUnfairSchema.safeParse(request.body);
    return parsed.success
      ? answer(reply, () =>
          coderTrials.markUnfair(
            request.params.floorId,
            numberIn(request.params.id),
            parsed.data,
          ),
        )
      : sendInvalidRequest(reply, parsed.error);
  });

  app.post<OnTrial>(`${trials}/:id/use`, owner, (request, reply) => {
    const parsed = useSetupSchema.safeParse(request.body);
    return parsed.success
      ? answer(reply, () =>
          coderTrials.use(
            request.params.floorId,
            numberIn(request.params.id),
            parsed.data,
          ),
        )
      : sendInvalidRequest(reply, parsed.error);
  });

  app.post<OnTrial>(`${trials}/:id/put-back`, owner, (request, reply) =>
    answer(reply, () =>
      coderTrials.putBack(request.params.floorId, numberIn(request.params.id)),
    ),
  );

  app.delete<OnTrial>(`${trials}/:id`, owner, (request, reply) =>
    answer(
      reply,
      () =>
        coderTrials.delete(request.params.floorId, numberIn(request.params.id)),
      204,
    ),
  );
}
