import type { EventBus } from "@ai-office/events";
import {
  floorErrorCodes,
  issueSizes,
  modelRecommendationErrorCodes,
  setupFor,
  type ApproveRecommendation,
  type IssueSize,
  type ModelRecommendation,
  type ModelRecommendations,
} from "@ai-office/shared";

import type { Agents } from "../agents/agents.ts";
import {
  workingAgent,
  type AiProviderAvailability,
} from "../agents/any-ai-provider.ts";
import type { AgentRecord, AgentStore } from "../agents/store.ts";
import { FloorError } from "../floors/errors.ts";
import type { FloorStore } from "../floors/store.ts";
import type { ScorecardEntry, ScorecardStore } from "../scorecard/store.ts";
import {
  advise,
  emptyTally,
  recordOf,
  talliesOf,
  type Choice,
  type Estimate,
} from "./advise.ts";

// Model Recommendations (their own PRD): worked out from the Scorecard each
// time they are read, so nothing is stored, and what the Owner approves is
// what the figures say at that moment (FR-612). Approving gives the Agent
// that Model for one Size, as a settings change that can be Put back.

export class ModelRecommendationError extends Error {
  readonly code: (typeof modelRecommendationErrorCodes)[keyof typeof modelRecommendationErrorCodes];
  constructor(message: string) {
    super(message);
    this.name = "ModelRecommendationError";
    this.code = modelRecommendationErrorCodes.noLongerHolds;
  }
}

export interface ModelRecommendationsService {
  list(floorId: string): Promise<ModelRecommendations>;
  /** Gives the Agent the Model for that Size, if it is still recommended. */
  approve(
    floorId: string,
    approved: ApproveRecommendation,
  ): Promise<ModelRecommendations>;
}

export interface ModelRecommendationsOptions {
  readonly floors: Pick<FloorStore, "get">;
  /** The Agents as they are stored. */
  readonly agents: Pick<AgentStore, "list">;
  /** Changes the live Agent, as Agent Settings does. */
  readonly update: Agents["update"];
  /** What an Agent on any AI Provider is given, and the default Models. */
  readonly availability: () => Promise<AiProviderAvailability>;
  readonly scorecards: Pick<ScorecardStore, "list">;
  readonly choices: () => Promise<readonly Choice[]>;
  readonly estimate: Estimate;
  readonly events: Pick<EventBus, "publish">;
  readonly now?: () => Date;
}

export function createModelRecommendations(
  options: ModelRecommendationsOptions,
): ModelRecommendationsService {
  const now = options.now ?? (() => new Date());

  const floorOf = async (floorId: string, inUse = false): Promise<void> => {
    const floor = await options.floors.get(floorId);
    if (floor === undefined) {
      throw new FloorError(
        floorErrorCodes.floorNotFound,
        `There is no Floor "${floorId}".`,
      );
    }
    if (inUse && floor.archivedAt !== null) {
      throw new FloorError(
        floorErrorCodes.floorArchived,
        `The Floor "${floor.name}" is archived.`,
      );
    }
  };

  const work = async (floorId: string): Promise<ModelRecommendation[]> => {
    const [team, entries, choices, availability] = await Promise.all([
      options.agents.list(floorId),
      // All the Scorecard keeps, to the end of this millisecond.
      options.scorecards.list(new Date(0), new Date(now().getTime() + 1)),
      options.choices(),
      options.availability(),
    ]);
    const own = entries.filter((entry) => entry.floorId === floorId);
    const of = (agent: AgentRecord, size: IssueSize): ScorecardEntry[] =>
      own.filter(
        (entry) =>
          entry.role === agent.role &&
          entry.stage === agent.stage &&
          entry.size === size,
      );
    return team
      .filter(({ leavingAt }) => leavingAt === null)
      .flatMap((agent) => {
        const { stage } = agent;
        if (stage === null) {
          return [];
        }
        const working = workingAgent(agent, availability, now());
        return issueSizes
          .filter((size) => agent.sizes.includes(size))
          .flatMap((size): ModelRecommendation[] => {
            const setup = setupFor(agent.setups, size);
            const aiProvider = setup?.aiProvider ?? working.aiProvider;
            const model =
              setup?.model ??
              working.modelOverride ??
              availability.defaults[aiProvider];
            if (model == null) {
              // It cannot work until the Owner gives it a Model.
              return [];
            }
            const tallies = talliesOf(of(agent, size), options.estimate);
            const today =
              tallies.find((tally) => tally.model === model) ??
              emptyTally(model);
            const others = tallies.filter((tally) => tally.model !== model);
            return [
              {
                agentId: agent.id,
                agentName: agent.name,
                stage,
                size,
                today: recordOf(today),
                others: others.map(recordOf),
                advice: advise({
                  today,
                  others,
                  choices,
                  aiProvider,
                  canTry: agent.role === "coder",
                  estimate: options.estimate,
                }),
              },
            ];
          });
      });
  };

  return {
    async list(floorId) {
      await floorOf(floorId);
      return { recommendations: await work(floorId) };
    },

    async approve(floorId, { agentId, size, model }) {
      await floorOf(floorId, true);
      const found = (await work(floorId)).find(
        (each) => each.agentId === agentId && each.size === size,
      );
      const agent = (await options.agents.list(floorId)).find(
        ({ id }) => id === agentId,
      );
      if (
        agent === undefined ||
        found?.advice.kind !== "change" ||
        found.advice.record.model !== model
      ) {
        throw new ModelRecommendationError(
          "The figures have changed, and no longer support this Model. Nothing was changed.",
        );
      }
      const { advice } = found;
      await options.update(floorId, agentId, {
        setups: {
          ...agent.setups,
          // The Model alone: any instructions of that Size's own stay.
          [size]: {
            ...agent.setups?.[size],
            aiProvider: advice.aiProvider,
            model,
          },
        },
      });
      await options.events.publish({
        type: "model_recommendation.approved",
        version: 1,
        floorId,
        agentId,
        size,
        from: found.today.model,
        to: model,
        points: advice.points,
        percentCheaper: advice.percentCheaper,
      });
      return { recommendations: await work(floorId) };
    },
  };
}
