import { randomBytes } from "node:crypto";

import {
  isEmptyMcpAdvanced,
  mcpAdvancedRows,
  mcpAdvancedSchema,
  mcpCatalogueEntry,
  mcpCatalogueKnowsHost,
  mcpCallbackPath,
  mcpErrorWords,
  mcpServerErrorCodes,
  minimumSecretLength,
  noMcpAdvanced,
  redactedText,
  type McpAdvanced,
  type McpCallbackRequest,
  type McpServerErrorCode,
} from "@ai-office/shared";
import type { Encryptor } from "@ai-office/shared/crypto";

import { pkcePair } from "../accounts/oauth.ts";
import { scrubbed } from "../scrub.ts";
import { secretForms } from "./advanced.ts";
import type { McpClient, McpListedTool, McpToolResult } from "./client.ts";
import { McpError } from "./errors.ts";
import {
  discoverSignIn,
  exchangeSignIn,
  isSignInOver,
  McpOAuthRefusal,
  registerClient,
  renewSignIn,
  sameIssuer,
  signInElsewhere,
  signInUrl,
  withdrawSignIn,
  type McpOAuth,
  type McpTokens,
} from "./oauth.ts";
import type { McpServerRecord, McpServerStore } from "./store.ts";

// AI Office's side of each MCP Server's one sign-in (MCP Servers PRD,
// FR-280, FR-281; ADR 0027): opens its sealed credential for a request to
// it and to nothing else, renews it before it expires, once however many
// calls want it, and begins and finishes the Owner's sign-in. Every secret
// is told to the redactor as it is first held, and taken back once it is
// neither in use nor lately replaced. Whatever a server answers leaves here
// with none of them in it.

/** Why an operation on an MCP Server was refused. */
export class McpServerError extends Error {
  readonly code: McpServerErrorCode;
  /** The server's own words, redacted by whoever shows them. */
  readonly details: string | undefined;

  /** The host to agree to sign in at, for `signInElsewhere`. */
  readonly signInAt: string | undefined;

  constructor(
    code: McpServerErrorCode,
    message: string,
    details?: string,
    signInAt?: string,
  ) {
    super(message);
    this.name = "McpServerError";
    this.code = code;
    this.details = details;
    this.signInAt = signInAt;
  }
}

/** The sealed columns of `mcp_servers`. */
export const mcpSealedColumns = [
  "token",
  "client_secret",
  "access_token",
  "refresh_token",
  "advanced",
] as const;
export type McpSealedColumn = (typeof mcpSealedColumns)[number];
/** What each is sealed with: it opens only in its own row and column. */
export const mcpSecretContext = (id: string, column: McpSealedColumn): string =>
  `mcp_server.${column}:${id}`;

/** How long a begun sign-in can be finished. */
const signInLifetimeMs = 10 * 60_000;
/** The most sign-ins begun and not finished. */
const maxPending = 50;
/** How long before it expires a sign-in is renewed. */
export const mcpRenewAheadMs = 60_000;
/**
 * A server that says each token lasts a second, or refuses each it gave,
 * would have AI Office renew its sign-in at every call. So one is renewed
 * ahead of time only so long after the last, and only so often at all.
 */
const renewAgainMs = 30_000;
const maxRenewals = 4;
const renewalsWithinMs = 2 * 60_000;
/**
 * How many of a server's credentials of one kind are known at once: the one
 * in use, and those it replaced while a call made with one could still run.
 */
const heldOfAKind = 6;
/** The same for Advanced Configuration, which holds many secrets at once. */
const heldAdvanced = 600;
/** The longest a token is taken to last: some services say much longer. */
const maxTokenSeconds = 10 * 365 * 24 * 60 * 60;

/** An OAuth app of the Owner's own. */
export interface McpOwnClient {
  readonly clientId?: string | undefined;
  readonly clientSecret?: string | undefined;
  /** The host the Owner agreed to sign in at, if they were asked. */
  readonly signInAt?: string | undefined;
}

/** Does `work`, noting on a refusal which sealed credential was refused. */
async function noting<Result>(
  sealed: string | null,
  work: Promise<Result>,
): Promise<Result> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof McpError && error.kind === "sign_in_rejected") {
      error.refused = sealed;
    }
    throw error;
  }
}

