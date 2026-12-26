// A tool may ask for some of its parameters to be repeated as HTTP headers
// (`x-mcp-header` in its input schema; MCP 2026-07-28, Streamable HTTP), and
// every client has to do it. A tool that asks for it wrongly is left out of
// the server's tools, as the specification says.

const headerProperty = "x-mcp-header";
/** An HTTP field name's characters. */
const token = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const primitives = new Set(["string", "integer", "boolean"]);

/** One parameter repeated as a header: its path in the arguments, its name. */
interface ParamHeader {
  readonly path: readonly string[];
  readonly name: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether the annotation is anywhere in `value`. */
const mentions = (value: unknown): boolean =>
  Array.isArray(value)
    ? value.some(mentions)
    : isObject(value) &&
      (Object.hasOwn(value, headerProperty) ||
        Object.values(value).some(mentions));

/**
 * The parameters a tool wants repeated, or undefined when it asks for it
 * in a way the specification forbids.
 */
export function paramHeadersOf(
  inputSchema: unknown,
): readonly ParamHeader[] | undefined {
  const found: ParamHeader[] = [];
  const checked = { valid: true };
  const walk = (schema: unknown, path: readonly string[]): void => {
    if (!isObject(schema)) {
      return;
    }
    if (Object.hasOwn(schema, headerProperty)) {
      const name = schema[headerProperty];
      if (
        path.length === 0 ||
        typeof name !== "string" ||
        !token.test(name) ||
        !primitives.has(String(schema["type"]))
      ) {
        checked.valid = false;
        return;
      }
      found.push({ path, name });
    }
    for (const [key, value] of Object.entries(schema)) {
      if (key === "properties" && isObject(value)) {
        for (const [property, child] of Object.entries(value)) {
          walk(child, [...path, property]);
        }
      } else if (key !== headerProperty && mentions(value)) {
        checked.valid = false;
      }
    }
  };
  walk(inputSchema, []);
  const names = found.map(({ name }) => name.toLowerCase());
  return checked.valid && new Set(names).size === names.length
    ? found
    : undefined;
}

/**
 * A value as a header can carry it: as it is when it is plain ASCII, or in
 * the specification's `=?base64?…?=` form.
 */
export const headerText = (value: string): string =>
  /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(value) &&
  !/^=\?base64\?.*\?=$/i.test(value)
    ? value
    : `=?base64?${Buffer.from(value, "utf8").toString("base64")}?=`;

/** The headers a call's arguments are repeated in. */
export function paramHeaders(
  inputSchema: unknown,
  args: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const { path, name } of paramHeadersOf(inputSchema) ?? []) {
    const value = path.reduce<unknown>(
      (at, key) =>
        isObject(at) && Object.hasOwn(at, key) ? at[key] : undefined,
      args,
    );
    if (
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isSafeInteger(value))
    ) {
      headers[`Mcp-Param-${name}`] = headerText(String(value));
    }
  }
  return headers;
}

/** `schema` without the annotation: AI Office's own callers need not know. */
export const withoutParamHeaders = (schema: unknown): unknown =>
  Array.isArray(schema)
    ? schema.map(withoutParamHeaders)
    : isObject(schema)
      ? Object.fromEntries(
          Object.entries(schema)
            .filter(([key]) => key !== headerProperty)
            .map(([key, value]) => [key, withoutParamHeaders(value)]),
        )
      : schema;
