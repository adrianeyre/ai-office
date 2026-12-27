import {
  BatchError,
  ManagerScreenError,
  NoticeError,
  type ManagerScreen,
} from "@ai-office/orchestrator";
import { isGitHubError } from "@ai-office/github";
import {
  answerIssueRequestSchema,
  managerScreenErrorCodes,
  nextStepRequestSchema,
  startRequestSchema,
  startSummaryRequestSchema,
  type ApiError,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";

import { sendInvalidRequest } from "../auth/responses.ts";
import { sendChatError } from "../manager-chat/routes.ts";

// The Manager Screen's API (its PRD, FR-477 to FR-505; Phone PRD, FR-525 to
// FR-530): what waits for the Owner, the Starting Choices and what they
// would do, starting one, the Next Steps on the Manager's messages, and one
// Open Decision alone. The conversation itself is the Manager chat's API,
// and a Notice's or a Plan's buttons call what they do elsewhere. Every
// route needs a signed-in session, and the Owner's words are never logged.

interface FloorParams {
  readonly floorId: string;
}

const messageParamsSchema = z.object({
  floorId: z.string().min(1),
  messageId: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
const issueParamsSchema = z.object({
  floorId: z.string().min(1),
  issue: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

const sendScreenError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (error instanceof ManagerScreenError) {
    return reply.code(409).send({
      error: error.code,
      message: error.message,
      ...(error.summary === undefined ? {} : { summary: error.summary }),
    });
  }
  if (error instanceof BatchError || error instanceof NoticeError) {
    const body: ApiError = { error: error.code, message: error.message };
    return reply.code(409).send(body);
  }
  if (isGitHubError(error)) {
    reply.log.warn({ err: error }, "GitHub could not be asked.");
    const body: ApiError = {
      error: "github_unavailable",
      message: "GitHub could not be asked just now. Try again in a minute.",
    };
    return reply.code(502).send(body);
  }
  return sendChatError(reply, error);
};

export function registerManagerScreenRoutes(
  app: FastifyInstance,
  options: {
    /** Without it (no pipeline runs here), the routes answer 503. */
    readonly screen: ManagerScreen | undefined;
  },
): void {
  const owner = { config: { access: "owner" } } as const;

  /** Answers with what `work` gives, or says why it could not. */
  const answer = async (
    reply: FastifyReply,
    work: (screen: ManagerScreen) => Promise<unknown>,
  ): Promise<unknown> => {
    if (options.screen === undefined) {
      const body: ApiError = {
        error: managerScreenErrorCodes.cannotStart,
        message:
          "The Manager Screen needs the GitHub App, which is not set up.",
      };
      return reply.code(503).send(body);
    }
    try {
      return await work(options.screen);
    } catch (error) {
      return sendScreenError(reply, error);
    }
  };

  app.get<{ Params: FloorParams }>(
    "/api/floors/:floorId/manager-screen",
    owner,
    (request, reply) =>
      answer(reply, (screen) => screen.state(request.params.floorId)),
  );

  app.get<{ Params: FloorParams }>(
    "/api/floors/:floorId/startable-issues",
    owner,
    (request, reply) =>
      answer(reply, async (screen) => ({
        issues: await screen.startable(request.params.floorId),
      })),
  );

  app.get<{ Params: FloorParams }>(
    "/api/floors/:floorId/progress",
    owner,
    (request, reply) =>
      answer(reply, (screen) => screen.progress(request.params.floorId)),
  );

  app.post<{ Params: FloorParams }>(
    "/api/floors/:floorId/starts/summary",
    owner,
    async (request, reply) => {
      const body = startSummaryRequestSchema.safeParse(request.body);
      return body.success
        ? answer(reply, (screen) =>
            screen.summary(request.params.floorId, body.data.answers),
          )
        : sendInvalidRequest(reply, body.error);
    },
  );

  app.post<{ Params: FloorParams }>(
    "/api/floors/:floorId/starts",
    owner,
    async (request, reply) => {
      const body = startRequestSchema.safeParse(request.body);
      if (!body.success) {
        return sendInvalidRequest(reply, body.error);
      }
      const { floorId } = request.params;
      return answer(reply, async (screen) => {
        const started = await screen.start(floorId, body.data);
        request.log.info(
          {
            floorId,
            choice: started.start.choice,
            already: started.already,
          },
          "The Owner started work from the Manager Screen.",
        );
        return started;
      });
    },
  );

  app.post(
    "/api/floors/:floorId/manager-screen/messages/:messageId/next-step",
    owner,
    async (request, reply) => {
      const params = messageParamsSchema.safeParse(request.params);
      if (!params.success) {
        return sendInvalidRequest(reply, params.error);
      }
      const body = nextStepRequestSchema.safeParse(request.body);
      if (!body.success) {
        return sendInvalidRequest(reply, body.error);
      }
      const { floorId, messageId } = params.data;
      return answer(reply, (screen) =>
        screen.chooseNextStep(
          floorId,
          messageId,
          body.data.step,
          body.data.confirmed,
        ),
      );
    },
  );

  app.get("/api/open-decisions", owner, (_request, reply) =>
    answer(reply, async (screen) => ({
      decisions: await screen.openDecisions(),
    })),
  );

  app.get<{ Params: FloorParams & { readonly id: string } }>(
    "/api/floors/:floorId/open-decisions/:id",
    owner,
    (request, reply) =>
      answer(reply, (screen) =>
        screen.openDecision(request.params.floorId, request.params.id),
      ),
  );

  app.post(
    "/api/floors/:floorId/issues/:issue/answer",
    owner,
    async (request, reply) => {
      const params = issueParamsSchema.safeParse(request.params);
      if (!params.success) {
        return sendInvalidRequest(reply, params.error);
      }
      const body = answerIssueRequestSchema.safeParse(request.body);
      if (!body.success) {
        return sendInvalidRequest(reply, body.error);
      }
      const { floorId, issue } = params.data;
      return answer(reply, async (screen) => ({
        done: await screen.answerIssue(floorId, issue, body.data.text),
        href: null,
      }));
    },
  );
}
