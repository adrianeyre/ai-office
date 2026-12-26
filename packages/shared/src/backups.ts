import { z } from "zod";

import { ownerProofShape } from "./auth.ts";
import { ownerUrl } from "./internal-hosts.ts";

// Backups (Backups PRD, FR-267 to FR-276; ADR 0026): AI Office's whole
// database, made daily, encrypted with a passphrase of the Owner's own,
// kept where the Owner chooses and shown to restore. The settings, as the
// General Settings card gives them, and each Backup, as it lists them. The
// passphrase and the storage's credentials are only ever sent to the
// server, never back.

/** How many Backups are kept, unless the Owner says (FR-272). */
export const defaultBackupsKept = 14;
export const maxBackupsKept = 365;
/** When the daily Backup is made, unless the Owner says. */
export const defaultBackupTime = "02:00";

/** The fewest characters a backup passphrase has. */
export const minBackupPassphrase = 15;
export const maxBackupPassphrase = 1000;

/** How long without a Backup that passed before the Owner is told (FR-275). */
export const backupOverdueMs = 48 * 60 * 60 * 1000;

/** Where Backups go: a folder on the server, or S3-compatible storage. */
export const backupDestinations = ["folder", "s3"] as const;
export type BackupDestination = (typeof backupDestinations)[number];

/** The names AI Office gives its Backups, and no other file. */
export const backupNamePattern =
  /^ai-office-\d{8}T\d{6}Z-[0-9a-f]{8}\.aiobackup$/;

/** The name of a Backup made at `at`; `suffix` is eight hex digits. */
export const backupName = (at: Date, suffix: string): string =>
  `ai-office-${at
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replaceAll(/[-:]/g, "")}-${suffix}.aiobackup`;

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, {
  error: "Give the time as hours and minutes, such as 02:00.",
});

const keepSchema = z
  .number({ error: "Give how many Backups to keep." })
  .int({ error: "Give a whole number of Backups to keep." })
  .min(1, { error: "Keep at least 1 Backup." })
  .max(maxBackupsKept, {
    error: `Keep at most ${String(maxBackupsKept)} Backups.`,
  });

/** A folder on the server: an absolute path, as the server sees it. */
export const backupFolderSchema = z
  .string()
  .trim()
  .max(1000, { error: "Use at most 1,000 characters for the folder." })
  // No control character.
  .regex(/^\/[^\p{Cc}]*$/u, {
    error: "Give the folder's whole path on the server, such as /backups.",
  })
  .refine((path) => !path.split("/").includes(".."), {
    error: "Give the folder's path without “..”.",
  })
  .transform((path) => path.replace(/(?<=.)\/+$/, ""));

/** Where in S3-compatible storage Backups go: nothing secret. */
export const backupS3Schema = z.strictObject({
  endpoint: z
    .url({
      protocol: /^https?$/,
      error:
        "The endpoint is an https:// address, such as https://s3.eu-west-2.amazonaws.com.",
      abort: true,
    })
    .refine(
      (value) => {
        const url = new URL(value);
        return (
          url.pathname === "/" &&
          url.search === "" &&
          url.hash === "" &&
          url.username === "" &&
          url.password === ""
        );
      },
      {
        error:
          "The endpoint is a host and port alone: the bucket, folder and credentials have their own fields.",
        abort: true,
      },
    )
    // ADR 0007: never an internal host the environment does not allow.
    .superRefine(ownerUrl("The storage's endpoint"))
    .transform((value) => new URL(value).origin),
  region: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]{1,50}$/, {
      error: "Give the region, such as eu-west-2 (or auto, if there is none).",
    }),
  bucket: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, {
      error:
        "Give the bucket's name: 3 to 63 lower-case letters, digits, dots and hyphens.",
    }),
  /** The folder in the bucket; empty for its top. */
  folder: z
    .string()
    .trim()
    .max(500, { error: "Use at most 500 characters for the folder." })
    .transform((path) => path.replace(/^\/+|\/+$/g, ""))
    .refine(
      (path) =>
        path === "" ||
        path
          .split("/")
          .every(
            (part) => /^[A-Za-z0-9_.-]+$/.test(part) && !/^\.+$/.test(part),
          ),
      {
        error:
          "The folder in the bucket uses letters, digits, dots, hyphens and underscores, with / between folders.",
      },
    )
    .default(""),
});
export type BackupS3 = z.infer<typeof backupS3Schema>;

/** The storage's credentials, sealed with ENCRYPTION_KEY once saved. */
export const backupS3CredentialsSchema = z.strictObject({
  accessKeyId: z
    .string()
    .trim()
    .regex(/^[\x21-\x7e]{1,256}$/, { error: "Give the access key ID." }),
  secretAccessKey: z
    .string()
    .trim()
    .regex(/^[\x21-\x7e]{8,1024}$/, { error: "Give the secret access key." }),
});
export type BackupS3Credentials = z.infer<typeof backupS3CredentialsSchema>;

