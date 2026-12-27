import { NewProductError, type NewProducts } from "@ai-office/orchestrator";
import {
  newProductErrorCodes,
  newProductRequestSchema,
  type ApiError,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";

import { sendInvalidRequest } from "../auth/responses.ts";
import { sendChatError } from "../manager-chat/routes.ts";

// New Products' API (their PRD, FR-515 to FR-525): starting one, looking
// again at where it is, and removing one that is not finished. The ones
// still under way are listed with the Manager Screen. Looking again may do
// the next step, so it is a POST. Every route needs a signed-in session.

/** What these routes use of New Products. */
export type ProductSteps = Pick<NewProducts, "start" | "check" | "remove">;

const checkRequestSchema = z.strictObject({
  /** The Owner put something right: try again what was refused. */
  retry: z.boolean().default(false),
});

const sendProductError = (
  reply: FastifyReply,
  error: unknown,
): FastifyReply => {
  if (!(error instanceof NewProductError)) {
    return sendChatError(reply, error);
  }
  const body: ApiError = { error: error.code, message: error.message };
  return reply
    .code(error.code === newProductErrorCodes.notFound ? 404 : 409)
    .send(body);
};

export function registerNewProductRoutes(
  app: FastifyInstance,
  options: { readonly products: ProductSteps | undefined },
): void {
  const owner = { config: { access: "owner" } } as const;

  const answer = async (
    reply: FastifyReply,
    work: (products: ProductSteps) => Promise<unknown>,
  ): Promise<unknown> => {
    if (options.products === undefined) {
      const body: ApiError = {
        error: "github_not_configured",
        message: "A new product needs the GitHub App, which is not set up.",
      };
      return reply.code(503).send(body);
    }
    try {
      return await work(options.products);
    } catch (error) {
      return sendProductError(reply, error);
    }
  };

  app.post<{ Params: { readonly floorId: string } }>(
    "/api/floors/:floorId/new-products",
    owner,
    async (request, reply) => {
      const body = newProductRequestSchema.safeParse(request.body);
      return body.success
        ? answer(reply, async (products) => ({
            product: await products.start(request.params.floorId, body.data),
          }))
        : sendInvalidRequest(reply, body.error);
    },
  );

  app.post<{ Params: { readonly id: string } }>(
    "/api/new-products/:id/check",
    owner,
    async (request, reply) => {
      const body = checkRequestSchema.safeParse(request.body ?? {});
      return body.success
        ? answer(reply, async (products) => ({
            product: await products.check(request.params.id, {
              retry: body.data.retry,
            }),
          }))
        : sendInvalidRequest(reply, body.error);
    },
  );

  app.delete<{ Params: { readonly id: string } }>(
    "/api/new-products/:id",
    owner,
    (request, reply) =>
      answer(reply, (products) => products.remove(request.params.id)),
  );
}
