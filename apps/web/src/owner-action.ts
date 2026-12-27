import { floorSchema, type Floor } from "@ai-office/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { readApiError, sendDelete, sendJson } from "./api.ts";
import { floorQuery, floorsQuery } from "./floors.ts";
import { sessionQuery } from "./session.ts";

/** One thing at a time the Owner asks for, and why the last was refused. */
export function useOwnerAction() {
  const { data: session } = useQuery(sessionQuery);
  /** What is being asked for: the name it was given; undefined for nothing. */
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<string>();
  return {
    busy,
    problem,
    /** Whether the Owner's session is known, so it can be asked for. */
    ready: session !== undefined,
    /** Does `work`, saying what went wrong; whether it worked. */
    run: async (name: string, work: () => Promise<void>): Promise<boolean> => {
      setBusy(name);
      setProblem(undefined);
      try {
        await work();
        return true;
      } catch (error) {
        setProblem(error instanceof Error ? error.message : String(error));
        return false;
      } finally {
        setBusy(undefined);
      }
    },
    /** Asks the API, and gives its answer; throws what it says is wrong. */
    send: async (
      method: "POST" | "PUT" | "PATCH" | "DELETE",
      url: string,
      body?: unknown,
    ): Promise<unknown> => {
      const response = await (method === "DELETE"
        ? sendDelete(url, session?.csrfToken)
        : sendJson(method, url, body, session?.csrfToken));
      if (!response.ok) {
        const { problems, message } = await readApiError(response);
        throw new Error(
          problems?.join(" ") ?? message ?? "It could not be done.",
        );
      }
      return response.status === 204 ? undefined : response.json();
    },
  };
}

/** `useOwnerAction`, which can also save some of a Floor's settings. */
export function useFloorAction(floorId: string) {
  const queryClient = useQueryClient();
  const action = useOwnerAction();
  return {
    ...action,
    save: async (changes: Partial<Floor>): Promise<void> => {
      const saved = floorSchema.parse(
        await action.send(
          "PATCH",
          `/api/floors/${encodeURIComponent(floorId)}`,
          changes,
        ),
      );
      queryClient.setQueryData(floorQuery(floorId).queryKey, saved);
      await queryClient.invalidateQueries(floorsQuery);
    },
  };
}
