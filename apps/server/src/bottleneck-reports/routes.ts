import {
  BottleneckReportError,
  type BottleneckReportsService,
} from "@ai-office/orchestrator";
import { bottleneckReportErrorCodes, type ApiError } from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import { sendAgentError } from "../agents/routes.ts";

// A Floor's Bottleneck Reports (its own PRD), a thin adapter over the
// orchestrator's. Only the Owner reaches these. A setting it changed is Put
// back through the Activity Feed's own route; an Agent it added, here.

const sendError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (!(error instanceof BottleneckReportError)) {
    return sendAgentError(reply, error);
  }
  const body: ApiError = { error: error.code, message: error.message };
  return reply
    .code(error.code === bottleneckReportErrorCodes.notFound ? 404 : 409)
    .send(body);
};

const idIn = (text: string): number => {
  if (!/^[1-9]\d{0,14}$/.test(text)) {
    throw new BottleneckReportError(
      bottleneckReportErrorCodes.notFound,
      "There is no such report.",
    );
  }
  return Number(text);
};

interface OnFloor {
  readonly Params: { readonly floorId: string };
}
interface OnReport {
  readonly Params: { readonly floorId: string; readonly id: string };
}

export function registerBottleneckReportRoutes(
  app: FastifyInstance,
  options: { readonly bottleneckReports: BottleneckReportsService },
): void {
  const { bottleneckReports } = options;
  const owner = { config: { access: "owner" } } as const;
  const path = "/api/floors/:floorId/bottleneck-reports";

  app.get<OnFloor>(path, owner, async (request, reply) => {
    try {
      return await bottleneckReports.list(request.params.floorId);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<OnReport>(`${path}/:id/apply`, owner, async (request, reply) => {
    try {
      const { floorId, id } = request.params;
      return await bottleneckReports.apply(floorId, idIn(id));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<OnReport>(`${path}/:id/put-back`, owner, async (request, reply) => {
    try {
      const { floorId, id } = request.params;
      return await bottleneckReports.removeAdded(floorId, idIn(id));
    } catch (error) {
      return sendError(reply, error);
    }
  });
}
