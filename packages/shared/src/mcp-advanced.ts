import { z } from "zod";

// An MCP Server's Advanced Configuration (MCP Servers PRD, §6.7): headers and
// query parameters AI Office sends with every request to the server, and a
// body to put its messages in, for a service that asks for more than MCP
// does. The server, the Gateway and the web app share these.

/** What stands for the MCP message in a body: AI Office puts it there. */
export const mcpMessagePlaceholder = "{{message}}";

/** The most rows of each kind: headers, query parameters, form fields. */
export const maxMcpAdvancedRows = 30;
export const maxMcpBodyLength = 64 * 1024;
const maxNameLength = 200;
const maxValueLength = 8000;
/** How deep a JSON body may nest. */
const maxBodyDepth = 32;

/** Bodies written as text, with the content type each is sent as. */
export const mcpTextBodyTypes = {
  text: "text/plain",
  xml: "application/xml",
  html: "text/html",
  javascript: "application/javascript",
  yaml: "application/yaml",
  graphql: "application/graphql",
} as const;
export type McpTextBodyFormat = keyof typeof mcpTextBodyTypes;

/** Every way a body can be sent, in the order they are offered. */
export const mcpBodyFormats = [
  "json",
  "form_data",
  "form_urlencoded",
  "text",
  "xml",
  "html",
  "javascript",
  "yaml",
  "graphql",
  "other",
] as const;
export type McpBodyFormat = (typeof mcpBodyFormats)[number];

export const mcpBodyFormatNames: Readonly<Record<McpBodyFormat, string>> = {
  json: "JSON",
  form_data: "Form data (multipart)",
  form_urlencoded: "Form URL-encoded",
  text: "Text",
  xml: "XML",
  html: "HTML",
  javascript: "JavaScript",
  yaml: "YAML",
  graphql: "GraphQL",
  other: "Another content type",
};

/** Headers AI Office, MCP or HTTP itself sets, which a row cannot. */
const reservedHeaders = new Set([
  "accept",
  "connection",
  "content-length",
  "content-type",
  "expect",
  "host",
  "keep-alive",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
export const isReservedMcpHeader = (name: string): boolean =>
  reservedHeaders.has(name.toLowerCase()) || /^(?:mcp|proxy)-/i.test(name);

const fieldName = z
  .string()
  .trim()
  .min(1, { error: "Give each row a name, or remove it." })
  .max(maxNameLength, { error: "That name is too long." })
  .refine((name) => name.isWellFormed() && !/\p{Cc}/u.test(name), {
    error: "A name is one line of plain text.",
  });
const headerName = fieldName
  .regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/, {
    error:
      "A header's name is letters, digits and dashes, with no spaces, such as X-Api-Key.",
  })
  .refine((name) => !isReservedMcpHeader(name), {
    error: ({ input }) =>
      `AI Office sets the header ${String(input)} itself, so leave it out.`,
  });
const fieldValue = z
  .string()
  .max(maxValueLength, { error: "That value is too long." })
  .refine((value) => value.isWellFormed() && !value.includes("\0"), {
    error: "A value is plain text.",
  });
const headerValue = z
  .string()
  .trim()
  .min(1, { error: "Give each header a value, or remove it." })
  .max(maxValueLength, { error: "That value is too long." })
  .regex(/^[\x20-\x7e]*$/, {
    error: "A header's value is one line of plain ASCII text.",
  });

/**
 * A row as it is saved: `value` left out keeps the one saved in the secret
 * row `id`, which is never shown.
 */
const rowInput = <Name extends z.ZodType, Value extends z.ZodType>(
  name: Name,
  value: Value,
) =>
  z.strictObject({
    id: z.string().min(1).max(64).optional(),
    name,
    value: value.optional(),
    secret: z.boolean(),
  });
const headerInput = rowInput(headerName, headerValue);
const fieldInput = rowInput(fieldName, fieldValue);
export type McpAdvancedRowInput = z.infer<typeof fieldInput>;

const rows = <Row extends z.ZodType>(row: Row, what: string) =>
  z.array(row).max(maxMcpAdvancedRows, {
    error: `Use at most ${String(maxMcpAdvancedRows)} ${what}.`,
  });

const bodyText = z
  .string()
  .max(maxMcpBodyLength, { error: "That body is too long." })
  .refine((text) => text.isWellFormed() && !text.includes("\0"), {
    error: "A body is plain text.",
  });
const templateText = bodyText.refine(
  (text) => text.includes(mcpMessagePlaceholder),
  {
    error: `Put ${mcpMessagePlaceholder} in the body, where the MCP message goes. Without it the server is sent nothing to do.`,
  },
);

function nestsDeeperThan(value: unknown, most: number): boolean {
  let level: unknown[] = [value];
  for (let depth = 0; level.length > 0; depth += 1) {
    if (depth > most) {
      return true;
    }
    level = level.flatMap((each): unknown[] =>
      typeof each === "object" && each !== null ? Object.values(each) : [],
    );
  }
  return false;
}

/** Whether the message's place is in a text somewhere in `value`. */
export const holdsMcpMessage = (value: unknown): boolean =>
  (typeof value === "string" && value.includes(mcpMessagePlaceholder)) ||
  (typeof value === "object" &&
    value !== null &&
    Object.values(value).some(holdsMcpMessage));

const jsonText = bodyText.superRefine((text, context) => {
  const problem = (message: string) => {
    context.addIssue({ code: "custom", message });
  };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    problem(
      `The body is not JSON: ${error instanceof Error ? error.message : "it could not be read"}.`,
    );
    return;
  }
  if (nestsDeeperThan(value, maxBodyDepth)) {
    problem("The body is nested too deeply.");
  } else if (
    (typeof value !== "object" || value === null || Array.isArray(value)) &&
    !holdsMcpMessage(value)
  ) {
    problem(
      `A JSON body is an object, whose fields are added to each message, or has "${mcpMessagePlaceholder}" where the message goes.`,
    );
  }
});

