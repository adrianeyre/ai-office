import { z } from "zod";

// Floor Secrets (Steering work in flight PRD, FR-190 to FR-192, FR-195;
// ADR 0023): named values the Owner gives a Floor, such as a test
// database's address, which that Floor's work or QA sandboxes, or its
// Previews (Seeing the change PRD, FR-263), read from their environment. Only the Owner sets them, in Floor settings and their
// API. A value is sealed at rest and never sent back once saved: what the
// API answers with is each secret's name and Stages. They are in neither
// configuration export nor Floor Template export, and an import never sets
// one.

/** The Stages a Floor Secret can be ticked for: whose sandboxes get it. */
export const floorSecretStages = ["work", "qa", "preview"] as const;
export type FloorSecretStage = (typeof floorSecretStages)[number];

/** Each Stage's name, as the card says it. */
export const floorSecretStageNames: Readonly<Record<FloorSecretStage, string>> =
  {
    work: "Work",
    qa: "QA",
    preview: "Preview",
  };

/** What the card warns, word for word (FR-192). */
export const floorSecretWarning =
  "Use test-only credentials: this Floor's Models will see these values.";

/**
 * The context a Floor Secret's value is sealed with
 * (`@ai-office/shared/crypto`): it opens nowhere else.
 */
export const floorSecretValueContext = (id: string): string =>
  `floor_secrets.value:${id}`;

/** The most characters a Floor Secret's name has. */
export const maxFloorSecretNameLength = 128;
/** The most characters a Floor Secret's value has. */
export const maxFloorSecretValueLength = 16_384;

/** A Floor Secret's name: an environment variable's, `[A-Z_][A-Z0-9_]*`. */
export const floorSecretNameSchema = z
  .string({ error: "Give the secret a name." })
  .trim()
  .min(1, { error: "Give the secret a name.", abort: true })
  .max(maxFloorSecretNameLength, {
    error: `Use at most ${String(maxFloorSecretNameLength)} characters for the name.`,
  })
  .regex(/^[A-Z_][A-Z0-9_]*$/, {
    error:
      "A secret's name is an environment variable's: capital letters, digits and underscores, not starting with a digit.",
  });

/** A Floor Secret's value: any text, kept as it is given. */
export const floorSecretValueSchema = z
  .string({ error: "Give the secret's value." })
  .min(1, { error: "Give the secret's value.", abort: true })
  .max(maxFloorSecretValueLength, {
    error: `A secret's value is at most ${String(maxFloorSecretValueLength)} characters.`,
  })
  .refine((value) => value.trim() !== "", {
    error: "Give the secret's value.",
  });

/** The Stages a secret is ticked for: at least one, each once, in order. */
export const floorSecretStagesSchema = z
  .array(z.enum(floorSecretStages), {
    error: "Tick at least one of Work, QA and Preview.",
  })
  .min(1, { error: "Tick at least one of Work, QA and Preview." })
  .transform((stages) =>
    floorSecretStages.filter((stage) => stages.includes(stage)),
  );

/** A Floor Secret as the API shows it: never its value. */
export const floorSecretSchema = z.object({
  name: z.string().min(1),
  stages: z.array(z.enum(floorSecretStages)).min(1),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type FloorSecret = z.infer<typeof floorSecretSchema>;

/** `GET /api/floors/:floorId/secrets`. */
export const floorSecretListSchema = z.object({
  secrets: z.array(floorSecretSchema),
});
export type FloorSecretList = z.infer<typeof floorSecretListSchema>;

/** The body of `POST /api/floors/:floorId/secrets`. */
export const floorSecretCreateSchema = z.strictObject({
  name: floorSecretNameSchema,
  value: floorSecretValueSchema,
  stages: floorSecretStagesSchema,
});
export type FloorSecretCreate = z.infer<typeof floorSecretCreateSchema>;

/**
 * The body of `PATCH /api/floors/:floorId/secrets/:name`: a new value, new
 * Stages, or both. A secret is renamed by deleting it and adding another.
 */
export const floorSecretUpdateSchema = z
  .strictObject({
    value: floorSecretValueSchema.optional(),
    stages: floorSecretStagesSchema.optional(),
  })
  .refine(
    (update) => update.value !== undefined || update.stages !== undefined,
    { error: "Give a new value, new Stages, or both." },
  );
export type FloorSecretUpdate = z.infer<typeof floorSecretUpdateSchema>;

/** Why a Floor Secret was not added, changed or deleted. */
export const floorSecretErrorCodes = {
  notFound: "floor_secret_not_found",
  /** The Floor has a secret of that name already. */
  nameTaken: "floor_secret_name_taken",
  /** AI Office sets a variable of that name in sandboxes itself. */
  nameReserved: "floor_secret_name_reserved",
  /** The value is shaped like an AI Provider's credential. */
  valueRefused: "floor_secret_value_refused",
} as const;
export type FloorSecretErrorCode =
  (typeof floorSecretErrorCodes)[keyof typeof floorSecretErrorCodes];
