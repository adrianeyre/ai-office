import {
  localPreviewDomain,
  maxPreviewLimit,
  previewSettingsSchema,
  previewSettingsStateSchema,
  type PreviewSettingsState,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useForm } from "react-hook-form";

import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";

import { useAnchor } from "./anchor.ts";
import { getJson, readApiError, sendJson } from "./api.ts";
import { sessionQuery } from "./session.ts";

// The office's Previews (Seeing the change PRD, FR-260, FR-261; ADR 0025):
// the domain they are served under, which must be a different site from AI
// Office's own, and how many may run at once.

/** `GET /api/office/previews`. */
export const previewsQuery = queryOptions({
  queryKey: ["office", "previews"],
  queryFn: () => getJson("/api/office/previews", previewSettingsStateSchema),
});

interface FormValues {
  domain: string;
  limit: string;
}

const formValues = (settings: PreviewSettingsState): FormValues => ({
  domain: settings.domain ?? "",
  limit: String(settings.limit),
});

function PreviewsForm({ settings }: { settings: PreviewSettingsState }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const [problems, setProblems] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const {
    register,
    handleSubmit,
    reset,
    formState: { isDirty, isSubmitting },
  } = useForm<FormValues>({ defaultValues: formValues(settings) });

  const onSubmit = async (values: FormValues) => {
    setSaved(false);
    const parsed = previewSettingsSchema.safeParse({
      domain: values.domain.trim() === "" ? null : values.domain,
      limit: values.limit.trim() === "" ? undefined : Number(values.limit),
    });
    if (!parsed.success) {
      setProblems(parsed.error.issues.map(({ message }) => message));
      return;
    }
    const response = await sendJson(
      "PUT",
      "/api/office/previews",
      parsed.data,
      session?.csrfToken,
    );
    if (!response.ok) {
      const error = await readApiError(response);
      setProblems(
        error.problems ?? [
          error.message ?? "The Previews' settings were not saved.",
        ],
      );
      return;
    }
    const updated = previewSettingsStateSchema.parse(await response.json());
    setProblems([]);
    setSaved(true);
    reset(formValues(updated));
    queryClient.setQueryData(previewsQuery.queryKey, updated);
  };

  return (
    <form
      noValidate
      aria-label="Previews"
      className="space-y-4"
      onSubmit={(event) => void handleSubmit(onSubmit)(event)}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="previews-domain">Preview domain</Label>
          <Input
            id="previews-domain"
            placeholder="previews.example.net"
            autoCapitalize="none"
            spellCheck={false}
            aria-describedby="previews-domain-hint"
            {...register("domain")}
          />
          <p
            id="previews-domain-hint"
            className="text-xs text-muted-foreground"
          >
            A different site from AI Office&apos;s own address: another
            registered domain, not a subdomain of the same one. Every name under
            it must point here.{" "}
            {settings.effectiveDomain === localPreviewDomain
              ? "Empty, this local install uses *.localhost."
              : "Empty for no Previews."}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="previews-limit">Previews at once</Label>
          <Input
            id="previews-limit"
            type="number"
            inputMode="numeric"
            min={1}
            max={maxPreviewLimit}
            aria-describedby="previews-limit-hint"
            {...register("limit")}
          />
          <p id="previews-limit-hint" className="text-xs text-muted-foreground">
            Not counted in the sandbox limit above.
          </p>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">
        {settings.effectiveDomain === null
          ? "Previews are off."
          : `Previews are served under ${settings.effectiveDomain}.`}
      </p>
      {problems.length > 0 && (
        <div role="alert">
          <ul className="space-y-1 text-sm text-destructive">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}
      {saved && !isDirty && (
        <p role="status" className="text-sm">
          Saved.
        </p>
      )}
      <Button
        pending={isSubmitting}
        type="submit"
        disabled={!isDirty || isSubmitting || session === undefined}
      >
        {isSubmitting ? "Saving…" : "Save Previews"}
      </Button>
    </form>
  );
}

/** The Previews card of General Settings. */
export function PreviewsCard() {
  // Open preview links here when there is no preview domain.
  const anchor = useAnchor<HTMLDivElement>("previews");
  const { data: settings, isError } = useQuery(previewsQuery);
  return (
    <Card ref={anchor} id="previews" className="scroll-mt-4">
      <CardHeader>
        <CardTitle>
          <h2>Previews</h2>
        </CardTitle>
        <CardDescription>
          Open preview runs a pull request&apos;s branch in a container of its
          own, for you to use in your browser. Its code is an Agent&apos;s, not
          yet merged, so it is served on a domain that shares nothing with AI
          Office. Each Floor&apos;s Start command and Port are in its settings.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isError && (
          <p role="alert" className="text-sm text-destructive">
            The Previews&apos; settings could not be loaded.
          </p>
        )}
        {settings !== undefined && <PreviewsForm settings={settings} />}
      </CardContent>
    </Card>
  );
}
