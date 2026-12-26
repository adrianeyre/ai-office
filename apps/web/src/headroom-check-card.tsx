import {
  estimateDays,
  estimateIssues,
  headroomSettingsSchema,
  type HeadroomSettings,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";

import { getJson, readApiError, sendJson } from "./api.ts";
import { sessionQuery } from "./session.ts";

/** Whether the Headroom Check is on (`GET /api/office/headroom-check`). */
export const headroomCheckQuery = queryOptions({
  queryKey: ["office", "headroom-check"],
  queryFn: () => getJson("/api/office/headroom-check", headroomSettingsSchema),
});

/**
 * The Headroom Check (Capacity and forecasts PRD, FR-231 to FR-235): one
 * office-wide switch, on until the Owner turns it off, saved as it is
 * ticked.
 */
export function HeadroomCheckCard() {
  const queryClient = useQueryClient();
  const { data: settings, isError } = useQuery(headroomCheckQuery);
  const { data: session } = useQuery(sessionQuery);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [saved, setSaved] = useState(false);

  const save = async (next: HeadroomSettings) => {
    setSaving(true);
    setSaved(false);
    setProblem(undefined);
    const response = await sendJson(
      "PUT",
      "/api/office/headroom-check",
      next,
      session?.csrfToken,
    );
    setSaving(false);
    if (!response.ok) {
      setProblem(
        (await readApiError(response)).message ??
          "The Headroom Check was not saved.",
      );
      return;
    }
    queryClient.setQueryData(
      headroomCheckQuery.queryKey,
      headroomSettingsSchema.parse(await response.json()),
    );
    setSaved(true);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Headroom Check</h2>
        </CardTitle>
        <CardDescription>
          Before an issue&apos;s first work starts, AI Office checks that the
          tokens it may need fit what is left of its Agents&apos; Token Caps,
          and that an AI Account can serve it. An issue without room waits, and
          others go ahead. What it may need is what 80% of finished issues of
          its Size used in the last {estimateDays} days, once there are{" "}
          {estimateIssues} of them.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {isError && (
          <p role="alert" className="text-sm text-destructive">
            The Headroom Check could not be loaded.
          </p>
        )}
        {settings !== undefined && (
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={settings.headroomCheck}
              disabled={saving || session === undefined}
              aria-describedby="headroom-check-hint"
              onChange={(event) =>
                void save({ headroomCheck: event.target.checked })
              }
            />
            <span>
              <span className="font-medium">
                Start an issue only when there is room for it
              </span>
              <span
                id="headroom-check-hint"
                className="block text-muted-foreground"
              >
                Off, work starts whatever is left, and pauses when a Token Cap
                is reached.
              </span>
            </span>
          </label>
        )}
        {problem !== undefined && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        {saved && (
          <p role="status" className="text-sm">
            Saved.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
