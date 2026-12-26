import type { OfficeSearch } from "@ai-office/orchestrator";
import {
  foundChats,
  officeSearchRequestSchema,
  type ApiError,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";

import { sendInvalidRequest } from "../auth/responses.ts";
import { noticeBody } from "../notices/routes.ts";

// Office Search's API (Office search PRD, FR-328 to FR-331): searching, and
// opening a message or a Notice that was found, wherever its conversation
// or the Notice Board now stand. Only the Owner reaches these.

const messageParamsSchema = z.object({
  chat: z.enum(foundChats),
  id: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

const sendGone = (reply: FastifyReply, what: string): FastifyReply => {
  const body: ApiError = {
    error: "not_found",
    message: `That ${what} is not kept any more.`,
  };
  return reply.code(404).send(body);
};

export function registerOfficeSearchRoutes(
  app: FastifyInstance,
  options: { readonly search: OfficeSearch },
): void {
  const { search } = options;
  const owner = { config: { access: "owner" } } as const;

  app.post("/api/search", owner, async (request, reply) => {
    const parsed = officeSearchRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendInvalidRequest(reply, parsed.error);
    }
    return search.search(parsed.data);
  });

  app.get("/api/search/messages/:chat/:id", owner, async (request, reply) => {
    const params = messageParamsSchema.safeParse(request.params);
    const found = params.success
      ? await search.conversation(params.data.chat, params.data.id)
      : undefined;
    return found ?? sendGone(reply, "message");
  });

  app.get<{ Params: { readonly id: string } }>(
    "/api/search/notices/:id",
    owner,
    async (request, reply) => {
      const notice = await search.notice(request.params.id);
      return notice === undefined
        ? sendGone(reply, "Notice")
        : noticeBody(notice);
    },
  );
}