const formFields = rows(fieldInput, "form fields").refine(
  (fields) =>
    fields.some(
      ({ value, secret }) =>
        !secret && value?.includes(mcpMessagePlaceholder) === true,
    ),
  {
    error: `Give one form field that is not secret the value ${mcpMessagePlaceholder}, where the MCP message goes.`,
  },
);

const textFormats = Object.keys(mcpTextBodyTypes) as [
  McpTextBodyFormat,
  ...McpTextBodyFormat[],
];
const contentType = z
  .string()
  .trim()
  .max(200, { error: "That content type is too long." })
  .regex(/^[\w!#$&^.+-]+\/[\w!#$&^.+-]+(?:\s*;[\x20-\x7e]*)?$/, {
    error: "Give the content type, such as application/vnd.example+json.",
  });

const bodyInput = z.discriminatedUnion("format", [
  z.strictObject({ format: z.literal("json"), text: jsonText }),
  z.strictObject({ format: z.enum(textFormats), text: templateText }),
  z.strictObject({
    format: z.literal("other"),
    contentType,
    text: templateText,
  }),
  z.strictObject({
    format: z.enum(["form_data", "form_urlencoded"]),
    fields: formFields,
  }),
]);

/** Advanced Configuration as the Owner saves it, whole. */
export const mcpAdvancedInputSchema = z.strictObject({
  headers: rows(headerInput, "headers").superRefine((headers, context) => {
    const names = headers.map(({ name }) => name.toLowerCase());
    for (const name of new Set(
      names.filter((each, at) => names.indexOf(each) !== at),
    )) {
      context.addIssue({
        code: "custom",
        message: `The header ${name} is there twice. Keep one.`,
      });
    }
  }),
  query: rows(fieldInput, "query parameters"),
  /** Null for the MCP message as it is, which is what most servers need. */
  body: bodyInput.nullable(),
});
export type McpAdvancedInput = z.infer<typeof mcpAdvancedInputSchema>;

