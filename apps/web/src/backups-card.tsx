import type { EventType } from "@ai-office/events/schema";
import {
  backupErrorCodes,
  backupOverviewSchema,
  backupReminderSchema,
  backupSettingsUpdateSchema,
  backupStorageTestSchema,
  minBackupPassphrase,
  type Backup,
  type BackupOverview,
  type BackupSettings,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";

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
import { TableFrame } from "@/components/ui/table-frame.tsx";

import { useAnchor } from "./anchor.ts";
import { getJson, postJson, readApiError, sendJson } from "./api.ts";
import { formatBytes } from "./bytes.ts";
import { useEventStream } from "./event-stream.ts";
import { OwnerProofFields, useOwnerProof } from "./owner-proof.tsx";
import { sessionQuery } from "./session.ts";

// Backups in General Settings (Backups PRD, FR-267 to FR-276; ADR 0026):
// when they are made, how many are kept, where they go and the passphrase
// that encrypts them; then Test, Back up now and each Backup, with whether
// it was shown to restore. The passphrase and the storage's credentials are
// typed in once, and never shown again. Restoring is not here on purpose:
// `pnpm restore` does it, at the server.

/** The card's id, which the Notice and the Overview link to. */
export const backupsCardId = "backups";

/** The settings and every Backup (`GET /api/office/backups`). */
export const backupsQuery = queryOptions({
  queryKey: ["office", "backups"],
  queryFn: () => getJson("/api/office/backups", backupOverviewSchema),
});

/** Whether Overview shows its reminder. */
export const backupReminderQuery = queryOptions({
  queryKey: ["office", "backups", "reminder"],
  queryFn: () => getJson("/api/office/backups/reminder", backupReminderSchema),
});

/** Events after which the list has changed. */
const changes: EventType[] = [
  "backup.started",
  "backup.passed",
  "backup.failed",
];

interface FormValues {
  enabled: boolean;
  time: string;
  keep: string;
  destination: "folder" | "s3";
  folder: string;
  endpoint: string;
  region: string;
  bucket: string;
  bucketFolder: string;
  /** Both empty keeps the stored ones. */
  accessKeyId: string;
  secretAccessKey: string;
  /** Empty keeps the stored one. */
  passphrase: string;
  savedElsewhere: boolean;
}

const formValues = (settings: BackupSettings): FormValues => ({
  enabled: settings.enabled,
  time: settings.time,
  keep: String(settings.keep),
  destination: settings.destination,
  folder: settings.folder ?? "",
  endpoint: settings.s3?.endpoint ?? "",
  region: settings.s3?.region ?? "",
  bucket: settings.s3?.bucket ?? "",
  bucketFolder: settings.s3?.folder ?? "",
  accessKeyId: "",
  secretAccessKey: "",
  passphrase: "",
  savedElsewhere: false,
});

const dateTime = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

const hintClass = "text-xs text-muted-foreground";
const warningClass =
  "rounded-lg border border-tone-warning-foreground/30 bg-tone-warning px-3 py-2 text-sm text-tone-warning-foreground";

function BackupsForm({ settings }: { settings: BackupSettings }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const proof = useOwnerProof();
  const [problems, setProblems] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const {
    register,
    handleSubmit,
    reset,
    control,
    formState: { isDirty, isSubmitting },
  } = useForm<FormValues>({ defaultValues: formValues(settings) });
  const destination = useWatch({ control, name: "destination" });
  const passphrase = useWatch({ control, name: "passphrase" });

  const onSubmit = async (values: FormValues) => {
    setSaved(false);
    const s3 = values.destination === "s3";
    const newCredentials =
      s3 && (values.accessKeyId !== "" || values.secretAccessKey !== "");
    const parsed = backupSettingsUpdateSchema.safeParse({
      enabled: values.enabled,
      time: values.time,
      keep: Number(values.keep),
      destination: values.destination,
      ...(s3
        ? {
            s3: {
              endpoint: values.endpoint.trim(),
              region: values.region,
              bucket: values.bucket,
              folder: values.bucketFolder,
            },
          }
        : { folder: values.folder }),
      ...(newCredentials
        ? {
            s3Credentials: {
              accessKeyId: values.accessKeyId,
              secretAccessKey: values.secretAccessKey,
            },
          }
        : {}),
      ...(values.passphrase === ""
        ? {}
        : {
            passphrase: values.passphrase,
            savedElsewhere: values.savedElsewhere,
          }),
    });
    const found = parsed.success
      ? []
      : parsed.error.issues.map(({ message }) => message);
    if (values.passphrase !== "" && !values.savedElsewhere) {
      found.push(
        "Confirm that the passphrase and ENCRYPTION_KEY are saved somewhere else.",
      );
    } else if (
      values.enabled &&
      values.passphrase === "" &&
      !settings.hasPassphrase
    ) {
      found.push("Choose a backup passphrase.");
    }
    setProblems(found);
    if (!parsed.success || found.length > 0 || !proof.ready()) {
      return;
    }
    const response = await sendJson(
      "PUT",
      "/api/office/backups/settings",
      { ...parsed.data, ...proof.proof },
      session?.csrfToken,
    );
    if (!response.ok) {
      const error = await readApiError(response);
      if (!proof.refused(error)) {
        setProblems(
          error.problems ?? [error.message ?? "The settings were not saved."],
        );
      }
      return;
    }
    // Read again for when the next is due. What was typed as a secret
    // leaves the page with the form's values.
    proof.reset();
    const overview = await queryClient.query({
      ...backupsQuery,
      staleTime: 0,
    });
    reset(formValues(overview.settings));
    setSaved(true);
    await queryClient.invalidateQueries({
      queryKey: backupReminderQuery.queryKey,
    });
  };

  return (
    <form
      noValidate
      aria-label="Backups"
      className="space-y-4"
      onSubmit={(event) => void handleSubmit(onSubmit)(event)}
    >
      <div className="flex items-center gap-2">
        <input
          id="backups-enabled"
          type="checkbox"
          className="size-4"
          {...register("enabled")}
        />
        <Label htmlFor="backups-enabled">Make a Backup every day</Label>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="backups-time">Time</Label>
          <Input
            id="backups-time"
            type="time"
            aria-describedby="backups-time-hint"
            {...register("time")}
          />
          <p id="backups-time-hint" className={hintClass}>
            In the Office&apos;s time zone, {settings.timeZone}. One missed
            while AI Office was off is made when it starts.
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="backups-keep">How many to keep</Label>
          <Input
            id="backups-keep"
            type="number"
            inputMode="numeric"
            min={1}
            max={365}
            aria-describedby="backups-keep-hint"
            {...register("keep")}
          />
          <p id="backups-keep-hint" className={hintClass}>
            Older ones are deleted, and only once a newer one was shown to
            restore. No other file is ever deleted.
          </p>
        </div>
      </div>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">Where they are kept</legend>
        {(
          [
            ["s3", "S3-compatible storage"],
            ["folder", "A folder on the server"],
          ] as const
        ).map(([value, label]) => (
          <div key={value} className="flex items-center gap-2">
            <input
              id={`backups-destination-${value}`}
              type="radio"
              value={value}
              className="size-4"
              {...register("destination")}
            />
            <Label htmlFor={`backups-destination-${value}`}>{label}</Label>
          </div>
        ))}
      </fieldset>
      {destination === "folder" ? (
        <div className="space-y-2">
          <Label htmlFor="backups-folder">Folder</Label>
          <Input
            id="backups-folder"
            autoComplete="off"
            spellCheck={false}
            placeholder="/backups"
            aria-describedby="backups-folder-hint backups-folder-warning"
            {...register("folder")}
          />
          <p id="backups-folder-hint" className={hintClass}>
            Its whole path, as the server sees it. Under docker compose,
            /backups is ready to use.
          </p>
          <p id="backups-folder-warning" role="note" className={warningClass}>
            Backups in a folder on this machine are lost with the machine. Copy
            them somewhere else, or use S3-compatible storage.
          </p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="backups-endpoint">Endpoint</Label>
            <Input
              id="backups-endpoint"
              type="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://s3.eu-west-2.amazonaws.com"
              aria-describedby="backups-endpoint-hint"
              {...register("endpoint")}
            />
            <p id="backups-endpoint-hint" className={hintClass}>
              Any storage that speaks Amazon S3&apos;s API: S3 itself,
              Cloudflare R2, Backblaze B2, MinIO and others. One on your own
              network must be named in ALLOWED_INTERNAL_HOSTS.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="backups-region">Region</Label>
            <Input
              id="backups-region"
              autoComplete="off"
              spellCheck={false}
              placeholder="eu-west-2"
              {...register("region")}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="backups-bucket">Bucket</Label>
            <Input
              id="backups-bucket"
              autoComplete="off"
              spellCheck={false}
              {...register("bucket")}
            />
          </div>
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="backups-bucket-folder">
              Folder in the bucket (optional)
            </Label>
            <Input
              id="backups-bucket-folder"
              autoComplete="off"
              spellCheck={false}
              {...register("bucketFolder")}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="backups-access-key">Access key ID</Label>
            <Input
              id="backups-access-key"
              autoComplete="off"
              spellCheck={false}
              aria-describedby="backups-credentials-hint"
              {...register("accessKeyId")}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="backups-secret-key">Secret access key</Label>
            <Input
              id="backups-secret-key"
              type="password"
              autoComplete="off"
              aria-describedby="backups-credentials-hint"
              {...register("secretAccessKey")}
            />
          </div>
          <p
            id="backups-credentials-hint"
            className={`${hintClass} sm:col-span-2`}
          >
            {settings.hasS3Credentials
              ? "Credentials are stored, and never shown. Leave both empty to keep them."
              : "Stored encrypted, and never shown again."}
          </p>
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor="backups-passphrase">Backup passphrase</Label>
        <Input
          id="backups-passphrase"
          type="password"
          autoComplete="new-password"
          aria-describedby="backups-passphrase-hint"
          {...register("passphrase")}
        />
        <p id="backups-passphrase-hint" className={hintClass}>
          {settings.hasPassphrase
            ? "One is set, and never shown. Leave this empty to keep it. A new one is for later Backups only: those already made still need the one they were made with."
            : `At least ${String(minBackupPassphrase)} characters. Every Backup is encrypted with it, and none can be opened without it.`}
        </p>
      </div>
      {(passphrase !== "" || !settings.hasPassphrase) && (
        <div role="note" className={warningClass}>
          <p>
            A Backup is of no use without this passphrase, and the credentials
            in it cannot be opened without the ENCRYPTION_KEY in the
            server&apos;s .env. AI Office can give you neither back, and puts
            neither in a Backup.
          </p>
          <div className="mt-2 flex items-start gap-2">
            <input
              id="backups-saved-elsewhere"
              type="checkbox"
              className="mt-0.5 size-4"
              {...register("savedElsewhere")}
            />
            <Label htmlFor="backups-saved-elsewhere">
              I have saved the passphrase and ENCRYPTION_KEY somewhere that is
              not this machine
            </Label>
          </div>
        </div>
      )}

      <OwnerProofFields
        id="backups"
        reason="A Backup holds everything in this Office, so changing where it goes needs your password."
        state={proof}
      />
      {problems.length > 0 && (
        <ul role="alert" className="space-y-1 text-sm text-destructive">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-3">
        <Button
          type="submit"
          disabled={!isDirty || isSubmitting || !proof.canProve}
        >
          Save
        </Button>
        {saved && !isDirty && (
          <p role="status" className="text-sm text-muted-foreground">
            Saved.
          </p>
        )}
      </div>
    </form>
  );
}

/** How a Backup stands, in the Owner's words. */
export const backupResult = ({ status, error }: Backup): string => {
  switch (status) {
    case "making":
      return "Being made";
    case "testing":
      return "Being restored in a test";
    case "passed":
      return "Restored successfully in a test";
    case "interrupted":
      return error ?? "AI Office stopped before it was finished.";
    case "failed":
      return `Failed: ${error ?? "no reason was given."}`;
  }
};

function BackupRow({ backup }: { backup: Backup }) {
  return (
    <tr className="border-t align-top">
      <td className="py-2 pr-4 whitespace-nowrap">
        {dateTime(backup.startedAt)}
        {backup.trigger === "owner" && (
          <Badge className="ml-2">Back up now</Badge>
        )}
      </td>
      <td className="py-2 pr-4 whitespace-nowrap">
        {backup.sizeBytes === null ? "—" : formatBytes(backup.sizeBytes)}
      </td>
      <td className="py-2 pr-4 whitespace-nowrap">{backup.appVersion}</td>
      <td
        className={
          backup.status === "failed" ? "py-2 text-destructive" : "py-2"
        }
      >
        {backupResult(backup)}
        <span className="block text-xs break-all text-muted-foreground">
          {backup.name}, in {backup.destination}
        </span>
      </td>
    </tr>
  );
}

function BackupsList({ overview }: { overview: BackupOverview }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const [busy, setBusy] = useState<"test" | "backUp">();
  const [outcome, setOutcome] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const { settings, backups } = overview;
  const ready =
    settings.hasPassphrase &&
    (settings.destination === "folder"
      ? settings.folder !== null
      : settings.s3 !== null && settings.hasS3Credentials);
  const going = backups.some(
    ({ status }) => status === "making" || status === "testing",
  );

  const run = async (what: "test" | "backUp") => {
    setBusy(what);
    setOutcome(undefined);
    setProblem(undefined);
    try {
      const response = await postJson(
        what === "test" ? "/api/office/backups/test" : "/api/office/backups",
        {},
        session?.csrfToken,
      );
      if (!response.ok) {
        const error = await readApiError(response);
        setProblem(error.message ?? "It could not be done.");
        if (error.error === backupErrorCodes.running) {
          await queryClient.invalidateQueries(backupsQuery);
        }
      } else if (what === "test") {
        const { ok, message } = backupStorageTestSchema.parse(
          await response.json(),
        );
        if (ok) {
          setOutcome("A small file was written there, read back and deleted.");
        } else {
          setProblem(message ?? "The storage did not say what is wrong.");
        }
      } else {
        queryClient.setQueryData(
          backupsQuery.queryKey,
          backupOverviewSchema.parse(await response.json()),
        );
        setOutcome("The Backup has started.");
      }
    } catch {
      setProblem("AI Office did not answer. Try again.");
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <div className="space-y-3 border-t pt-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          disabled={!ready || going || busy !== undefined}
          onClick={() => void run("backUp")}
        >
          Back up now
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!ready || busy !== undefined}
          aria-describedby="backups-test-hint"
          onClick={() => void run("test")}
        >
          Test
        </Button>
        <p id="backups-test-hint" className={hintClass}>
          Test writes, reads and deletes a small file where the saved settings
          say.
        </p>
      </div>
      {outcome !== undefined && (
        <p role="status" className="text-sm text-muted-foreground">
          {outcome}
        </p>
      )}
      {problem !== undefined && (
        <p role="alert" className="text-sm break-words text-destructive">
          {problem}
        </p>
      )}
      {overview.nextAt !== null && (
        <p className="text-sm text-muted-foreground">
          The next is due {dateTime(overview.nextAt)}.
        </p>
      )}
      {backups.length === 0 ? (
        <p className="text-sm text-muted-foreground">No Backups yet.</p>
      ) : (
        <TableFrame label="Backups made">
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                <th className="py-2 pr-4 font-medium">Made</th>
                <th className="py-2 pr-4 font-medium">Size</th>
                <th className="py-2 pr-4 font-medium">AI Office</th>
                <th className="py-2 font-medium">Result</th>
              </tr>
            </thead>
            <tbody>
              {backups.map((backup) => (
                <BackupRow key={backup.name} backup={backup} />
              ))}
            </tbody>
          </table>
        </TableFrame>
      )}
      <p className={hintClass}>
        To restore one, run <code>pnpm restore</code> on the server: nothing in
        this web app can.
      </p>
    </div>
  );
}

/** Backups: when, how many, where, and each one made (Backups PRD). */
export function BackupsCard() {
  const queryClient = useQueryClient();
  const anchor = useAnchor<HTMLDivElement>(backupsCardId);
  const { data: overview, isError } = useQuery(backupsQuery);
  useEventStream(
    { types: changes },
    {
      maxEvents: 1,
      onEvent: () => {
        void queryClient.invalidateQueries({
          queryKey: backupsQuery.queryKey,
          exact: true,
        });
      },
    },
  );
  return (
    <Card id={backupsCardId} ref={anchor}>
      <CardHeader>
        <CardTitle>
          <h2>Backups</h2>
        </CardTitle>
        <CardDescription>
          Everything AI Office stores in its database, once a day: compressed,
          encrypted with a passphrase of your own, and restored in a test before
          it counts. Repositories are on GitHub, and are not in it.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {isError && (
          <p role="alert" className="text-sm text-destructive">
            Backups could not be loaded.
          </p>
        )}
        {overview !== undefined && (
          <>
            <BackupsForm settings={overview.settings} />
            <BackupsList overview={overview} />
          </>
        )}
      </CardContent>
    </Card>
  );
}
