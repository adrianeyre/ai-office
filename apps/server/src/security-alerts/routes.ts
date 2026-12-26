import {
  FloorError,
  type FloorStore,
  type SecurityAlerts,
} from "@ai-office/orchestrator";
import { floorErrorCodes, type SecurityAlertOverview } from "@ai-office/shared";
import type { FastifyInstance } from "fastify";

import { sendFloorError } from "../floors/routes.ts";

// A Floor's Security Alerts in its settings (Security alerts PRD, FR-338,
// FR-342): how reading them last went, and the issues with open ones, most
// severe first. Which severities are filed is a Floor setting.

export function registerSecurityAlertRoutes(
  app: FastifyInstance,
  options: {
    readonly floors: Pick<FloorStore, "get">;
    readonly securityAlerts: Pick<SecurityAlerts, "overview">;
  },
): void {
  app.get<{ Params: { readonly floorId: string } }>(
    "/api/floors/:floorId/security-alerts",
    { config: { access: "owner" } },
    async (request, reply) => {
      const { floorId } = request.params;
      if ((await options.floors.get(floorId)) === undefined) {
        return sendFloorError(
          reply,
          new FloorError(
            floorErrorCodes.floorNotFound,
            `There is no Floor "${floorId}".`,
          ),
        );
      }
      const overview: SecurityAlertOverview =
        await options.securityAlerts.overview(floorId);
      return overview;
    },
  );
}