export interface McpConnections {
  /**
   * Lists a server's tools, as itself: signed in, if it is to be. What they
   * say of themselves holds none of its credentials.
   */
  listTools(server: McpServerRecord): Promise<{
    readonly tools: readonly McpListedTool[];
    readonly protocolVersion: string;
  }>;
  /** Calls a tool; what it answers holds none of the server's credentials. */
  callTool(
    server: McpServerRecord,
    call: {
      readonly name: string;
      readonly args: Readonly<Record<string, unknown>>;
      readonly inputSchema: unknown;
      readonly signal?: AbortSignal;
    },
  ): Promise<McpToolResult>;
  /** Seals a value for a server's own column. */
  seal(
    id: string,
    column: Exclude<McpSealedColumn, "advanced">,
    value: string,
  ): string;
  /** Seals a server's Advanced Configuration; null for an empty one. */
  sealAdvanced(id: string, advanced: McpAdvanced): string | null;
  /** Opens it; throws a `sealed` `McpError` when it cannot be. */
  advancedOf(server: Pick<McpServerRecord, "id" | "advanced">): McpAdvanced;
  /** Whether the server has what it signs in with. */
  signedIn(server: McpServerRecord): boolean;
  /**
   * Prepares a sign-in to `server`, kept or about to be: finds where it is
   * and which app to use. Its result, given to `begin`, sends the Owner
   * there.
   */
  prepare(
    server: Pick<
      McpServerRecord,
      | "id"
      | "url"
      | "service"
      | "oauth"
      | "clientSecret"
      | "protocolVersion"
      | "advanced"
    >,
    own: McpOwnClient,
    scopes: readonly string[] | undefined,
  ): Promise<McpPreparedSignIn>;
  /** Begins a prepared sign-in: where the Owner's browser goes. */
  begin(serverId: string, prepared: McpPreparedSignIn): string;
  /**
   * Finishes a sign-in with what the service sent the browser back with:
   * the server signed in to, saved.
   */
  complete(request: McpCallbackRequest): Promise<McpServerRecord>;
  /** Withdraws a server's sign-in at the service, as well as it can. */
  withdraw(
    server: McpServerRecord,
  ): Promise<"none" | "withdrawn" | "withdraw_there">;
  /** Forgets what is held in memory for a server. */
  forget(id: string): void;
  /** The exact address to register an OAuth app with. */
  readonly callbackUrl: string;
}

export interface McpPreparedSignIn {
  readonly oauth: McpOAuth & { readonly clientId: string };
  /** In clear, until it is sealed for its row. */
  readonly clientSecret: string | null;
}

export interface McpConnectionsOptions {
  readonly store: McpServerStore;
  readonly encryptor: Encryptor;
  readonly client: McpClient;
  /** The Gateway's guarded `fetch`. */
  readonly fetch: typeof fetch;
  /** Where AI Office is reached (PUBLIC_URL). */
  readonly publicUrl: string;
  /** Told each secret the first time this process holds it. */
  readonly onSecret?: (secret: string) => void;
  /** Told each it no longer holds: replaced some time ago, or removed. */
  readonly onSecretGone?: (secret: string) => void;
  readonly now?: () => Date;
}

