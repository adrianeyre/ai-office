import { PaidFeatureError, type PaidFeatures } from "@ai-office/orchestrator";
import {
  apiErrorCodes,
  paidFeatureRequestSchema,
  paidFeatures as allFeatures,
  type ApiError,
} from "@ai-office/shared";
import type { FastifyInstance } from "fastify";

import { sendInvalidRequest } from "../auth/responses.ts";

// The Paid Features API (their PRD, FR-696 to FR-704), a thin adapter over
// the orchestrator's: every one's switch, limit and use, changing one, and
// turning them all off. The switch is not checked here but where money is
// spent. Every route needs a signed-in session.

export function registerPaidFeatureRoutes(
  app: FastifyInstance,
  options: { readonly paidFeatures: PaidFeatures },
): void {
  const { paidFeatures } = options;

  app.get("/api/office/paid-features", { config: { access: "owner" } }, () =>
    paidFeatures.view(),
  );

  app.put<{ Params: { readonly feature: string } }>(
    "/api/office/paid-features/:feature",
    { config: { access: "owner" } },
    async (request, reply) => {
      const feature = allFeatures.find(
        (each) => each === request.params.feature,
      );
      if (feature === undefined) {
        const body: ApiError = {
          error: apiErrorCodes.invalidRequest,
          problems: ["There is no such Paid Feature."],
        };
        return reply.code(404).send(body);
      }
      const parsed = paidFeatureRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      try {
        return await paidFeatures.set(feature, parsed.data);
      } catch (error) {
        if (!(error instanceof PaidFeatureError)) {
          throw error;
        }
        const body: ApiError = {
          error: apiErrorCodes.invalidRequest,
          problems: [error.message],
        };
        return reply.code(400).send(body);
      }
    },
  );

  app.post(
    "/api/office/paid-features/turn-all-off",
    { config: { access: "owner" } },
    () => paidFeatures.turnAllOff(),
  );
}
