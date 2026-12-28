import type { GitHubApp } from "@ai-office/github";
import type { FloorStore, VisualEvidenceStore } from "@ai-office/orchestrator";
import {
  evidenceErrorCodes,
  floorErrorCodes,
  type ApiError,
  type PullRequestEvidence,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

// A pull request's Visual Evidence (Seeing the change PRD, FR-254, FR-255):
// what QA captured of the screens it changes, and each screenshot. Only the
// Owner, signed in, is given either. A screenshot is an Agent's writing: it
// is served as the image type its content was checked to be, never as a
// page.

interface PullRequestParams {
  readonly floorId: string;
  readonly pullRequest: string;
}

/** A pull request's number from the address; undefined for anything else. */
export const pullRequestNumber = (value: string): number | undefined =>
  /^[1-9]\d{0,8}$/.test(value) ? Number(value) : undefined;

/** Answers that the Floor, or its pull request, is not there. */
export const sendNoPullRequest = (reply: FastifyReply): FastifyReply => {
  const body: ApiError = {
    error: floorErrorCodes.floorNotFound,
    message: "There is no such pull request on this Floor.",
  };
  return reply.code(404).send(body);
};

/** Sends a screenshot as the image it was checked to be, and as no page. */
export const sendImage = (
  reply: FastifyReply,
  image: { readonly mediaType: string; readonly content: Buffer },
): FastifyReply =>
  reply
    .header("content-type", image.mediaType)
    .header("content-disposition", "inline")
    .header("x-content-type-options", "nosniff")
    .header(
      "content-security-policy",
      "default-src 'none'; img-src 'self'; sandbox",
    )
    .header("cross-origin-resource-policy", "same-origin")
    // Its id is its own, so it never changes; a browser may keep it, and
    // nothing between.
    .header("cache-control", "private, max-age=3600")
    .send(image.content);

export function registerEvidenceRoutes(
  app: FastifyInstance,
  options: {
    readonly evidence: Pick<VisualEvidenceStore, "ofPullRequest" | "image">;
    readonly floors: Pick<FloorStore, "get">;
    readonly github: GitHubApp | undefined;
  },
): void {
  const { evidence, floors, github } = options;

  app.get<{ Params: PullRequestParams }>(
    "/api/floors/:floorId/pull-requests/:pullRequest/evidence",
    { config: { access: "owner" } },
    async (request, reply) => {
      const number = pullRequestNumber(request.params.pullRequest);
      const floor = await floors.get(request.params.floorId);
      if (floor === undefined || number === undefined) {
        return sendNoPullRequest(reply);
      }
      // Its head now, which each screenshot is held against (FR-253). The
      // evidence is shown even while GitHub cannot be asked.
      const pullRequest = await github
        ?.repository(floor.repository)
        .getPullRequest(number)
        .catch((error: unknown) => {
          request.log.warn({ err: error }, "The pull request was not read.");
          return undefined;
        });
      const body: PullRequestEvidence = {
        pullRequest:
          pullRequest === undefined
            ? null
            : {
                number,
                title: pullRequest.title,
                url: pullRequest.htmlUrl,
                open: pullRequest.state === "open" && !pullRequest.merged,
                headSha: pullRequest.head.sha,
              },
        evidence: await evidence.ofPullRequest(floor.id, number),
      };
      return body;
    },
  );

  app.get<{ Params: { readonly floorId: string; readonly imageId: string } }>(
    "/api/floors/:floorId/evidence-images/:imageId",
    { config: { access: "owner" } },
    async (request, reply) => {
      const { floorId, imageId } = request.params;
      const image = await evidence.image(floorId, imageId);
      if (image === undefined) {
        const body: ApiError = {
          error: evidenceErrorCodes.imageNotFound,
          message: "There is no such screenshot on this Floor.",
        };
        return reply.code(404).send(body);
      }
      return sendImage(reply, image);
    },
  );
}
