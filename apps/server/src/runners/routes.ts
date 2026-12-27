import { RunnerError, type Runners } from "@ai-office/orchestrator";
import {
  changeRunnerSchema,
  enrolRunnerSchema,
  newRunnerSchema,
  ownerProofSchema,
  runnerEnrolPath,
  runnerErrorCodes,
  type ApiError,
  type Runners as RunnerList,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import { clientKey, type LoginLimiter } from "../auth/login-limiter.ts";
import type { ProveOwner } from "../auth/owner-proof.ts";
import { sendInvalidRequest, sendTooManyAttempts } from "../auth/responses.ts";

// The Owner's Runners (Remote sandbox runners PRD, FR-574, FR-583, FR-585),
// and where a machine swaps its code for a key. A Runner is sent a Floor's
// repository, so making a code needs a fresh proof of the Owner: a stolen
// session cannot enrol a machine of its own. Guesses at a code are limited
// per client, by a limiter shared with guesses at a key (`door.ts`).

const statuses: Partial<Record<string, number>> = {
  [runnerErrorCodes.notFound]: 404,
  [runnerErrorCodes.badCode]: 403,
};

const send = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (!(error instanceof RunnerError)) {
    throw error;
  }
  return reply
    .code(statuses[error.code] ?? 422)
    .send({ error: error.code, message: error.message } satisfies ApiError);
};

interface WithId {
  readonly Params: { readonly id: string };
}

export function registerRunnerRoutes(
  app: FastifyInstance,
  options: {
    readonly runners: Runners;
    readonly proveOwner: ProveOwner;
    readonly guesses: LoginLimiter;
  },
): void {
  const { runners, proveOwner, guesses } = options;
  const owner = { config: { access: "owner" } } as const;

  app.get("/api/runners", owner, async (): Promise<RunnerList> => ({
    runners: await runners.list(),
  }));

  app.post("/api/runners/codes", owner, async (request, reply) => {
    const parsed = newRunnerSchema
      .extend(ownerProofSchema.shape)
      .safeParse(request.body);
    if (!parsed.success) {
      return sendInvalidRequest(reply, parsed.error);
    }
    const { currentPassword, code, ...machine } = parsed.data;
    const proved = await proveOwner(
      request,
      reply,
      { currentPassword, code },
      { does: "lets another machine have your repositories" },
    );
    if (!proved) {
      return reply;
    }
    try {
      return await reply.code(201).send(await runners.invite(machine));
    } catch (error) {
      return send(reply, error);
    }
  });

  app.patch<WithId>("/api/runners/:id", owner, async (request, reply) => {
    const parsed = changeRunnerSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendInvalidRequest(reply, parsed.error);
    }
    try {
      return await runners.change(request.params.id, parsed.data);
    } catch (error) {
      return send(reply, error);
    }
  });

  app.delete<WithId>("/api/runners/:id", owner, async (request, reply) => {
    try {
      await runners.remove(request.params.id);
      return await reply.code(204).send();
    } catch (error) {
      return send(reply, error);
    }
  });

  // Anyone may ask, once AI Office is set up: the code is the proof.
  app.post(
    runnerEnrolPath,
    { config: { access: "sign-in" } },
    async (request, reply) => {
      const parsed = enrolRunnerSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      const client = clientKey(request.ip);
      // Counted before the check, so that guesses sent at once all count.
      const attempt = guesses.attempt(client);
      if (!attempt.allowed) {
        return sendTooManyAttempts(reply, attempt.retryAfterSeconds);
      }
      try {
        const enrolled = await runners.enrol(parsed.data);
        guesses.forget(client);
        return await reply.code(201).send(enrolled);
      } catch (error) {
        return send(reply, error);
      }
    },
  );
}
