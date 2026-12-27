import { CampaignError, type Campaigns } from "@ai-office/orchestrator";
import {
  campaignErrorCodes,
  campaignInputSchema,
  campaignUpdateSchema,
  confirmCampaignSchema,
  proposeCampaignSchema,
  type ApiError,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import { sendInvalidRequest } from "../auth/responses.ts";
import { sendFloorError } from "../floors/routes.ts";

// A Floor's Campaigns (Migration Campaigns PRD, FR-661 to FR-671), a thin
// adapter over the orchestrator's. Only the Owner reaches these.

const statuses = {
  [campaignErrorCodes.notFound]: 404,
  [campaignErrorCodes.search]: 400,
  [campaignErrorCodes.notNow]: 409,
  [campaignErrorCodes.proposal]: 502,
} as const;

const sendError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (!(error instanceof CampaignError)) {
    return sendFloorError(reply, error);
  }
  const body: ApiError = { error: error.code, message: error.message };
  return reply.code(statuses[error.code]).send(body);
};

const idIn = (text: string): number => {
  if (!/^[1-9]\d{0,14}$/.test(text)) {
    throw new CampaignError(
      campaignErrorCodes.notFound,
      "There is no such Campaign on this Floor.",
    );
  }
  return Number(text);
};

interface OnFloor {
  readonly Params: { readonly floorId: string };
}
interface OnCampaign {
  readonly Params: { readonly floorId: string; readonly id: string };
}

export function registerCampaignRoutes(
  app: FastifyInstance,
  options: { readonly campaigns: Campaigns },
): void {
  const { campaigns } = options;
  const owner = { config: { access: "owner" } } as const;
  const url = "/api/floors/:floorId/campaigns";

  app.get<OnFloor>(url, owner, async (request, reply) => {
    try {
      return { campaigns: await campaigns.list(request.params.floorId) };
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<OnFloor>(url, owner, async (request, reply) => {
    const parsed = campaignInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendInvalidRequest(reply, parsed.error);
    }
    try {
      return await reply
        .code(201)
        .send(await campaigns.create(request.params.floorId, parsed.data));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<OnFloor>(`${url}/propose`, owner, async (request, reply) => {
    const parsed = proposeCampaignSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendInvalidRequest(reply, parsed.error);
    }
    try {
      return await campaigns.propose(request.params.floorId, parsed.data.words);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.get<OnCampaign>(`${url}/:id`, owner, async (request, reply) => {
    try {
      const { floorId, id } = request.params;
      return await campaigns.get(floorId, idIn(id));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.patch<OnCampaign>(`${url}/:id`, owner, async (request, reply) => {
    const parsed = campaignUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendInvalidRequest(reply, parsed.error);
    }
    try {
      const { floorId, id } = request.params;
      return await campaigns.update(floorId, idIn(id), parsed.data);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<OnCampaign>(`${url}/:id/confirm`, owner, async (request, reply) => {
    const parsed = confirmCampaignSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendInvalidRequest(reply, parsed.error);
    }
    try {
      const { floorId, id } = request.params;
      return await campaigns.confirm(floorId, idIn(id), parsed.data.leaveOut);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  for (const action of ["pause", "resume", "end"] as const) {
    app.post<OnCampaign>(
      `${url}/:id/${action}`,
      owner,
      async (request, reply) => {
        try {
          const { floorId, id } = request.params;
          return await campaigns[action](floorId, idIn(id));
        } catch (error) {
          return sendError(reply, error);
        }
      },
    );
  }
}
