import { z } from "zod";

// New Products (their PRD, FR-515 to FR-526; ADR 0035): from a described
// idea to a Floor that can take its first issue. The Owner creates the
// empty repository through a prepared GitHub link; AI Office then adds the
// Floor, runs its first Spec and proposes the Scaffold, fixed files that
// ship with AI Office. Each step is kept, so it can be stopped and carried
// on, or removed. The server, the orchestrator and the web app share these.

export const newProductKinds = [
  "web-app",
  "api-service",
  "library",
  "static-site",
] as const;
export type NewProductKind = (typeof newProductKinds)[number];

export const newProductKindWords: Readonly<
  Record<NewProductKind, { readonly title: string; readonly line: string }>
> = {
  "web-app": {
    title: "A web app",
    line: "Pages people use in a browser. TypeScript, React and Vite.",
  },
  "api-service": {
    title: "An API service",
    line: "Something other programs call. TypeScript on Node.",
  },
  library: {
    title: "A library or command-line tool",
    line: "Code others install and run. TypeScript on Node.",
  },
  "static-site": {
    title: "A simple website",
    line: "Plain pages, with no framework. HTML and CSS.",
  },
};

/** The most the Owner writes about a New Product. */
export const maxProductIdea = 3000;

export const newProductNameSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/, {
    error:
      "Use letters, digits, hyphens and dots, starting and ending with a letter or digit.",
  })
  .refine((name) => !name.toLowerCase().endsWith(".git"), {
    error: "GitHub does not allow a name that ends in .git.",
  });

/** `POST /api/floors/:floorId/new-products`. */
export const newProductRequestSchema = z.strictObject({
  /** Made with the form: the same id starts one New Product. */
  id: z.uuid(),
  name: newProductNameSchema,
  idea: z
    .string()
    .trim()
    .min(1, { error: "Say what the product is for." })
    .max(maxProductIdea, {
      error: `Use at most ${maxProductIdea.toLocaleString("en-GB")} characters.`,
    }),
  kind: z.enum(newProductKinds),
});
export type NewProductRequest = z.infer<typeof newProductRequestSchema>;

/**
 * Where a New Product is: waiting for its `repository`; its first `spec`
 * being agreed; its `scaffold` to be proposed; its pull request waiting for
 * the Owner to `merge`; or `ready`.
 */
export const newProductSteps = [
  "repository",
  "spec",
  "scaffold",
  "merge",
  "ready",
] as const;
export type NewProductStep = (typeof newProductSteps)[number];

export const newProductStepWords: Readonly<Record<NewProductStep, string>> = {
  repository: "Create the repository",
  spec: "Agree the first Spec",
  scaffold: "Set up the code and its checks",
  merge: "Merge the setup",
  ready: "Ready for its first issue",
};

/** The checks on the Scaffold's pull request (FR-522). */
export const newProductChecks = [
  "none",
  "running",
  "failed",
  "passed",
] as const;
export type NewProductChecks = (typeof newProductChecks)[number];

export const newProductSchema = z.object({
  id: z.string(),
  /** The Floor it was started on. */
  startedOn: z.string(),
  name: z.string(),
  idea: z.string(),
  kind: z.enum(newProductKinds),
  /** `owner/name` on GitHub. */
  repository: z.string(),
  step: z.enum(newProductSteps),
  /** GitHub's new repository page, filled in (FR-516). */
  createUrl: z.string(),
  /** The App's page on GitHub, to give it access (FR-517); null for none. */
  accessUrl: z.string().nullable(),
  /** Its own Floor, once there is one. */
  floorId: z.string().nullable(),
  /** Its first Spec's Grilling Session, on its own Floor. */
  sessionId: z.number().int().positive().nullable(),
  pullRequest: z
    .object({
      number: z.number().int().positive(),
      url: z.string(),
      checks: z.enum(newProductChecks),
    })
    .nullable(),
  /** What stands in the way now, in a sentence or two; null for nothing. */
  problem: z.string().nullable(),
  /** Where that is put right, on GitHub or in AI Office; null for nowhere. */
  fix: z
    .object({
      label: z.string(),
      href: z.string().regex(/^(?:https:\/\/|\/(?!\/))/),
    })
    .nullable(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type NewProduct = z.infer<typeof newProductSchema>;

export const newProductResponseSchema = z.object({ product: newProductSchema });

/** What is left on GitHub after removing one, for the Owner to delete. */
export const newProductRemovedSchema = z.object({
  /** The repository's settings page; null when it was never found. */
  repositorySettingsUrl: z.string().nullable(),
});

export const newProductErrorCodes = {
  notFound: "new_product_not_found",
  /** Another New Product or Floor has the repository already. */
  nameTaken: "new_product_name_taken",
} as const;
export type NewProductErrorCode =
  (typeof newProductErrorCodes)[keyof typeof newProductErrorCodes];

/** The longest description GitHub's page is filled in with. */
const maxDescription = 300;

/**
 * GitHub's new repository page with the owner, name, description and
 * private filled in (FR-516). Every part is encoded, so nothing the Owner
 * writes adds a field to it.
 */
export function newRepositoryUrl(input: {
  readonly owner: string;
  readonly name: string;
  readonly idea: string;
}): string {
  const description = input.idea.replaceAll(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
  const query = new URLSearchParams({
    owner: input.owner,
    name: input.name,
    description:
      description.length <= maxDescription
        ? description
        : `${description.slice(0, maxDescription - 1)}…`,
    visibility: "private",
  });
  return `https://github.com/new?${query.toString()}`;
}
