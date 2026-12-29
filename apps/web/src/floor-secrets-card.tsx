import {
  floorSecretCreateSchema,
  floorSecretListSchema,
  floorSecretSchema,
  floorSecretStageNames,
  floorSecretStages,
  floorSecretUpdateSchema,
  floorSecretWarning,
  type Floor,
  type FloorSecret,
  type FloorSecretStage,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Plus, Trash2 } from "lucide-react";
import { useState, type SyntheticEvent } from "react";

import { Badge } from "@/components/ui/badge.tsx";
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

import { getJson, postJson, sendDelete, sendJson } from "./api.ts";
import { Problems, problemsOf } from "./gateway-keys-card.tsx";
import { sessionQuery } from "./session.ts";

// A Floor's Secrets in its admin (Steering work in flight PRD, FR-190 to
// FR-192; ADR 0023): named values the Floor's work and QA sandboxes get in
// their environment, such as a test database's address. Only the Owner
// adds, changes and deletes them here. A value is never shown again once
// saved: the card lists names and Stages. It warns that the Floor's Models
// see the values, and says a secret's host must still be allowed.

const secretsUrl = (floorId: string): string =>
  `/api/floors/${encodeURIComponent(floorId)}/secrets`;

/** `GET /api/floors/:floorId/secrets`. */
export const floorSecretsQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "secrets"],
    queryFn: async () =>
      (await getJson(secretsUrl(floorId), floorSecretListSchema)).secrets,
  });

/** What a Stage's secrets are given to. */
const recipientText = (stage: FloorSecretStage): string =>
  stage === "preview"
    ? "Previews"
    : `${floorSecretStageNames[stage]} sandboxes`;

/** Which Stages a secret is ticked for, as the card says it. */
const stagesText = (stages: readonly FloorSecretStage[]): string => {
  const sandboxes = stages.filter((stage) => stage !== "preview");
  return [
    ...(sandboxes.length === 0
      ? []
      : [
          `${sandboxes.map((stage) => floorSecretStageNames[stage]).join(" and ")} sandboxes`,
        ]),
    ...(stages.includes("preview") ? ["Previews"] : []),
  ].join(", and ");
};

/** A checkbox for each Stage. */
function StageBoxes({
  idPrefix,
  label,
  stages,
  disabled,
  onChange,
}: {
  idPrefix: string;
  label: (stage: FloorSecretStage) => string;
  stages: readonly FloorSecretStage[];
  disabled: boolean;
  onChange: (stages: FloorSecretStage[]) => void;
}) {
  return (
    <div className="flex flex-wrap gap-4">
      {floorSecretStages.map((stage) => (
        <label
          key={stage}
          htmlFor={`${idPrefix}-${stage}`}
          className="flex items-center gap-2 text-sm"
        >
          <input
            id={`${idPrefix}-${stage}`}
            type="checkbox"
            aria-label={label(stage)}
            checked={stages.includes(stage)}
            disabled={disabled}
            onChange={(event) => {
              onChange(
                floorSecretStages.filter((each) =>
                  each === stage ? event.target.checked : stages.includes(each),
                ),
              );
            }}
            className="size-4"
          />
          {recipientText(stage)}
        </label>
      ))}
    </div>
  );
}

