import type { OfficeSettings } from "@ai-office/orchestrator";
import { toolSearchSettingsSchema } from "@ai-office/shared";
import type { FastifyInstance } from "fastify";

import { sendInvalidRequest } from "../auth/responses.ts";

// Tool search (Tool search PRD, FR-774): the office's one switch, whether
// Agents look their MCP tools up when there are many. An API key's own is
// one of its settings (`../gateway-keys/routes.ts`).

export function registerToolSearchRoutes(
  app: FastifyInstance,
  options: {
    readonly settings: Pick<
      OfficeSettings,
      "toolSearchSettings" | "setToolSearchSettings"
    >;
  },
): void {
  const { settings } = options;
  const path = "/api/office/tool-search";

  app.get(path, { config: { access: "owner" } }, () =>
    settings.toolSearchSettings(),
  );

  app.put(path, { config: { access: "owner" } }, async (request, reply) => {
    const parsed = toolSearchSettingsSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendInvalidRequest(reply, parsed.error);
    }
    const saved = await settings.setToolSearchSettings(parsed.data);
    request.log.info(saved, "Tool search was set.");
    return saved;
  });
}