/** A row as it is kept, sealed. */
const keptRow = z.object({
  id: z.string(),
  name: z.string(),
  value: z.string(),
  secret: z.boolean(),
});
export type McpAdvancedRow = z.infer<typeof keptRow>;
/** A row as the page shows it: a secret's value is null, and never sent. */
const shownRow = keptRow.extend({ value: z.string().nullable() });
export type McpShownAdvancedRow = z.infer<typeof shownRow>;

const withRows = <Row extends z.ZodType>(row: Row) =>
  z.object({
    headers: z.array(row),
    query: z.array(row),
    body: z
      .discriminatedUnion("format", [
        z.object({
          format: z.enum(["json", ...textFormats]),
          text: z.string(),
        }),
        z.object({
          format: z.literal("other"),
          contentType: z.string(),
          text: z.string(),
        }),
        z.object({
          format: z.enum(["form_data", "form_urlencoded"]),
          fields: z.array(row),
        }),
      ])
      .nullable(),
  });
export const mcpAdvancedSchema = withRows(keptRow);
export type McpAdvanced = z.infer<typeof mcpAdvancedSchema>;
export const mcpShownAdvancedSchema = withRows(shownRow);
export type McpShownAdvanced = z.infer<typeof mcpShownAdvancedSchema>;

export const noMcpAdvanced: McpAdvanced = {
  headers: [],
  query: [],
  body: null,
};

/** Every row of a configuration, whichever kind. */
export const mcpAdvancedRows = <Row>(advanced: {
  readonly headers: readonly Row[];
  readonly query: readonly Row[];
  readonly body: { readonly fields?: readonly Row[] } | object | null;
}): Row[] => [
  ...advanced.headers,
  ...advanced.query,
  ...(advanced.body !== null && "fields" in advanced.body
    ? (advanced.body.fields ?? [])
    : []),
];

/** A configuration as the page may show it: with no secret's value. */
export function shownMcpAdvanced(advanced: McpAdvanced): McpShownAdvanced {
  const shown = (each: McpAdvancedRow): McpShownAdvancedRow => ({
    ...each,
    value: each.secret ? null : each.value,
  });
  const { body } = advanced;
  return {
    headers: advanced.headers.map(shown),
    query: advanced.query.map(shown),
    body:
      body !== null && "fields" in body
        ? { ...body, fields: body.fields.map(shown) }
        : body,
  };
}

/**
 * What is kept of `input`, over what was `kept` before: a secret left as it
 * was takes its saved value, from a secret row of the same kind and no other.
 * The name of a row with no value to take is given as `missing`.
 */
export function mergedMcpAdvanced(
  input: McpAdvancedInput,
  kept: McpAdvanced,
  newId: () => string,
): { readonly advanced: McpAdvanced } | { readonly missing: string } {
  const lacking: string[] = [];
  const merged = (
    given: readonly McpAdvancedRowInput[],
    before: readonly McpAdvancedRow[],
  ): McpAdvancedRow[] =>
    given.map(({ id, name, value, secret }) => {
      const was = before.find((each) => each.id === id && each.secret);
      if (value === undefined && (was === undefined || !secret)) {
        lacking.push(name);
      }
      return {
        id: was?.id ?? newId(),
        name,
        value: value ?? was?.value ?? "",
        secret,
      };
    });
  const { body } = input;
  const advanced: McpAdvanced = {
    headers: merged(input.headers, kept.headers),
    query: merged(input.query, kept.query),
    body:
      body !== null && "fields" in body
        ? {
            format: body.format,
            fields: merged(
              body.fields,
              kept.body !== null && "fields" in kept.body
                ? kept.body.fields
                : [],
            ),
          }
        : body,
  };
  const [missing] = lacking;
  return missing === undefined ? { advanced } : { missing };
}

/** Whether there is nothing in it, so requests go as MCP says. */
export const isEmptyMcpAdvanced = ({
  headers,
  query,
  body,
}: McpAdvancedInput | McpAdvanced): boolean =>
  headers.length === 0 && query.length === 0 && body === null;