/**
 * The body of `PUT /api/office/backups/settings`. A Backup holds the whole
 * database, so every change needs a fresh proof of the Owner, as adding a
 * way to sign in does (A1-3).
 */
export const backupSettingsUpdateSchema = z.strictObject({
  ...ownerProofShape,
  enabled: z.boolean(),
  time: timeSchema,
  keep: keepSchema,
  destination: z.enum(backupDestinations),
  /** The folder on the server; the one stored stays when absent. */
  folder: backupFolderSchema.optional(),
  /** The S3-compatible storage; the one stored stays when absent. */
  s3: backupS3Schema.optional(),
  /** Its credentials; those stored stay when absent. */
  s3Credentials: backupS3CredentialsSchema.optional(),
  /** A new passphrase, for later Backups; the stored one stays when absent. */
  passphrase: z
    .string()
    .min(minBackupPassphrase, {
      error: `Use at least ${String(minBackupPassphrase)} characters for the backup passphrase.`,
    })
    .max(maxBackupPassphrase)
    .optional(),
  /**
   * The Owner has saved the passphrase and ENCRYPTION_KEY somewhere else
   * (FR-269): needed with every new passphrase.
   */
  savedElsewhere: z.boolean().optional(),
});
export type BackupSettingsUpdate = z.infer<typeof backupSettingsUpdateSchema>;

/** The settings, as the API sends them: never a passphrase or credential. */
export const backupSettingsSchema = z.object({
  enabled: z.boolean(),
  time: z.string(),
  /** The Office's time zone, which the time is in. */
  timeZone: z.string(),
  keep: z.number().int(),
  destination: z.enum(backupDestinations),
  folder: z.string().nullable(),
  s3: z
    .object({
      endpoint: z.string(),
      region: z.string(),
      bucket: z.string(),
      folder: z.string(),
    })
    .nullable(),
  hasS3Credentials: z.boolean(),
  hasPassphrase: z.boolean(),
  /** When the Owner confirmed both are saved; null while they have not. */
  savedElsewhereAt: z.iso.datetime({ offset: true }).nullable(),
});
export type BackupSettings = z.infer<typeof backupSettingsSchema>;

/**
 * How a Backup stands: being made, being test-restored, shown to restore,
 * failed (made or tested), or cut off when AI Office stopped.
 */
export const backupStatuses = [
  "making",
  "testing",
  "passed",
  "failed",
  "interrupted",
] as const;
export type BackupStatus = (typeof backupStatuses)[number];

export const backupTriggers = ["schedule", "owner"] as const;
export type BackupTrigger = (typeof backupTriggers)[number];

/** One Backup, as the card lists it (FR-276). */
export const backupSchema = z.object({
  name: z.string(),
  trigger: z.enum(backupTriggers),
  /** Where it was sent, in words. */
  destination: z.string(),
  status: z.enum(backupStatuses),
  startedAt: z.iso.datetime({ offset: true }),
  finishedAt: z.iso.datetime({ offset: true }).nullable(),
  sizeBytes: z.number().int().min(0).nullable(),
  /** The version of AI Office that made it. */
  appVersion: z.string(),
  /** Why it failed; null if it did not. */
  error: z.string().nullable(),
});
export type Backup = z.infer<typeof backupSchema>;

/** `GET /api/office/backups`. */
export const backupOverviewSchema = z.object({
  settings: backupSettingsSchema,
  /** When the next daily Backup is due; null while Backups are off. */
  nextAt: z.iso.datetime({ offset: true }).nullable(),
  /** Newest first. */
  backups: z.array(backupSchema),
});
export type BackupOverview = z.infer<typeof backupOverviewSchema>;

/** `POST /api/office/backups/test`: what trying the storage found. */
export const backupStorageTestSchema = z.object({
  ok: z.boolean(),
  /** The storage's own error, when it failed. */
  message: z.string().nullable(),
});
export type BackupStorageTest = z.infer<typeof backupStorageTestSchema>;

/** `GET /api/office/backups/reminder`: whether Overview shows it (FR-275). */
export const backupReminderSchema = z.object({ show: z.boolean() });
export type BackupReminder = z.infer<typeof backupReminderSchema>;

/** Codes in the `error` field of the Backups API's errors. */
export const backupErrorCodes = {
  /** Backups cannot be made yet: something is not set. */
  notReady: "backups_not_ready",
  /** One is being made already. */
  running: "backup_running",
} as const;
export type BackupErrorCode =
  (typeof backupErrorCodes)[keyof typeof backupErrorCodes];

/** The contexts the passphrase and credentials are sealed with. */
export const backupPassphraseContext = "backup_settings.passphrase";
export const backupS3CredentialsContext = "backup_settings.s3_credentials";
