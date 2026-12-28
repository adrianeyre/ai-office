import { apiErrorSchema, csrfHeader, type ApiError } from "@ai-office/shared";

import { trackRequest } from "./activity.ts";

/**
 * Sends `body` as JSON, with the session's CSRF token when there is a
 * session. Resolves with the response, whatever its status. The Owner
 * asked for it, so the Activity indicator shows it until it is answered.
 */
export function sendJson(
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  body: unknown,
  csrfToken?: string,
  /** More headers, such as what the page read of an issue it acts on. */
  headers: Readonly<Record<string, string>> = {},
): Promise<Response> {
  return trackRequest(
    method,
    url,
    fetch(url, {
      method,
      headers: {
        "content-type": "application/json",
        ...(csrfToken === undefined ? {} : { [csrfHeader]: csrfToken }),
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  );
}

/**
 * Sends a DELETE, with the session's CSRF token when there is a session,
 * shown by the Activity indicator until it is answered.
 */
export function sendDelete(url: string, csrfToken?: string): Promise<Response> {
  return trackRequest(
    "DELETE",
    url,
    fetch(url, {
      method: "DELETE",
      headers: csrfToken === undefined ? {} : { [csrfHeader]: csrfToken },
    }),
  );
}

/** POSTs `body` as JSON; see `sendJson`. */
export function postJson(
  url: string,
  body: unknown,
  csrfToken?: string,
  headers?: Readonly<Record<string, string>>,
): Promise<Response> {
  return sendJson("POST", url, body, csrfToken, headers);
}

/** A request the API refused, with what it said. */
export class ApiRequestError extends Error {
  readonly status: number;
  readonly body: ApiError;

  constructor(status: number, body: ApiError) {
    super(body.message ?? `The server answered ${String(status)}.`);
    this.name = "ApiRequestError";
    this.status = status;
    this.body = body;
  }
}

/** GETs `url` and parses the body, or throws an `ApiRequestError`. */
export async function getJson<Body>(
  url: string,
  schema: { parse(data: unknown): Body },
): Promise<Body> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new ApiRequestError(response.status, await readApiError(response));
  }
  return schema.parse(await response.json());
}

/** The API error `response` carries, or a general one if it carries none. */
export async function readApiError(response: Response): Promise<ApiError> {
  const parsed = apiErrorSchema.safeParse(
    await response.json().catch(() => undefined),
  );
  return parsed.success
    ? parsed.data
    : {
        error: "unexpected_response",
        message: `The server answered ${String(response.status)}.`,
      };
}

/** Full page loads, so the server decides where they land (tests stub it). */
export const browser = {
  load(url: string): void {
    window.location.assign(url);
  },
  /** The same, leaving no way back to the page it was asked from. */
  replace(url: string): void {
    window.location.replace(url);
  },
};