/** One secret: its Stages to re-tick, a new value, and Delete. */
function SecretRow({
  floorId,
  secret,
  archived,
  csrfToken,
  onChanged,
}: {
  floorId: string;
  secret: FloorSecret;
  archived: boolean;
  csrfToken: string | undefined;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [replacing, setReplacing] = useState(false);
  const [value, setValue] = useState("");
  const [confirming, setConfirming] = useState(false);
  const url = `${secretsUrl(floorId)}/${encodeURIComponent(secret.name)}`;

  const change = async (update: unknown, failed: string): Promise<boolean> => {
    const parsed = floorSecretUpdateSchema.safeParse(update);
    if (!parsed.success) {
      setProblems(parsed.error.issues.map(({ message }) => message));
      return false;
    }
    setBusy(true);
    const response = await sendJson("PATCH", url, parsed.data, csrfToken);
    setBusy(false);
    if (!response.ok) {
      setProblems(await problemsOf(response, failed));
      return false;
    }
    floorSecretSchema.parse(await response.json());
    setProblems([]);
    await onChanged();
    return true;
  };

  const replace = async (event: SyntheticEvent) => {
    event.preventDefault();
    if (
      await change({ value }, `${secret.name} was not given its new value.`)
    ) {
      setValue("");
      setReplacing(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    const response = await sendDelete(url, csrfToken);
    if (response.ok) {
      await onChanged();
    } else {
      setProblems(
        await problemsOf(response, `${secret.name} was not deleted.`),
      );
      setBusy(false);
    }
  };

  const locked = busy || csrfToken === undefined;
  return (
    <li aria-label={secret.name} className="item-row-flush space-y-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5 text-sm">
          <p className="flex flex-wrap items-center gap-2 font-mono font-medium">
            {secret.name}
            {secret.stages.map((stage) => (
              <Badge
                key={stage}
                tone={
                  ({ work: "indigo", qa: "violet", preview: "info" } as const)[
                    stage
                  ]
                }
              >
                {floorSecretStageNames[stage]}
              </Badge>
            ))}
          </p>
          <p className="text-muted-foreground">
            Given to {stagesText(secret.stages)} · Changed{" "}
            {new Date(secret.updatedAt).toLocaleString()}
          </p>
        </div>
        {!confirming && (
          <div className="flex gap-2">
            {!archived && (
              <Button
                size="sm"
                variant="outline"
                aria-label={`Replace ${secret.name}'s value`}
                onClick={() => {
                  setReplacing(!replacing);
                }}
              >
                <KeyRound aria-hidden />
                Replace value
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              aria-label={`Delete ${secret.name}`}
              onClick={() => {
                setConfirming(true);
              }}
            >
              <Trash2 aria-hidden />
              Delete
            </Button>
          </div>
        )}
      </div>
      {!archived && (
        <StageBoxes
          idPrefix={`floor-secret-${secret.name}`}
          label={(stage) => `${secret.name} for ${recipientText(stage)}`}
          stages={secret.stages}
          disabled={locked}
          onChange={(stages) =>
            void change({ stages }, `${secret.name}'s Stages were not changed.`)
          }
        />
      )}
      {replacing && !archived && (
        <form
          noValidate
          aria-label={`Replace ${secret.name}'s value`}
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => void replace(event)}
        >
          <div className="min-w-64 flex-1 space-y-2">
            <Label htmlFor={`floor-secret-${secret.name}-value`}>
              New value
            </Label>
            <Input
              id={`floor-secret-${secret.name}-value`}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={value}
              onChange={(event) => {
                setValue(event.target.value);
              }}
            />
          </div>
          <Button type="submit" size="sm" disabled={locked}>
            Save new value
          </Button>
        </form>
      )}
      {confirming && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="w-full text-sm font-medium">
            Delete {secret.name}? Sandboxes started from now on do not get it.
          </p>
          <Button
            size="sm"
            variant="destructive"
            disabled={locked}
            onClick={() => void remove()}
          >
            Yes, delete {secret.name}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setConfirming(false);
            }}
          >
            Cancel
          </Button>
        </div>
      )}
      <Problems problems={problems} />
    </li>
  );
}

/** Adds a secret: its name, its value and the Stages that get it. */
function AddSecretForm({
  floorId,
  csrfToken,
  onAdded,
}: {
  floorId: string;
  csrfToken: string | undefined;
  onAdded: () => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [stages, setStages] = useState<FloorSecretStage[]>(["work", "qa"]);
  const [problems, setProblems] = useState<string[]>([]);
  const [added, setAdded] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  const submit = async (event: SyntheticEvent) => {
    event.preventDefault();
    setAdded(undefined);
    const parsed = floorSecretCreateSchema.safeParse({ name, value, stages });
    if (!parsed.success) {
      setProblems(parsed.error.issues.map(({ message }) => message));
      return;
    }
    setSubmitting(true);
    const response = await postJson(
      secretsUrl(floorId),
      parsed.data,
      csrfToken,
    );
    setSubmitting(false);
    if (!response.ok) {
      setProblems(await problemsOf(response, "The secret was not added."));
      return;
    }
    const secret = floorSecretSchema.parse(await response.json());
    setProblems([]);
    setName("");
    setValue("");
    setStages(["work", "qa"]);
    setAdded(secret.name);
    await onAdded();
  };

  return (
    <form
      noValidate
      aria-label="Add a secret"
      className="space-y-3"
      onSubmit={(event) => void submit(event)}
    >
      <h3 className="text-sm font-medium">Add a secret</h3>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="floor-secret-name">Name</Label>
          <Input
            id="floor-secret-name"
            autoComplete="off"
            spellCheck={false}
            placeholder="TEST_DATABASE_URL"
            aria-describedby="floor-secret-name-hint"
            className="font-mono"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
          <p
            id="floor-secret-name-hint"
            className="text-xs text-muted-foreground"
          >
            As an environment variable: capital letters, digits and underscores.
            Not one AI Office sets itself, such as GH_TOKEN.
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="floor-secret-value">Value</Label>
          <Input
            id="floor-secret-value"
            type="password"
            autoComplete="off"
            spellCheck={false}
            aria-describedby="floor-secret-value-hint"
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
            }}
          />
          <p
            id="floor-secret-value-hint"
            className="text-xs text-muted-foreground"
          >
            Kept encrypted and never shown again.
          </p>
        </div>
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Given to</legend>
        <StageBoxes
          idPrefix="floor-secret-new"
          label={(stage) => `New secret for ${recipientText(stage)}`}
          stages={stages}
          disabled={submitting}
          onChange={setStages}
        />
      </fieldset>
      <Problems problems={problems} />
      {added !== undefined && (
        <p role="status" className="text-sm">
          Added {added}.
        </p>
      )}
      <Button
        pending={submitting}
        type="submit"
        disabled={submitting || csrfToken === undefined}
      >
        <Plus aria-hidden />
        {submitting ? "Adding…" : "Add secret"}
      </Button>
    </form>
  );
}

