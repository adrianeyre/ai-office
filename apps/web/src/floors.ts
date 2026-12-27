import {
  agentListSchema,
  floorListSchema,
  floorSchema,
  floorTemplateListSchema,
  installedRepositoryListSchema,
  installedRepositorySchema,
  unusedAgentListSchema,
} from "@ai-office/shared";
import {
  subjectOf,
  type EventType,
  type OfficeEvent,
} from "@ai-office/events/schema";
import {
  queryOptions,
  useQuery,
  type QueryClient,
} from "@tanstack/react-query";

import { getJson } from "./api.ts";

// The Floors and the repositories they come from (PRD §6.2), as queries.

/** The Floors in use (`GET /api/floors`). */
export const floorsQuery = queryOptions({
  queryKey: ["floors"],
  queryFn: async () => (await getJson("/api/floors", floorListSchema)).floors,
});

/**
 * Each Floor's name as the Owner chose it, by its id (FR-7): what the app
 * shows for a Floor wherever it names one. The id stands in while the
 * Floors load, and for a Floor no longer in use.
 */
export function useFloorNames(): (floorId: string) => string {
  const { data: floors } = useQuery(floorsQuery);
  return (floorId) => floors?.find(({ id }) => id === floorId)?.name ?? floorId;
}

/** The office-wide events after which the Floors in use are read again. */
export const floorChangeEventTypes: readonly EventType[] = [
  "floor.created",
  "floor.archived",
  "floor.renamed",
];

/**
 * Reads the Floors in use again, and one Floor, when `event` changes them:
 * a Floor added, archived or renamed, or its settings changed, such as its
 * name (FR-7). Open pages show a renamed Floor's name at once.
 */
export function refreshFloorsOn(event: OfficeEvent, client: QueryClient): void {
  const changed =
    floorChangeEventTypes.includes(event.type) ||
    (event.type === "config.changed" && event.scope === "floor");
  const { floorId } = subjectOf(event);
  if (!changed || floorId === null) {
    return;
  }
  void client.invalidateQueries({
    queryKey: floorsQuery.queryKey,
    exact: true,
  });
  void client.invalidateQueries({
    queryKey: floorQuery(floorId).queryKey,
    exact: true,
  });
}

/**
 * The Agents nothing uses any more: a removed Floor's, and those removed
 * from a Floor in use (`GET /api/unused-agents`).
 */
export const unusedAgentsQuery = queryOptions({
  queryKey: ["unused-agents"],
  queryFn: async () =>
    (await getJson("/api/unused-agents", unusedAgentListSchema)).agents,
});

/** One Floor, archived or not (`GET /api/floors/:floorId`). */
export const floorQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId],
    queryFn: () =>
      getJson(`/api/floors/${encodeURIComponent(floorId)}`, floorSchema),
  });

const repositoriesKey = ["github", "repositories"] as const;

/**
 * The repositories GitHub gave when it was last asked for them all
 * (`GET /api/github/repositories/saved`): shown at once, while
 * `installedRepositoriesQuery` asks it again. None before the first time.
 */
export const savedRepositoriesQuery = queryOptions({
  queryKey: [...repositoriesKey, "saved"],
  queryFn: async () =>
    (
      await getJson(
        "/api/github/repositories/saved",
        installedRepositoryListSchema,
      )
    ).repositories,
});

/**
 * The repositories the App is installed on, asked of GitHub
 * (`GET /api/github/repositories`), which takes a while when there are
 * hundreds. The answer takes the place of those saved, so new ones appear
 * and those gone, or no longer reached, go.
 */
export const installedRepositoriesQuery = queryOptions({
  queryKey: [...repositoriesKey, "installed"],
  queryFn: async ({ client }) => {
    try {
      const { repositories } = await getJson(
        "/api/github/repositories",
        installedRepositoryListSchema,
      );
      // One still being read is older than this.
      await client.cancelQueries(savedRepositoriesQuery);
      client.setQueryData(savedRepositoriesQuery.queryKey, repositories);
      return repositories;
    } catch (error) {
      // With no GitHub connection left, none is saved any more.
      void client.invalidateQueries(savedRepositoriesQuery);
      throw error;
    }
  },
  // A GitHub that is not configured or not reachable is said at once.
  retry: false,
});

/**
 * The repository `owner/name`, asked of GitHub on its own
 * (`GET /api/github/repositories/:owner/:name`): found by a name typed in
 * full without waiting for every repository to be listed.
 */
export const installedRepositoryQuery = (fullName: string) =>
  queryOptions({
    queryKey: [...repositoriesKey, "named", fullName],
    queryFn: () =>
      getJson(
        `/api/github/repositories/${fullName.split("/").map(encodeURIComponent).join("/")}`,
        installedRepositorySchema,
      ),
    // Not installed, or GitHub not reachable, is said at once.
    retry: false,
  });

/** Asks GitHub for the repositories again: what it is reached through changed. */
export const refreshRepositories = (client: QueryClient): Promise<void> =>
  client.invalidateQueries({ queryKey: repositoriesKey });

/**
 * Reads again which repositories are Floors, once one is added or
 * archived. GitHub's list is the same, so it is not asked for it again.
 */
export const refreshRepositoryFloors = (client: QueryClient): Promise<void> =>
  client.invalidateQueries({
    queryKey: repositoriesKey,
    predicate: ({ queryKey }) =>
      queryKey[2] !== installedRepositoriesQuery.queryKey[2],
  });

/** The Floor Templates a Floor is added from (`GET /api/floor-templates`). */
export const floorTemplatesQuery = queryOptions({
  queryKey: ["floor-templates"],
  queryFn: () => getJson("/api/floor-templates", floorTemplateListSchema),
  // They are loaded once, as AI Office starts.
  staleTime: Infinity,
});

/** A Floor's Agents (`GET /api/floors/:floorId/agents`). */
export const agentsQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "agents"],
    queryFn: async () =>
      (
        await getJson(
          `/api/floors/${encodeURIComponent(floorId)}/agents`,
          agentListSchema,
        )
      ).agents,
  });
