import { ownerUrlProblem } from "@ai-office/shared";
import { z } from "zod";

import { maxCredential, McpError } from "./errors.ts";
import { readText, send } from "./http.ts";

// Signing in to an MCP Server with OAuth (MCP Servers PRD, FR-280): where
// it signs in, found from the server itself; registering with it, where it
// takes that; and each step of the authorization code flow with PKCE. Every
// address comes from the outside, so each is held to ADR 0007 before
// anything is sent to it, and a sign-in is only ever finished with the
// service it was begun with (`issuer`). Nothing here is logged.

/** What is not secret about a server's sign-in; kept with the server. */
export const mcpOAuthSchema = z.object({
  /** The service that signs the Owner in, as it names itself. */
  issuer: z.string(),
  authorizationEndpoint: z.string(),
  tokenEndpoint: z.string(),
  registrationEndpoint: z.string().nullable(),
  revocationEndpoint: z.string().nullable(),
  /** Whether it says it names itself in what it sends the browser back with. */
  namesItself: z.boolean(),
  /** How it takes a client's secret; empty when it does not say. */
  authMethods: z.array(z.string()),
  /** What a token is asked for: the server, as it names itself. */
  resource: z.string(),
  scopes: z.array(z.string()),
  /** The OAuth app; null until there is one. */
  clientId: z.string().nullable(),
  /** Whose app it is: the Owner's, or one AI Office registered. */
  clientFrom: z.enum(["owner", "registered"]).nullable(),
});
export type McpOAuth = z.infer<typeof mcpOAuthSchema>;

/** The tokens a sign-in, or its renewal, gave. */
export interface McpTokens {
  readonly accessToken: string;
  /** Null when it gave none: a renewal then keeps the one there was. */
  readonly refreshToken: string | null;
  /** In how many seconds the access token expires; null if it does not say. */
  readonly expiresIn: number | null;
}

/** The service said no, in OAuth's own terms. */
export class McpOAuthRefusal extends Error {
  /** OAuth's code for why, such as `invalid_grant`. */
  readonly code: string;
  readonly description: string | undefined;
  constructor(code: string, description?: string) {
    super(`The service refused: ${code}`);
    this.name = "McpOAuthRefusal";
    this.code = code;
    this.description = description;
  }
}

const maxDocument = 256 * 1024;
const timeoutMs = 15_000;

const url = z.string().max(2000);
const resourceSchema = z.object({
  resource: url,
  authorization_servers: z.array(url).optional(),
  scopes_supported: z.array(z.string()).optional(),
});
const serverSchema = z.object({
  issuer: url,
  authorization_endpoint: url,
  token_endpoint: url,
  registration_endpoint: url.optional(),
  revocation_endpoint: url.optional(),
  code_challenge_methods_supported: z.array(z.string()).optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
  authorization_response_iss_parameter_supported: z.boolean().optional(),
  scopes_supported: z.array(z.string()).optional(),
});

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/** An address a service gave, refused if AI Office may not use it. */
const usable = (value: string): string => {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new McpError("unreadable", {
      details: "Its sign-in address is not an address.",
    });
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new McpError("unreadable", {
      details: `Its sign-in address begins with ${parsed.protocol}`,
    });
  }
  if (ownerUrlProblem(value, "Its sign-in address") !== undefined) {
    throw new McpError("blocked_address", {
      details: `Its sign-in address is on ${parsed.hostname}.`,
    });
  }
  return parsed.href;
};

/** Two names for one service: the same but for a slash at the end. */
export const sameIssuer = (a: string, b: string): boolean =>
  a.replace(/\/$/, "") === b.replace(/\/$/, "");

/** Whether two hosts are plainly one service's: the same, or one in the other. */
const related = (a: string, b: string): boolean =>
  a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

/**
 * Where the Owner would sign in, when that is not plainly the service the
 * server is: its host, and who would then hold the sign-in. A server names
 * where it signs in itself, so a hostile one could name a real service, and
 * be given what the Owner agrees to there. `known` is for a server AI Office
 * knows the address of, whose sign-in may be on another of its hosts.
 */
