import {
  holdsMcpMessage,
  mcpMessagePlaceholder,
  mcpTextBodyTypes,
  type McpAdvanced,
} from "@ai-office/shared";

// A request to an MCP Server as its Advanced Configuration has it sent (MCP
// Servers PRD, §6.7): the Owner's query parameters on its address, their
// headers, and the MCP message in the body they gave. An Agent chooses part
// of the message, so it is always escaped for what it is put in: it cannot
// end the text around it.

type Message = Readonly<Record<string, unknown>>;

export interface McpHttpRequest {
  readonly url: string;
  /** The Owner's own, by lower-case name. */
  readonly headers: Readonly<Record<string, string>>;
  readonly contentType: string;
  readonly body: string | Uint8Array<ArrayBuffer>;
}

/** `text` with the message in its places; what it holds is not looked at. */
const filled = (text: string, message: string): string =>
  text.split(mcpMessagePlaceholder).join(message);

const markup: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escapedMarkup = (text: string): string =>
  text.replaceAll(/[&<>"']/g, (character) => markup[character] ?? character);

const isObject = (value: unknown): value is Message =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `extra` with the message's own fields over it, however deep. */
const under = (extra: Message, message: Message): Message => {
  // A map, since a field may be called `__proto__`.
  const fields = new Map(Object.entries(extra));
  for (const [key, value] of Object.entries(message)) {
    const has = fields.get(key);
    fields.set(
      key,
      isObject(has) && isObject(value) ? under(has, value) : value,
    );
  }
  return Object.fromEntries(fields);
};

/** `value` with the message as a value where only its place is written. */
const placed = (value: unknown, message: Message): unknown =>
  value === mcpMessagePlaceholder
    ? message
    : typeof value === "string"
      ? filled(value, JSON.stringify(message))
      : Array.isArray(value)
        ? value.map((each) => placed(each, message))
        : isObject(value)
          ? Object.fromEntries(
              Object.entries(value).map(([key, each]) => [
                key,
                placed(each, message),
              ]),
            )
          : value;

async function bodyOf(
  body: McpAdvanced["body"],
  message: Message,
): Promise<Pick<McpHttpRequest, "body" | "contentType">> {
  const text = JSON.stringify(message);
  if (body === null) {
    return { contentType: "application/json", body: text };
  }
  switch (body.format) {
    case "json": {
      const value: unknown = JSON.parse(body.text);
      return {
        contentType: "application/json",
        body: JSON.stringify(
          isObject(value) && !holdsMcpMessage(value)
            ? under(value, message)
            : placed(value, message),
        ),
      };
    }
    case "form_urlencoded":
      return {
        contentType: "application/x-www-form-urlencoded",
        body: new URLSearchParams(
          body.fields.map(({ name, value }) => [name, filled(value, text)]),
        ).toString(),
      };
    case "form_data": {
      const form = new FormData();
      for (const { name, value } of body.fields) {
        form.append(name, filled(value, text));
      }
      // Written out here, so any `fetch` can send it, redirected or not.
      const written = new Response(form);
      return {
        contentType: written.headers.get("content-type") ?? "",
        body: new Uint8Array(await written.arrayBuffer()),
      };
    }
    case "other":
      return {
        contentType: body.contentType,
        body: filled(
          body.text,
          // Such as `application/soap+xml`.
          /[/+](?:xml|x?html)\b/i.test(body.contentType)
            ? escapedMarkup(text)
            : text,
        ),
      };
    case "xml":
    case "html":
      return {
        contentType: mcpTextBodyTypes[body.format],
        body: filled(body.text, escapedMarkup(text)),
      };
    case "text":
    case "javascript":
    case "yaml":
    case "graphql":
      return {
        contentType: mcpTextBodyTypes[body.format],
        // GraphQL has no objects of any shape, but it has strings.
        body: filled(
          body.text,
          body.format === "graphql" ? JSON.stringify(text) : text,
        ),
      };
  }
}

/** The request that carries `message` to `url` under `advanced`. */
export async function requestAs(
  url: string,
  advanced: McpAdvanced | undefined,
  message: Message,
): Promise<McpHttpRequest> {
  const query = new URLSearchParams(
    (advanced?.query ?? []).map(({ name, value }) => [name, value]),
  ).toString();
  return {
    // Added to the end: what the address already has stays as it is.
    url: query === "" ? url : `${url}${url.includes("?") ? "&" : "?"}${query}`,
    headers: Object.fromEntries(
      (advanced?.headers ?? []).map(({ name, value }) => [
        name.toLowerCase(),
        value,
      ]),
    ),
    ...(await bodyOf(advanced?.body ?? null, message)),
  };
}

/**
 * How a secret may come back in what a server says: as it is, as a query
 * parameter or form field writes it, or, of a header such as `Basic …`,
 * its credential alone.
 */
export function secretForms(secret: string): string[] {
  const credential = /^(?:api-?key|basic|bearer|key|token) +(\S+)$/i.exec(
    secret,
  )?.[1];
  return [
    ...new Set(
      [secret, ...(credential === undefined ? [] : [credential])].flatMap(
        (each) => [
          each,
          encodeURIComponent(each),
          new URLSearchParams([["", each]]).toString().slice(1),
        ],
      ),
    ),
  ].filter((each) => each !== "");
}
