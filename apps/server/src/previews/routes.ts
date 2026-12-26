import {
  PreviewError,
  type FloorStore,
  type Previews,
  type PreviewSuggestions,
} from "@ai-office/orchestrator";
import { GitHubError } from "@ai-office/github";
import {
  previewErrorCodes,
  type ApiError,
  type PreviewLink,
  type PreviewStatus,
  type PreviewSuggestion,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { pullRequestNumber, sendNoPullRequest } from "../evidence/routes.ts";

// A pull request's Preview (Seeing the change PRD, FR-257 to FR-266): its
// state, starting, stopping and restarting it, and the link that opens it.
// Only the Owner, signed in, may ask any of them; a link is an answer to a
// POST, so no page or prefetch makes one by itself.

interface PullRequestParams {
  readonly floorId: string;
  readonly pullRequest: string;
}

const statusOf: Readonly<Record<PreviewError["code"], number>> = {
  [previewErrorCodes.unavailable]: 409,
  [previewErrorCodes.limitReached]: 409,
  [previewErrorCodes.pullRequestClosed]: 409,
  [previewErrorCodes.notRunning]: 409,
  [previewErrorCodes.sameSite]: 400,
  [previewErrorCodes.noSuggestion]: 422,
};

const sendPreviewError = (
  request: FastifyRequest,
  reply: FastifyReply,
  error: unknown,
): FastifyReply => {
  if (error instanceof PreviewError) {
    const body: ApiError = { error: error.code, message: error.message };
    return reply.code(statusOf[error.code]).send(body);
  }
  if (error instanceof GitHubError) {
    if (error.status === 404) {
      return sendNoPullRequest(reply);
    }
    request.log.warn({ err: error }, "GitHub could not be asked.");
    const body: ApiError = {
      error: "github_unavailable",
      message: `GitHub could not be asked: ${error.message}`,
    };
    return reply.code(502).send(body);
  }
  throw error;
};

/** Where Caddy asks whether a name may have a certificate. */
export const previewCertificatePath = "/api/preview-certificate";

export function registerPreviewRoutes(
  app: FastifyInstance,
  options: {
    readonly previews: Previews;
    readonly suggestions: PreviewSuggestions | undefined;
    readonly floors: Pick<FloorStore, "get">;
    /** The Preview's id a host name is for, as the door reads it. */
    readonly idOfHost: (host: string) => string | undefined;
  },
): void {
  const { previews, floors, suggestions } = options;
  const path = "/api/floors/:floorId/pull-requests/:pullRequest/preview";
  const owner = { config: { access: "owner" } } as const;

  /** `ask` for the pull request the address names, if there is one. */
  const answer =
    <Body>(ask: (floorId: string, number: number) => Promise<Body>) =>
    async (
      request: FastifyRequest<{ Params: PullRequestParams }>,
      reply: FastifyReply,
    ): Promise<FastifyReply> => {
      const number = pullRequestNumber(request.params.pullRequest);
      const floor = await floors.get(request.params.floorId);
      if (floor === undefined || number === undefined) {
        return sendNoPullRequest(reply);
      }
      try {
        return await reply
          .header("cache-control", "no-store")
          .send(await ask(floor.id, number));
      } catch (error) {
        return sendPreviewError(request, reply, error);
      }
    };

  app.get<{ Params: PullRequestParams }>(
    path,
    owner,
    answer<PreviewStatus>((floorId, number) =>
      previews.status(floorId, number),
    ),
  );
  app.post<{ Params: PullRequestParams }>(
    `${path}/start`,
    owner,
    answer<PreviewStatus>((floorId, number) => previews.start(floorId, number)),
  );
  app.post<{ Params: PullRequestParams }>(
    `${path}/stop`,
    owner,
    answer<PreviewStatus>((floorId, number) => previews.stop(floorId, number)),
  );
  app.post<{ Params: PullRequestParams }>(
    `${path}/restart`,
    owner,
    answer<PreviewStatus>((floorId, number) =>
      previews.restart(floorId, number),
    ),
  );
  app.post<{ Params: PullRequestParams }>(
    `${path}/link`,
    owner,
    answer<PreviewLink>((floorId, number) => previews.link(floorId, number)),
  );

  // The Manager's suggestion of the Start command and Port (FR-257), for
  // the Owner to look over: nothing is saved.
  app.post<{ Params: { readonly floorId: string } }>(
    "/api/floors/:floorId/preview-suggestion",
    owner,
    async (request, reply) => {
      try {
        if (suggestions === undefined) {
          throw new PreviewError(
            previewErrorCodes.noSuggestion,
            "The Manager cannot read the repository here.",
          );
        }
        const body: PreviewSuggestion = await suggestions.suggest(
          request.params.floorId,
        );
        return await reply.send(body);
      } catch (error) {
        return sendPreviewError(request, reply, error);
      }
    },
  );

  // Caddy asks this before it gets a certificate for a name under the
  // preview domain (`on_demand_tls`): only a live Preview's gets one, so
  // nobody can have it ask for others. Public, as Caddy has no session; a
  // name that is answered yes to is one nobody guesses.
  app.get<{ Querystring: { readonly domain?: string } }>(
    previewCertificatePath,
    { config: { access: "public" } },
    async (request, reply) => {
      const { domain } = request.query;
      const id =
        typeof domain === "string" ? options.idOfHost(domain) : undefined;
      return reply
        .code(id !== undefined && previews.isLive(id) ? 200 : 404)
        .send();
    },
  );
}