/**
 * The Secrets card of a Floor's admin: its Floor Secrets, by name and
 * Stages, with a form to add one, and on each a new value, its Stages and
 * Delete. An archived Floor's can only be deleted.
 */
export function FloorSecretsCard({ floor }: { floor: Floor }) {
  const queryClient = useQueryClient();
  const query = floorSecretsQuery(floor.id);
  const secrets = useQuery(query);
  const { data: session } = useQuery(sessionQuery);
  const archived = floor.archivedAt !== null;
  const refresh = () => queryClient.invalidateQueries(query);

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Secrets</h2>
        </CardTitle>
        <CardDescription>
          Named values this Floor&apos;s work and QA sandboxes get in their
          environment, such as a test database&apos;s address, so tests that
          need them can run. Contractors at a ticked Stage get them too;
          reviewers, docs and designer Agents never do. One ticked for Preview
          is given to the app a pull request&apos;s Preview runs, whose code can
          read it.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div
          role="note"
          aria-label="About Floor Secrets"
          className="space-y-1 rounded-md border border-tone-warning-foreground/40 bg-tone-warning p-3 text-sm text-tone-warning-foreground"
        >
          <p className="font-medium">{floorSecretWarning}</p>
          <p>
            A secret does not let a sandbox reach its host: add the host to the
            allowed hosts (SANDBOX_EGRESS_HOSTS) too.
          </p>
        </div>
        {secrets.isError && (
          <p role="alert" className="text-sm text-destructive">
            The Floor&apos;s secrets could not be loaded.
          </p>
        )}
        {secrets.data?.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No secrets: this Floor&apos;s sandboxes get none.
          </p>
        )}
        {secrets.data !== undefined && secrets.data.length > 0 && (
          <ul aria-label="Secrets" className="divide-y">
            {secrets.data.map((secret) => (
              <SecretRow
                key={secret.name}
                floorId={floor.id}
                secret={secret}
                archived={archived}
                csrfToken={session?.csrfToken}
                onChanged={refresh}
              />
            ))}
          </ul>
        )}
        {archived ? (
          <p className="text-sm text-muted-foreground">
            This Floor is archived: its secrets can only be deleted.
          </p>
        ) : (
          <AddSecretForm
            floorId={floor.id}
            csrfToken={session?.csrfToken}
            onAdded={refresh}
          />
        )}
      </CardContent>
    </Card>
  );
}
