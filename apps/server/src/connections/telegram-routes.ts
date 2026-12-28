import type { Telegram, TelegramLinkInfo } from "@ai-office/communications";
import {
  confirmTelegramRequestSchema,
  connectionErrorCodes,
  type ApiError,
  type TelegramCode,
  type TelegramLink,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import { sendInvalidRequest } from "../auth/responses.ts";
import { sendConnectionError } from "./routes.ts";

// Linking the Owner's Telegram account to their bot (Telegram PRD, FR-706,
// FR-708), a thin adapter: a code, the account that sent it to confirm, and
// unlinking. Every route needs a signed-in session, which is what makes a
// code, and the account confirmed, the Owner's. Nothing here takes a
// message from Telegram: AI Office collects those itself.

const linkBody = (link: TelegramLinkInfo): TelegramLink => ({
  linked:
    link.linked === null
      ? null
      : { name: link.linked.name, since: link.linked.since.toISOString() },
  offered: link.offered,
  codeExpiresAt: link.codeExpiresAt?.toISOString() ?? null,
  ignored: link.ignored,
  problem: link.problem,
});

interface ConnectionParams {
  readonly connectionId: string;
}

export function registerTelegramRoutes(
  app: FastifyInstance,
  options: { readonly telegram: Telegram | undefined },
): void {
  const answer = async (
    reply: FastifyReply,
    task: (telegram: Telegram) => Promise<unknown>,
  ): Promise<unknown> => {
    const { telegram } = options;
    if (telegram === undefined) {
      const body: ApiError = {
        error: connectionErrorCodes.connectionNotFound,
        message: "Telegram is not available here.",
      };
      return reply.code(404).send(body);
    }
    try {
      return await task(telegram);
    } catch (error) {
      return sendConnectionError(reply, error);
    }
  };

  app.get<{ Params: ConnectionParams }>(
    "/api/connections/:connectionId/telegram",
    { config: { access: "owner" } },
    (request, reply) =>
      answer(reply, async (telegram) =>
        linkBody(await telegram.link(request.params.connectionId)),
      ),
  );

  app.post<{ Params: ConnectionParams }>(
    "/api/connections/:connectionId/telegram/code",
    { config: { access: "owner" } },
    (request, reply) =>
      answer(reply, async (telegram): Promise<TelegramCode> => {
        const made = await telegram.createCode(request.params.connectionId);
        return {
          code: made.code,
          expiresAt: made.expiresAt.toISOString(),
          bot: made.bot,
        };
      }),
  );

  app.post<{ Params: ConnectionParams }>(
    "/api/connections/:connectionId/telegram/confirm",
    { config: { access: "owner" } },
    (request, reply) => {
      const parsed = confirmTelegramRequestSchema.safeParse(request.body);
      return parsed.success
        ? answer(reply, async (telegram) =>
            linkBody(
              await telegram.confirm(
                request.params.connectionId,
                parsed.data.userId,
              ),
            ),
          )
        : sendInvalidRequest(reply, parsed.error);
    },
  );

  app.post<{ Params: ConnectionParams }>(
    "/api/connections/:connectionId/telegram/refuse",
    { config: { access: "owner" } },
    (request, reply) =>
      answer(reply, async (telegram) =>
        linkBody(await telegram.refuse(request.params.connectionId)),
      ),
  );

  app.delete<{ Params: ConnectionParams }>(
    "/api/connections/:connectionId/telegram",
    { config: { access: "owner" } },
    (request, reply) =>
      answer(reply, async (telegram) =>
        linkBody(await telegram.unlink(request.params.connectionId)),
      ),
  );
}
