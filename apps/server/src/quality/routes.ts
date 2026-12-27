import type {
  ExplorationStore,
  FloorStore,
  LookBack,
  QualityStore,
} from "@ai-office/orchestrator";
import {
  floorErrorCodes,
  type ApiError,
  type BudgetOverview,
  type PastRisks,
  type PullRequestQuality,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import { pullRequestNumber, sendNoPullRequest } from "../evidence/routes.ts";

// What AI Office measured of each pull request (Test Strength PRD, FR-424;
// Risk Score PRD, FR-434; Regression Budgets PRD, FR-509; Exploratory QA
// PRD, FR-530), and what a Floor's settings show beside them. Only the
// Owner, signed in, is given any of it.

export interface QualityRouteOptions {
  readonly floors: Pick<FloorStore, "get">;
  readonly quality: Pick<
    QualityStore,
    "risk" | "testStrengthOf" | "budgetsOf" | "speedMeasured"
  >;
  readonly explorations: Pick<ExplorationStore, "latest">;
  /**
   * Scores again those of a Floor's waiting pull requests whose head has
   * changed (FR-425): asked as the Owner looks at one, as no webhook may
   * have said so.
   */
  readonly rescore?: ((floorId: string) => Promise<void>) | undefined;
  /** How merged pull requests would have scored; none without GitHub. */
  readonly lookBack?: LookBack | undefined;
}

interface PullRequestParams {
  readonly floorId: string;
  readonly pullRequest: string;
}

const sendNoFloor = (reply: FastifyReply): FastifyReply => {
  const body: ApiError = {
    error: floorErrorCodes.floorNotFound,
    message: "There is no such Floor.",
  };
  return reply.code(404).send(body);
};

export function registerQualityRoutes(
  app: FastifyInstance,
  options: QualityRouteOptions,
): void {
  const { floors, quality, explorations } = options;

  app.get<{ Params: PullRequestParams }>(
    "/api/floors/:floorId/pull-requests/:pullRequest/quality",
    { config: { access: "owner" } },
    async (request, reply) => {
      const number = pullRequestNumber(request.params.pullRequest);
      const floor = await floors.get(request.params.floorId);
      if (floor === undefined || number === undefined) {
        return sendNoPullRequest(reply);
      }
      const [risk, testStrength, budgets, exploration] = await Promise.all([
        quality.risk(floor.id, number),
        quality.testStrengthOf(floor.id, number),
        quality.budgetsOf(floor.id, number),
        explorations.latest(floor.id, number),
      ]);
      void options.rescore?.(floor.id).catch((error: unknown) => {
        request.log.warn({ err: error }, "A pull request was not rescored.");
      });
      const body: PullRequestQuality = {
        risk: risk ?? null,
        testStrength,
        budgets,
        exploration: exploration ?? null,
      };
      return body;
    },
  );

  app.get<{ Params: { readonly floorId: string } }>(
    "/api/floors/:floorId/past-risk-scores",
    { config: { access: "owner" } },
    async (request, reply) => {
      const floor = await floors.get(request.params.floorId);
      if (floor === undefined) {
        return sendNoFloor(reply);
      }
      if (options.lookBack === undefined) {
        const body: ApiError = {
          error: floorErrorCodes.githubNotConfigured,
          message: "The GitHub App is not set up yet.",
        };
        return reply.code(503).send(body);
      }
      try {
        const body: PastRisks = await options.lookBack.pastRisks(floor);
        return body;
      } catch (error) {
        request.log.warn({ err: error }, "The look back could not be read.");
        const body: ApiError = {
          error: floorErrorCodes.githubUnavailable,
          message: "The merged pull requests could not be read from GitHub.",
        };
        return reply.code(502).send(body);
      }
    },
  );

  app.get<{ Params: { readonly floorId: string } }>(
    "/api/floors/:floorId/regression-budgets",
    { config: { access: "owner" } },
    async (request, reply) => {
      const floor = await floors.get(request.params.floorId);
      if (floor === undefined) {
        return sendNoFloor(reply);
      }
      const body: BudgetOverview = {
        speedMeasured: await quality.speedMeasured(floor.id),
      };
      return body;
    },
  );
}