export function signInElsewhere(
  serverUrl: string,
  oauth: Pick<McpOAuth, "issuer" | "authorizationEndpoint">,
  known: boolean,
): { readonly at: string; readonly holders: readonly string[] } | undefined {
  const at = new URL(oauth.authorizationEndpoint).hostname;
  const server = new URL(serverUrl).hostname;
  const issuer = new URL(oauth.issuer).hostname;
  return related(at, issuer) && (known || related(at, server))
    ? undefined
    : { at, holders: [...new Set([server, issuer])].filter((h) => h !== at) };
}

/** A document at the first of `addresses` that has one. */
async function documentAt<Document>(
  fetchTo: typeof fetch,
  addresses: readonly string[],
  schema: z.ZodType<Document>,
): Promise<Document | undefined> {
  for (const address of addresses) {
    let response: Response;
    try {
      response = await send(fetchTo, usable(address), {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      // Sent on to some other page: there is no document here.
      if (error instanceof McpError && error.kind === "redirected") {
        continue;
      }
      throw error;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      continue;
    }
    const parsed = schema.safeParse(
      parseJson(await readText(response, maxDocument)),
    );
    if (parsed.success) {
      return parsed.data;
    }
  }
  return undefined;
}

/** A well-known address, before an address's own path. */
const wellKnown = (address: URL, name: string, path: string): string =>
  `${address.origin}/.well-known/${name}${path === "/" ? "" : path}`;

/** A quoted value in a `WWW-Authenticate` header. */
const challenged = (
  challenge: string | undefined,
  name: string,
): string | undefined =>
  challenge === undefined
    ? undefined
    : new RegExp(`(?:^|[\\s,])${name}="([^"]*)"`, "i").exec(challenge)?.[1];

/** Whether a server's own name for itself covers its address. */
const covers = (resource: string, server: URL): boolean => {
  let named: URL;
  try {
    named = new URL(resource);
  } catch {
    return false;
  }
  const path = named.pathname.replace(/\/$/, "");
  return (
    named.origin === server.origin &&
    (path === "" ||
      server.pathname === path ||
      server.pathname.startsWith(`${path}/`))
  );
};

/**
 * Finds where a server signs in, from what it said when it refused a call
 * without one (`challenge`), or at the addresses the specification gives.
 * Undefined when it says nowhere.
 */
export async function discoverSignIn(
  fetchTo: typeof fetch,
  options: {
    readonly url: string;
    readonly challenge?: string | undefined;
    /** The scopes to ask for; those the server names when not given. */
    readonly scopes?: readonly string[] | undefined;
  },
): Promise<McpOAuth | undefined> {
  const server = new URL(options.url);
  const named = challenged(options.challenge, "resource_metadata");
  const resource = await documentAt(
    fetchTo,
    [
      ...(named === undefined ? [] : [named]),
      wellKnown(server, "oauth-protected-resource", server.pathname),
      wellKnown(server, "oauth-protected-resource", "/"),
    ],
    resourceSchema,
  );
  if (resource !== undefined && !covers(resource.resource, server)) {
    throw new McpError("unreadable", {
      details: `It names itself ${resource.resource}, which is not this address.`,
    });
  }
  const issuer = new URL(
    usable(resource?.authorization_servers?.[0] ?? server.origin),
  );
  const path = issuer.pathname.replace(/\/$/, "");
  const found = await documentAt(
    fetchTo,
    [
      wellKnown(issuer, "oauth-authorization-server", path),
      wellKnown(issuer, "openid-configuration", path),
      ...(path === ""
        ? []
        : [`${issuer.origin}${path}/.well-known/openid-configuration`]),
    ],
    serverSchema,
  );
  if (found === undefined) {
    return undefined;
  }
  // A document that speaks for another service could pass its tokens off as
  // this one's.
  if (!sameIssuer(found.issuer, issuer.href)) {
    throw new McpError("unreadable", {
      details: `Its sign-in names itself ${found.issuer}, not ${issuer.href}.`,
    });
  }
  if (found.code_challenge_methods_supported?.includes("S256") !== true) {
    throw new McpError("unsupported", {
      details: "Its sign-in does not offer PKCE (S256).",
    });
  }
  const scopes =
    options.scopes ??
    challenged(options.challenge, "scope")?.split(/\s+/).filter(Boolean) ??
    resource?.scopes_supported ??
    [];
  // What lets a sign-in be renewed, where the service offers it by name.
  const offline = "offline_access";
  return {
    issuer: found.issuer,
    authorizationEndpoint: usable(found.authorization_endpoint),
    tokenEndpoint: usable(found.token_endpoint),
    registrationEndpoint:
      found.registration_endpoint === undefined
        ? null
        : usable(found.registration_endpoint),
    revocationEndpoint:
      found.revocation_endpoint === undefined
        ? null
        : usable(found.revocation_endpoint),
    namesItself: found.authorization_response_iss_parameter_supported === true,
    authMethods: found.token_endpoint_auth_methods_supported ?? [],
    resource: resource?.resource ?? server.href,
    scopes: [
      ...new Set([
        ...scopes,
        ...(found.scopes_supported?.includes(offline) === true
          ? [offline]
          : []),
      ]),
    ],
    clientId: null,
    clientFrom: null,
  };
}

const refusalSchema = z.object({
  error: z.string().max(200),
  error_description: z.string().optional().catch(undefined),
});

const refusalOf = (text: string): McpOAuthRefusal | undefined => {
  const parsed = refusalSchema.safeParse(parseJson(text));
  return parsed.success
    ? new McpOAuthRefusal(parsed.data.error, parsed.data.error_description)
    : undefined;
};

/** Registers AI Office as a client, where the service takes that. */
export async function registerClient(
  fetchTo: typeof fetch,
  oauth: McpOAuth & { readonly registrationEndpoint: string },
  redirectUri: string,
): Promise<{
  readonly clientId: string;
  readonly clientSecret: string | null;
}> {
  const response = await send(fetchTo, usable(oauth.registrationEndpoint), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: "AI Office",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method:
        oauth.authMethods.length === 0 || oauth.authMethods.includes("none")
          ? "none"
          : (oauth.authMethods[0] ?? "none"),
      application_type: redirectUri.startsWith("https:") ? "web" : "native",
      ...(oauth.scopes.length === 0 ? {} : { scope: oauth.scopes.join(" ") }),
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await readText(response, maxDocument);
  if (!response.ok) {
    throw refusalOf(text) ?? new McpError("server_error", { details: text });
  }
  const parsed = z
    .object({
      client_id: z.string().min(1).max(4000),
      client_secret: z.string().min(1).max(maxCredential).nullish(),
    })
    .safeParse(parseJson(text));
  if (!parsed.success) {
    throw new McpError("unreadable", {
      details: "Its registration gave no client ID.",
    });
  }
  return {
    clientId: parsed.data.client_id,
    clientSecret: parsed.data.client_secret ?? null,
  };
}

/** Where the Owner's browser goes to sign in. */
export function signInUrl(
  oauth: McpOAuth & { readonly clientId: string },
  options: {
    readonly redirectUri: string;
    readonly state: string;
    readonly challenge: string;
  },
): string {
  const address = new URL(usable(oauth.authorizationEndpoint));
  const parameters: Record<string, string> = {
    response_type: "code",
    client_id: oauth.clientId,
    redirect_uri: options.redirectUri,
    state: options.state,
    code_challenge: options.challenge,
    code_challenge_method: "S256",
    resource: oauth.resource,
    ...(oauth.scopes.length === 0 ? {} : { scope: oauth.scopes.join(" ") }),
    // Google gives a sign-in that can be renewed only when asked this way.
    ...(sameIssuer(oauth.issuer, "https://accounts.google.com")
      ? { access_type: "offline", prompt: "consent" }
      : {}),
  };
  for (const [name, value] of Object.entries(parameters)) {
    address.searchParams.set(name, value);
  }
  return address.href;
}

/** POSTs a form as the client: its secret where the service takes it. */
async function postAsClient(
  fetchTo: typeof fetch,
  oauth: McpOAuth & { readonly clientId: string },
  clientSecret: string | null,
  address: string,
  form: Readonly<Record<string, string>>,
): Promise<{
  readonly ok: boolean;
  readonly status: number;
  readonly text: string;
}> {
  // In a header only where the body is not taken: more services read the
  // body, whatever they say.
  const basic =
    clientSecret !== null &&
    oauth.authMethods.length > 0 &&
    !oauth.authMethods.includes("client_secret_post") &&
    oauth.authMethods.includes("client_secret_basic");
  const response = await send(fetchTo, usable(address), {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
      ...(basic
        ? {
            authorization: `Basic ${Buffer.from(
              `${encodeURIComponent(oauth.clientId)}:${encodeURIComponent(clientSecret)}`,
            ).toString("base64")}`,
          }
        : {}),
    },
    body: new URLSearchParams({
      ...form,
      ...(basic
        ? {}
        : {
            client_id: oauth.clientId,
            ...(clientSecret === null ? {} : { client_secret: clientSecret }),
          }),
    }).toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return {
    ok: response.ok,
    status: response.status,
    text: await readText(response, maxDocument),
  };
}

/** A credential a service gave: of a length to keep, that a header can carry. */
const credential = z
  .string()
  .min(1)
  .max(maxCredential)
  .regex(/^[\x20-\x7e]+$/);
const tokensSchema = z.object({
  access_token: credential,
  refresh_token: credential.nullish(),
  expires_in: z.coerce.number().positive().nullish().catch(null),
});

/** Asks the token endpoint, for a sign-in or its renewal. */
async function tokensFor(
  fetchTo: typeof fetch,
  oauth: McpOAuth & { readonly clientId: string },
  clientSecret: string | null,
  form: Readonly<Record<string, string>>,
): Promise<McpTokens> {
  const { ok, status, text } = await postAsClient(
    fetchTo,
    oauth,
    clientSecret,
    oauth.tokenEndpoint,
    { ...form, resource: oauth.resource },
  );
  const parsed = tokensSchema.safeParse(parseJson(text));
  if (ok && parsed.success) {
    return {
      accessToken: parsed.data.access_token,
      refreshToken: parsed.data.refresh_token ?? null,
      expiresIn: parsed.data.expires_in ?? null,
    };
  }
  // Some services say no with a 200.
  const refusal = refusalOf(text);
  if (refusal !== undefined && status < 500 && status !== 429) {
    throw refusal;
  }
  throw new McpError(
    status === 429
      ? "rate_limited"
      : status >= 500
        ? "server_error"
        : "unreadable",
    // Never the body: it may hold a token AI Office could not make out.
    { details: `Its sign-in answered HTTP ${String(status)}.` },
  );
}

/** Finishes a sign-in with the code the browser brought back. */
export const exchangeSignIn = (
  fetchTo: typeof fetch,
  oauth: McpOAuth & { readonly clientId: string },
  clientSecret: string | null,
  options: {
    readonly code: string;
    readonly verifier: string;
    readonly redirectUri: string;
  },
): Promise<McpTokens> =>
  tokensFor(fetchTo, oauth, clientSecret, {
    grant_type: "authorization_code",
    code: options.code,
    code_verifier: options.verifier,
    redirect_uri: options.redirectUri,
  });

/** Renews a sign-in before it expires. */
export const renewSignIn = (
  fetchTo: typeof fetch,
  oauth: McpOAuth & { readonly clientId: string },
  clientSecret: string | null,
  refreshToken: string,
): Promise<McpTokens> =>
  tokensFor(fetchTo, oauth, clientSecret, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });

/** Whether a refusal to renew means the sign-in is over. */
export const isSignInOver = (error: unknown): boolean =>
  error instanceof McpOAuthRefusal &&
  ![
    "temporarily_unavailable",
    "server_error",
    "ratelimited",
    "slow_down",
  ].includes(error.code);

/** Withdraws a sign-in at the service; whether it did (FR-283). */
export async function withdrawSignIn(
  fetchTo: typeof fetch,
  oauth: McpOAuth & { readonly clientId: string },
  clientSecret: string | null,
  tokens: { readonly refresh: string | null; readonly access: string | null },
): Promise<boolean> {
  const { revocationEndpoint } = oauth;
  const token = tokens.refresh ?? tokens.access;
  if (revocationEndpoint === null || token === null) {
    return false;
  }
  try {
    const { ok } = await postAsClient(
      fetchTo,
      oauth,
      clientSecret,
      revocationEndpoint,
      {
        token,
        token_type_hint:
          tokens.refresh === null ? "access_token" : "refresh_token",
      },
    );
    return ok;
  } catch {
    return false;
  }
}
