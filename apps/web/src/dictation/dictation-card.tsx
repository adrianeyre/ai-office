import {
  dictationSchema,
  dictationSettingsSchema,
  paidFeaturesPath,
  suggestedDictationModels,
  type Dictation,
} from "@ai-office/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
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

import { readApiError, sendJson } from "../api.ts";
import { AppLink } from "../app-link.tsx";
import { paidFeaturesQuery } from "../paid-features-card.tsx";
import { sessionQuery } from "../session.ts";
import { dictationQuery } from "./dictation.tsx";
import { microphoneProblem } from "./recorder.ts";

// Dictation's settings (its PRD, FR-744, FR-745): the Model that turns what
// the Owner says into text, and whatever keeps the microphone from showing,
// in this browser too.

function DictationForm({ dictation }: { dictation: Dictation }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const [problems, setProblems] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const {
    register,
    handleSubmit,
    reset,
    formState: { isDirty, isSubmitting },
  } = useForm({ defaultValues: { model: dictation.model ?? "" } });

  const onSubmit = async (values: { model: string }) => {
    setSaved(false);
    const model = values.model.trim();
    const parsed = dictationSettingsSchema.safeParse({
      model: model === "" ? null : model,
    });
    if (!parsed.success) {
      setProblems(parsed.error.issues.map(({ message }) => message));
      return;
    }
    const response = await sendJson(
      "PUT",
      "/api/office/dictation",
      parsed.data,
      session?.csrfToken,
    );
    if (!response.ok) {
      const error = await readApiError(response);
      setProblems(
        error.problems ?? [error.message ?? "The Model was not saved."],
      );
      return;
    }
    const updated = dictationSchema.parse(await response.json());
    setProblems([]);
    setSaved(true);
    reset({ model: updated.model ?? "" });
    queryClient.setQueryData(dictationQuery.queryKey, updated);
    // What Dictation needs before it can be turned on.
    void queryClient.invalidateQueries(paidFeaturesQuery);
  };

  const missing = [
    ...dictation.problems,
    ...[microphoneProblem()].filter((problem) => problem !== undefined),
  ];
  return (
    <div className="space-y-4">
      {missing.length === 0 ? (
        <p className="text-sm">
          Ready. The microphone is beside the box you write to a Manager in, and
          beside each answer to a Grilling Session or an Open Decision.
        </p>
      ) : (
        <div className="space-y-1 text-sm">
          <p id="dictation-missing" className="font-medium">
            The microphone is hidden until:
          </p>
          <ul
            aria-labelledby="dictation-missing"
            className="list-disc space-y-1 pl-5"
          >
            {missing.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}
      <form
        noValidate
        aria-label="Dictation"
        className="space-y-4"
        onSubmit={(event) => void handleSubmit(onSubmit)(event)}
      >
        <div className="space-y-2">
          <Label htmlFor="dictation-model">Dictation Model</Label>
          <Input
            id="dictation-model"
            list="dictation-models"
            autoComplete="off"
            spellCheck={false}
            aria-describedby="dictation-model-hint"
            {...register("model")}
          />
          <datalist id="dictation-models">
            {suggestedDictationModels.map(({ model, from }) => (
              <option key={model} value={model}>
                {from}
              </option>
            ))}
          </datalist>
          <p
            id="dictation-model-hint"
            className="text-xs text-muted-foreground"
          >
            A Model that turns speech into text, as its AI Provider names it,
            from an AI Account of yours. Suggestions show as you type. Leave it
            empty for none.
          </p>
        </div>
        {problems.length > 0 && (
          <ul role="alert" className="space-y-1 text-sm text-destructive">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        )}
        {saved && !isDirty && (
          <p role="status" className="text-sm">
            Saved. It applies at once.
          </p>
        )}
        <Button
          pending={isSubmitting}
          type="submit"
          disabled={!isDirty || isSubmitting || session === undefined}
        >
          {isSubmitting ? "Saving…" : "Save Dictation Model"}
        </Button>
      </form>
      <p className="text-sm">
        <AppLink href={paidFeaturesPath}>
          Turn Dictation on or off, and set its monthly limit
        </AppLink>
      </p>
    </div>
  );
}

export function DictationCard() {
  const { data: dictation, isError } = useQuery(dictationQuery);
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Dictation</h2>
        </CardTitle>
        <CardDescription>
          A microphone beside the boxes you write in: say it, and your words go
          in the box for you to read and send. The recording is sent to the
          Model&apos;s AI Provider and to nowhere else, and AI Office keeps
          neither it nor its text.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isError && (
          <p role="alert" className="text-sm text-destructive">
            The Dictation settings could not be loaded.
          </p>
        )}
        {dictation !== undefined && <DictationForm dictation={dictation} />}
      </CardContent>
    </Card>
  );
}