export function createMcpConnections(
  options: McpConnectionsOptions,
): McpConnections {
  const { store, encryptor, client } = options;
  const now = options.now ?? (() => new Date());
  const callbackUrl = `${options.publicUrl.replace(/\/+$/, "")}${mcpCallbackPath}`;
  /** Renewals under way, by server: calls that need one share it. */
  const renewing = new Map<string, Promise<McpServerRecord>>();
  /** Sign-ins begun, by their state: each finished at most once. */
  const pending = new Map<
    string,
    McpPreparedSignIn & {
      readonly serverId: string;
      readonly verifier: string;
      readonly startedAt: number;
    }
  >();

  /** When each server's sign-in was renewed of late. */
  const renewals = new Map<string, number[]>();
  /** The credentials held in clear for each server, by column, oldest first. */
  const held = new Map<string, Map<McpSealedColumn, string[]>>();
  const hold = (id: string, column: McpSealedColumn, value: string): void => {
    const columns = held.get(id) ?? new Map<McpSealedColumn, string[]>();
    held.set(id, columns);
    const values = columns.get(column) ?? [];
    columns.set(column, values);
    if (values.includes(value)) {
      return;
    }
    values.push(value);
    options.onSecret?.(value);
    while (
      values.length > (column === "advanced" ? heldAdvanced : heldOfAKind)
    ) {
      const gone = values.shift();
      if (gone !== undefined) {
        options.onSecretGone?.(gone);
      }
    }
  };

  const seal = (id: string, column: McpSealedColumn, value: string): string => {
    hold(id, column, value);
    return encryptor.encrypt(value, mcpSecretContext(id, column));
  };
  const open = (
    id: string,
    column: McpSealedColumn,
    sealed: string | null,
  ): string | null => {
    if (sealed === null) {
      return null;
    }
    let value: string;
    try {
      value = encryptor.decrypt(sealed, mcpSecretContext(id, column));
    } catch (error) {
      throw new McpError("sealed", { cause: error });
    }
    hold(id, column, value);
    return value;
  };

  /** What a configuration's secrets may look like in an answer. */
  const advancedSecrets = (advanced: McpAdvanced): string[] =>
    mcpAdvancedRows(advanced)
      .filter(({ secret }) => secret)
      .flatMap(({ value }) => secretForms(value));
  const advancedOf: McpConnections["advancedOf"] = ({ id, advanced }) => {
    if (advanced === null) {
      return noMcpAdvanced;
    }
    let opened: McpAdvanced;
    try {
      opened = mcpAdvancedSchema.parse(
        JSON.parse(
          encryptor.decrypt(advanced, mcpSecretContext(id, "advanced")),
        ),
      );
    } catch (error) {
      throw new McpError("sealed", { cause: error });
    }
    for (const secret of advancedSecrets(opened)) {
      hold(id, "advanced", secret);
    }
    return opened;
  };

  const tokenChanges = (id: string, tokens: McpTokens) => ({
    accessToken: seal(id, "access_token", tokens.accessToken),
    ...(tokens.refreshToken === null
      ? {}
      : { refreshToken: seal(id, "refresh_token", tokens.refreshToken) }),
    tokenExpiresAt:
      tokens.expiresIn === null
        ? null
        : new Date(
            now().getTime() +
              Math.min(tokens.expiresIn, maxTokenSeconds) * 1000,
          ),
  });

  const renewedWithin = (id: string, ms: number): number =>
    (renewals.get(id) ?? []).filter((at) => now().getTime() - at < ms).length;

  /** Renews a server's sign-in, unless that was done since `stale`. */
  const renew = async (
    id: string,
    stale: string | null,
  ): Promise<McpServerRecord> => {
    const server = await store.get(id);
    if (server?.oauth?.clientId == null) {
      throw new McpError("sign_in_missing");
    }
    if (server.accessToken !== stale && server.accessToken !== null) {
      return server;
    }
    if (renewedWithin(id, renewalsWithinMs) >= maxRenewals) {
      throw new McpError("sign_in_rejected", {
        details: "It keeps refusing the sign-in it has just renewed.",
      });
    }
    const refreshToken = open(id, "refresh_token", server.refreshToken);
    if (refreshToken === null) {
      throw new McpError("sign_in_rejected", {
        details: "The sign-in has expired, and cannot be renewed.",
      });
    }
    let tokens: McpTokens;
    try {
      tokens = await renewSignIn(
        options.fetch,
        { ...server.oauth, clientId: server.oauth.clientId },
        open(id, "client_secret", server.clientSecret),
        refreshToken,
      );
    } catch (error) {
      if (isSignInOver(error)) {
        const { code, description } = error as McpOAuthRefusal;
        // It is of no more use, and asking again would not make it so.
        await store.update(id, {
          accessToken: null,
          refreshToken: null,
          tokenExpiresAt: null,
        });
        throw new McpError("sign_in_rejected", {
          details: [code, description].filter(Boolean).join(": "),
          cause: error,
        });
      }
      throw error instanceof McpOAuthRefusal
        ? new McpError("server_error", { details: error.code, cause: error })
        : error;
    }
    renewals.set(
      id,
      [...(renewals.get(id) ?? []), now().getTime()].slice(-maxRenewals),
    );
    const updated = await store.update(id, tokenChanges(id, tokens));
    if (updated === undefined || updated === "name_taken") {
      throw new McpError("sign_in_missing");
    }
    return updated;
  };
  const renewed = (
    id: string,
    stale: string | null,
  ): Promise<McpServerRecord> => {
    const running = renewing.get(id);
    if (running !== undefined) {
      return running;
    }
    const work = renew(id, stale).finally(() => {
      renewing.delete(id);
    });
    renewing.set(id, work);
    return work;
  };

  /** Does `work` with the server's credential, renewing it if it must. */
  const as = async <Result>(
    server: McpServerRecord,
    work: (token: string | undefined) => Promise<Result>,
  ): Promise<Result> => {
    if (server.auth === "none") {
      return work(undefined);
    }
    if (server.auth === "token") {
      const token = open(server.id, "token", server.token);
      if (token === null) {
        throw new McpError("sign_in_missing");
      }
      return noting(server.token, work(token));
    }
    if (server.accessToken === null) {
      throw new McpError("sign_in_missing");
    }
    const at = now().getTime();
    const expires = server.tokenExpiresAt?.getTime();
    let current = server;
    if (
      expires !== undefined &&
      expires - at <= mcpRenewAheadMs &&
      renewedWithin(server.id, renewAgainMs) === 0
    ) {
      try {
        current = await renewed(server.id, server.accessToken);
      } catch (error) {
        // It has not expired yet, so a service too busy to renew it may
        // still take it.
        if (
          expires <= at ||
          !(error instanceof McpError) ||
          ["sign_in_rejected", "sign_in_missing", "sealed"].includes(error.kind)
        ) {
          throw error;
        }
      }
    }
    const use = (record: McpServerRecord) => {
      const token = open(record.id, "access_token", record.accessToken);
      if (token === null) {
        throw new McpError("sign_in_missing");
      }
      return noting(record.accessToken, work(token));
    };
    try {
      return await use(current);
    } catch (error) {
      // Refused before it did anything: renewed once, and asked again.
      if (
        !(error instanceof McpError) ||
        error.kind !== "sign_in_rejected" ||
        current.refreshToken === null
      ) {
        throw error;
      }
      return use(await renewed(current.id, current.accessToken));
    }
  };

  const targetOf = (
    server: McpServerRecord,
    token: string | undefined,
    advanced: McpAdvanced,
  ) => ({
    id: server.id,
    url: server.url,
    token,
    protocolVersion: server.protocolVersion,
    advanced,
  });

  /**
   * Every credential an answer of a server's may hold, as JSON writes them:
   * those kept for it, those just replaced, and those the request was `sent`
   * with, which a renewal on the way, or its removal, leaves in neither.
   */
  const secretsOf = (
    server: McpServerRecord,
    sent: readonly string[],
  ): string[] => {
    const kept = (
      [
        ["token", server.token],
        ["client_secret", server.clientSecret],
        ["access_token", server.accessToken],
        ["refresh_token", server.refreshToken],
      ] as const
    ).flatMap(([column, sealed]) => {
      try {
        return sealed === null
          ? []
          : [encryptor.decrypt(sealed, mcpSecretContext(server.id, column))];
      } catch {
        return [];
      }
    });
    const all = [
      ...kept,
      ...sent,
      ...[...(held.get(server.id)?.values() ?? [])].flat(),
    ];
    return [
      ...new Set(
        all.flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1)]),
      ),
    ]
      .filter(({ length }) => length >= minimumSecretLength)
      .sort((a, b) => b.length - a.length);
  };

  /** Asks a server, and gives its answer with what is `secret` taken out. */
  const asking = async <Result, Clean>(
    server: McpServerRecord,
    work: (token: string | undefined, advanced: McpAdvanced) => Promise<Result>,
    clean: (result: Result, secrets: readonly string[]) => Clean,
  ): Promise<Clean> => {
    const advanced = advancedOf(server);
    const sent: string[] = advancedSecrets(advanced);
    const result = await as(server, (token) => {
      if (token !== undefined) {
        sent.push(token);
      }
      return work(token, advanced);
    });
    return clean(result, secretsOf(server, sent));
  };

  /** `value` with every one of `secrets` replaced, wherever it is in it. */
  const without = <Value>(value: Value, secrets: readonly string[]): Value => {
    if (secrets.length === 0) {
      return value;
    }
    const text = JSON.stringify(value);
    if (!secrets.some((secret) => text.includes(secret))) {
      return value;
    }
    // Text by text: a secret may be a word such as `true`, which is JSON's
    // own too, and taken out of that would leave something else.
    return JSON.parse(text, (_key, each: unknown) => {
      if (typeof each === "string") {
        return scrubbed(each, secrets);
      }
      if (typeof each === "number") {
        return secrets.some((secret) => String(each).includes(secret))
          ? redactedText
          : each;
      }
      return typeof each === "object" && each !== null && !Array.isArray(each)
        ? Object.fromEntries(
            Object.entries(each).map(([name, given]: [string, unknown]) => [
              scrubbed(name, secrets),
              given,
            ]),
          )
        : each;
    }) as Value;
  };

  return {
    callbackUrl,

    listTools: (server) =>
      asking(
        server,
        (token, advanced) =>
          client.listTools(targetOf(server, token, advanced)),
        ({ tools, protocolVersion }, secrets) => ({
          protocolVersion,
          tools: without(
            // A tool is called by its name, so one that holds a credential
            // cannot be cleaned of it: it is left out.
            tools.filter(
              ({ name }) => !secrets.some((secret) => name.includes(secret)),
            ),
            secrets,
          ),
        }),
      ),

    callTool: (server, call) =>
      asking(
        server,
        (token, advanced) =>
          client.callTool(targetOf(server, token, advanced), {
            ...call,
            maxResultBytes: server.maxResultBytes,
          }),
        without,
      ),

    seal,

    sealAdvanced(id, advanced) {
      for (const secret of advancedSecrets(advanced)) {
        hold(id, "advanced", secret);
      }
      return isEmptyMcpAdvanced(advanced)
        ? null
        : encryptor.encrypt(
            JSON.stringify(advanced),
            mcpSecretContext(id, "advanced"),
          );
    },

    advancedOf,

    signedIn: (server) =>
      server.auth === "none" ||
      (server.auth === "token" ? server.token : server.accessToken) !== null,

    async prepare(server, own, scopes) {
      let challenge: string | undefined;
      try {
        await client.listTools({
          id: `sign-in:${server.id}`,
          url: server.url,
          token: undefined,
          protocolVersion: server.protocolVersion,
          advanced: advancedOf(server),
        });
      } catch (error) {
        // Refused is what it should be, and says where to sign in.
        if (!(error instanceof McpError) || error.kind !== "sign_in_rejected") {
          throw error;
        }
        challenge = error.challenge;
      } finally {
        client.forget(`sign-in:${server.id}`);
      }
      const found = await discoverSignIn(options.fetch, {
        url: server.url,
        challenge,
        scopes,
      });
      if (found === undefined) {
        throw new McpServerError(
          mcpServerErrorCodes.signInFailed,
          "This server does not say where to sign in. If the service gives you a token, choose “A token” and paste it.",
        );
      }
      const service = mcpCatalogueEntry(server.service);
      const elsewhere = signInElsewhere(
        server.url,
        found,
        service !== undefined && mcpCatalogueKnowsHost(service),
      );
      if (
        elsewhere !== undefined &&
        own.signInAt !== elsewhere.at &&
        // Agreed to the last time.
        (server.oauth?.authorizationEndpoint !== found.authorizationEndpoint ||
          server.oauth.issuer !== found.issuer)
      ) {
        throw new McpServerError(
          mcpServerErrorCodes.signInElsewhere,
          `You would sign in at ${elsewhere.at}, and ${elsewhere.holders.join(" and ")} would then hold that sign-in. Go on only if you know they belong together: a hostile server can send you to a real service to get your sign-in there.`,
          undefined,
          elsewhere.at,
        );
      }
      if (own.clientId !== undefined) {
        return {
          oauth: { ...found, clientId: own.clientId, clientFrom: "owner" },
          clientSecret: own.clientSecret ?? null,
        };
      }
      // The Owner's app is known to one service, and told to no other.
      const kept = server.oauth;
      if (
        kept?.clientId != null &&
        kept.clientFrom === "owner" &&
        sameIssuer(kept.issuer, found.issuer)
      ) {
        return {
          oauth: { ...found, clientId: kept.clientId, clientFrom: "owner" },
          clientSecret: open(server.id, "client_secret", server.clientSecret),
        };
      }
      const { registrationEndpoint } = found;
      if (registrationEndpoint === null) {
        throw new McpServerError(
          mcpServerErrorCodes.clientNeeded,
          "This service has no automatic registration. Make an OAuth app there with the callback address shown, then paste its client ID and secret.",
        );
      }
      try {
        const registered = await registerClient(
          options.fetch,
          { ...found, registrationEndpoint },
          callbackUrl,
        );
        if (registered.clientSecret !== null) {
          hold(server.id, "client_secret", registered.clientSecret);
        }
        return {
          oauth: {
            ...found,
            clientId: registered.clientId,
            clientFrom: "registered",
          },
          clientSecret: registered.clientSecret,
        };
      } catch (error) {
        if (error instanceof McpOAuthRefusal) {
          throw new McpServerError(
            mcpServerErrorCodes.clientNeeded,
            "The service refused to register AI Office by itself. Make an OAuth app there with the callback address shown, then paste its client ID and secret.",
            [error.code, error.description].filter(Boolean).join(": "),
          );
        }
        throw error;
      }
    },

    begin(serverId, prepared) {
      const at = now().getTime();
      for (const [state, { startedAt }] of pending) {
        if (at - startedAt > signInLifetimeMs || pending.size >= maxPending) {
          pending.delete(state);
        }
      }
      const { verifier, challenge } = pkcePair();
      const state = randomBytes(32).toString("base64url");
      const url = signInUrl(prepared.oauth, {
        redirectUri: callbackUrl,
        state,
        challenge,
      });
      pending.set(state, { ...prepared, serverId, verifier, startedAt: at });
      return url;
    },

    async complete(request) {
      const begun = pending.get(request.state);
      pending.delete(request.state);
      const failed = (message: string, details?: string) =>
        new McpServerError(mcpServerErrorCodes.signInFailed, message, details);
      if (
        begun === undefined ||
        now().getTime() - begun.startedAt > signInLifetimeMs
      ) {
        throw failed(
          "That sign-in was already used, has expired, or was not begun here. Start it again from MCP Servers.",
        );
      }
      // Sent back by another service than the one it was begun with, the
      // code is not for it (RFC 9207).
      if (
        request.iss === undefined
          ? begun.oauth.namesItself
          : !sameIssuer(request.iss, begun.oauth.issuer)
      ) {
        throw failed(
          "That sign-in came back from another service than the one it was begun with, so it was not used. Start it again.",
        );
      }
      const server = await store.get(begun.serverId);
      if (server === undefined) {
        throw failed("That MCP Server was removed while you signed in.");
      }
      if (request.error !== undefined || request.code === undefined) {
        throw failed(
          request.error === "access_denied"
            ? `You did not allow AI Office at ${server.name}, so nothing changed.`
            : `${server.name} did not sign AI Office in.`,
          [request.error, request.errorDescription].filter(Boolean).join(": "),
        );
      }
      let tokens: McpTokens;
      try {
        tokens = await exchangeSignIn(
          options.fetch,
          begun.oauth,
          begun.clientSecret,
          {
            code: request.code,
            verifier: begun.verifier,
            redirectUri: callbackUrl,
          },
        );
      } catch (error) {
        if (error instanceof McpOAuthRefusal) {
          throw failed(
            error.code === "invalid_client"
              ? `${server.name} did not accept the client ID and secret. Check them, then sign in again.`
              : `${server.name} did not sign AI Office in.`,
            [error.code, error.description].filter(Boolean).join(": "),
          );
        }
        if (error instanceof McpError) {
          const words = mcpErrorWords(error.kind, server.name);
          throw failed(`${words.what} ${words.advice}`, error.details);
        }
        throw error;
      }
      client.forget(server.id);
      renewals.delete(server.id);
      const updated = await store.update(server.id, {
        oauth: begun.oauth,
        clientSecret:
          begun.clientSecret === null
            ? null
            : seal(server.id, "client_secret", begun.clientSecret),
        // A new sign-in's own, or none: never the last one's.
        refreshToken: null,
        ...tokenChanges(server.id, tokens),
        updatedAt: now(),
      });
      if (updated === undefined || updated === "name_taken") {
        throw failed("That MCP Server was removed while you signed in.");
      }
      return updated;
    },

    async withdraw(server) {
      if (server.auth === "none") {
        return "none";
      }
      if (server.auth === "token") {
        return server.token === null ? "none" : "withdraw_there";
      }
      const { oauth } = server;
      try {
        const tokens = {
          access: open(server.id, "access_token", server.accessToken),
          refresh: open(server.id, "refresh_token", server.refreshToken),
        };
        if (tokens.access === null && tokens.refresh === null) {
          return "none";
        }
        return oauth?.clientId != null &&
          (await withdrawSignIn(
            options.fetch,
            { ...oauth, clientId: oauth.clientId },
            open(server.id, "client_secret", server.clientSecret),
            tokens,
          ))
          ? "withdrawn"
          : "withdraw_there";
      } catch {
        return "withdraw_there";
      }
    },

    forget(id) {
      client.forget(id);
      renewals.delete(id);
      for (const values of held.get(id)?.values() ?? []) {
        for (const value of values) {
          options.onSecretGone?.(value);
        }
      }
      held.delete(id);
      for (const [state, { serverId }] of pending) {
        if (serverId === id) {
          pending.delete(state);
        }
      }
    },
  };
}
