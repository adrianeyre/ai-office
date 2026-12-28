import {
  toolSearchLabel,
  toolSearchSettingsSchema,
  type ToolSearchSettings,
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

/** Whether tools are looked up (`GET /api/office/tool-search`). */
export const toolSearchQuery = queryOptions({
  queryKey: ["office", "tool-search"],
  queryFn: () => getJson("/api/office/tool-search", toolSearchSettingsSchema),
});

/**
 * Tool search (Tool search PRD, FR-774): one office-wide switch, on until
 * the Owner turns it off, saved as it is ticked.
 */
export function ToolSearchCard() {
  const queryClient = useQueryClient();
  const { data: settings, isError } = useQuery(toolSearchQuery);
  const { data: session } = useQuery(sessionQuery);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [saved, setSaved] = useState(false);

  const save = async (next: ToolSearchSettings) => {
    setSaving(true);
    setSaved(false);
    setProblem(undefined);
    const response = await sendJson(
      "PUT",
      "/api/office/tool-search",
      next,
      session?.csrfToken,
    );
    setSaving(false);
    if (!response.ok) {
      setProblem(
        (await readApiError(response)).message ?? "Tool search was not saved.",
      );
      return;
    }
    queryClient.setQueryData(
      toolSearchQuery.queryKey,
      toolSearchSettingsSchema.parse(await response.json()),
    );
    setSaved(true);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Tool search</h2>
        </CardTitle>
        <CardDescription>
          Every Model call describes every MCP tool an Agent may use, which
          costs tokens and leaves it less room to work. Where those take a tenth
          or more of its Model&apos;s context window, the Agent looks up the
          ones it needs instead. It may use the same tools either way.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {isError && (
          <p role="alert" className="text-sm text-destructive">
            Tool search could not be loaded.
          </p>
        )}
        {settings !== undefined && (
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={settings.lookUpTools}
              disabled={saving || session === undefined}
              aria-describedby="tool-search-hint"
              onChange={(event) =>
                void save({ lookUpTools: event.target.checked })
              }
            />
            <span>
              <span className="font-medium">{toolSearchLabel}</span>
              <span
                id="tool-search-hint"
                className="block text-muted-foreground"
              >
                Off, every tool is described with every Model call, from each
                Agent&apos;s next session.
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
