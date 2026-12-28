import { z } from "zod";

import { ownerProofShape } from "./auth.ts";
import { ownerUrl } from "./internal-hosts.ts";
import { toolsGivenAs } from "./tool-search.ts";
import {
  mcpAdvancedInputSchema,
  mcpShownAdvancedSchema,
} from "./mcp-advanced.ts";

// MCP Servers (MCP Servers PRD, FR-277 to FR-308; ADR 0027): outside
// services Agents and the Owner's own tools use through the AI Gateway.
// The server, the Gateway and the web app share these: what a server, its
// tools and its callers look like, what may be asked of them, and the words
// each state and error is told in, so the page, a Notice and a caller all
// say the same thing. The MCP Catalogue is `./mcp-catalogue.ts`.

/** Where the AI Gateway serves MCP, with a Gateway Key (FR-292). */
export const mcpPath = "/v1/mcp";

/** The page a service sends the Owner's browser back to (FR-280). */
export const mcpCallbackPath = "/mcp-servers/callback";

/** How AI Office signs in to a server (FR-280). */
export const mcpAuthKinds = ["none", "token", "oauth"] as const;
export type McpAuthKind = (typeof mcpAuthKinds)[number];

/** The six states (FR-299). */
export const mcpServerStates = [
  "working",
  "slow",
  "sign_in_needed",
  "not_working",
  "paused",
  "checking",
] as const;
export type McpServerState = (typeof mcpServerStates)[number];

export const mcpServerStateNames: Readonly<Record<McpServerState, string>> = {
  working: "Working",
  slow: "Slow",
  sign_in_needed: "Sign-in needed",
  not_working: "Not working",
  paused: "Paused",
  checking: "Checking",
};

/** A server that takes longer than this to answer is Slow (FR-299). */
export const mcpSlowMs = 5000;
/** How often each server is checked, by listing its tools (FR-300). */
export const mcpCheckIntervalMs = 5 * 60_000;
/** How long a call waits for the Owner's answer (FR-295). */
export const mcpAskTimeoutMs = 10 * 60_000;

/** A tool's setting, for every caller with access (FR-287). */
export const mcpToolSettings = ["allow", "ask", "off"] as const;
export type McpToolSetting = (typeof mcpToolSettings)[number];

/** From the tightest to the loosest. */
const looseness: Readonly<Record<McpToolSetting, number>> = {
  off: 0,
  ask: 1,
  allow: 2,
};
/** Whether going from one setting to another needs the Owner's proof (FR-290). */
export const loosensMcpTool = (
  from: McpToolSetting,
  to: McpToolSetting,
): boolean => looseness[to] > looseness[from];

/** Who can be given access: an Agent, or one of the Owner's API keys. */
export const mcpCallerKinds = ["agent", "key"] as const;
export type McpCallerKind = (typeof mcpCallerKinds)[number];

export const mcpCallerRefSchema = z.strictObject({
  kind: z.enum(mcpCallerKinds),
  id: z.string().min(1).max(200),
});
export type McpCallerRef = z.infer<typeof mcpCallerRefSchema>;

/** One string for a caller, for keys and lookups. */
export const mcpCallerKey = ({ kind, id }: McpCallerRef): string =>
  `${kind}:${id}`;

/** Where a call that failed went wrong (FR-304). */
export const mcpFaultPlaces = ["caller", "ai_office", "server"] as const;
export type McpFaultPlace = (typeof mcpFaultPlaces)[number];

/** What can go wrong between AI Office and a server (FR-301). */
export const mcpErrorKinds = [
  "unreachable",
  "timed_out",
  "certificate",
  "sign_in_rejected",
  "sign_in_missing",
  "rate_limited",
  "server_error",
  "unreadable",
  "too_large",
  "blocked_address",
  "redirected",
  "unsupported",
  "sealed",
  "internal",
] as const;
export type McpErrorKind = (typeof mcpErrorKinds)[number];

/** What the Owner can press about an error (FR-301). */
export const mcpFixes = ["sign_in", "test", "replace_token", "resume"] as const;
export type McpFix = (typeof mcpFixes)[number];

/** An error, in the words the page, its Notice and a caller share. */
export interface McpErrorWords {
  /** What happened, as a sentence; `{name}` is the server's. */
  readonly what: string;
  /** What to do about it, for the Owner. */
  readonly advice: string;
  /** Whether a caller that tries again soon may succeed (FR-302). */
  readonly retry: boolean;
  readonly place: McpFaultPlace;
}

const errorWords: Readonly<Record<McpErrorKind, McpErrorWords>> = {
  unreachable: {
    what: "{name} could not be reached.",
    advice:
      "The service may be down, or its address may have changed. Test it again in a few minutes.",
    retry: true,
    place: "server",
  },
  timed_out: {
    what: "{name} took too long to answer.",
    advice: "The service may be busy. Test it again in a few minutes.",
    retry: true,
    place: "server",
  },
  certificate: {
    what: "{name}'s security certificate could not be trusted.",
    advice:
      "It may have expired, or belong to another address. Only the service can put it right: tell them, then test it again.",
    retry: false,
    place: "server",
  },
  sign_in_rejected: {
    what: "{name} refused AI Office's sign-in.",
    advice: "The sign-in was withdrawn or has expired. Sign in again.",
    retry: false,
    place: "server",
  },
  sign_in_missing: {
    what: "AI Office is not signed in to {name}.",
    advice: "Sign in to use it.",
    retry: false,
    place: "server",
  },
  rate_limited: {
    what: "{name} said it has had too many requests.",
    advice: "It answers again after a while. Test it again in a few minutes.",
    retry: true,
    place: "server",
  },
  server_error: {
    what: "{name} answered with an error of its own.",
    advice:
      "Something went wrong at the service. Test it again in a few minutes.",
    retry: true,
    place: "server",
  },
  unreadable: {
    what: "{name} sent an answer AI Office could not read.",
    advice:
      "Check that the address is the service's MCP address, then test it again.",
    retry: false,
    place: "server",
  },
  too_large: {
    what: "{name} sent a larger answer than its limit allows.",
    advice: "Ask for less, or raise its limit on results.",
    retry: false,
    place: "server",
  },
  blocked_address: {
    what: "{name}'s address leads to an internal host, so AI Office did not connect.",
    advice:
      "If the host is yours, name it in ALLOWED_INTERNAL_HOSTS and restart AI Office.",
    retry: false,
    place: "ai_office",
  },
  redirected: {
    what: "{name} sent AI Office to another address, so it did not follow.",
    advice:
      "The service may have moved. Add it again with its new address, then remove this one.",
    retry: false,
    place: "server",
  },
  unsupported: {
    what: "{name} asked for something AI Office does not support.",
    advice:
      "AI Office uses a server's tools only, and cannot answer questions from it.",
    retry: false,
    place: "server",
  },
  sealed: {
    what: "AI Office could not open its stored sign-in for {name}.",
    advice:
      "It was sealed with an ENCRYPTION_KEY AI Office no longer has. Sign in again.",
    retry: false,
    place: "ai_office",
  },
  internal: {
    what: "AI Office went wrong while calling {name}.",
    advice: "Test it again. If it keeps happening, look in AI Office's log.",
    retry: true,
    place: "ai_office",
  },
};

/** What an error of `kind` is told as, about the server `name`. */
export const mcpErrorWords = (
  kind: McpErrorKind,
  name: string,
): McpErrorWords => {
  const words = errorWords[kind];
  return { ...words, what: words.what.replaceAll("{name}", () => name) };
};

/** What the Owner presses about an error, by how the server signs in. */
export const mcpFixOf = (kind: McpErrorKind, auth: McpAuthKind): McpFix =>
  kind === "sign_in_rejected" || kind === "sign_in_missing" || kind === "sealed"
    ? auth === "oauth"
      ? "sign_in"
      : auth === "token"
        ? "replace_token"
        : "test"
    : "test";

export const mcpFixLabels: Readonly<Record<McpFix, string>> = {
  sign_in: "Sign in again",
  test: "Test now",
  replace_token: "Replace the token",
  resume: "Resume",
};

/** An error, as the page is told of it. */
export const mcpServerErrorSchema = z.object({
  kind: z.enum(mcpErrorKinds),
  /** The server's own words, redacted, as plain text; null for none. */
  details: z.string().nullable(),
  /** When it began: the first failure of those in a row. */
  since: z.iso.datetime({ offset: true }),
});
export type McpServerError = z.infer<typeof mcpServerErrorSchema>;

export const maxMcpServerNameLength = 60;
export const mcpServerNameSchema = z
  .string()
  .trim()
  .min(1, { error: "Give the MCP Server a name." })
  .max(maxMcpServerNameLength, {
    error: `Use at most ${String(maxMcpServerNameLength)} characters for the name.`,
  })
  // It is shown in Notices and given to Agents: one line of plain text, with
  // nothing unseen in it that would make two names look the same.
  .refine((name) => !/[\n\t]/.test(name) && visibleText(name) === name, {
    error: "A name is one line of plain text.",
  });

/** Its name as its tools carry it: `slack` in `slack__send_message` (FR-292). */
export function mcpServerSlug(name: string): string {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "_")
    .replaceAll(/^_+|_+$/g, "")
    .slice(0, 20)
    .replace(/_+$/, "");
  return slug === "" ? "server" : slug;
}

/** A server's address: Streamable HTTP over https:// (FR-279, ADR 0007). */
export const mcpServerUrlSchema = z
  .string()
  .trim()
  .max(2000, { error: "That address is too long." })
  .superRefine((value, context) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      context.addIssue({
        code: "custom",
        message:
          "Give the server's address, such as https://mcp.example.com/mcp.",
      });
      return;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      context.addIssue({
        code: "custom",
        message: "An MCP Server's address starts with https://.",
      });
      return;
    }
    if (url.username !== "" || url.password !== "") {
      context.addIssue({
        code: "custom",
        message:
          "Leave the user name and password out of the address: paste a token instead.",
      });
    }
    if (
      [...url.searchParams.keys()].some((name) =>
        /(?:^|[_-]|api)(?:key|token|secret|password|auth|sig(?:nature)?)$/i.test(
          name,
        ),
      )
    ) {
      // The address is shown, recorded and exported; a token never is.
      context.addIssue({
        code: "custom",
        message:
          "Leave the token out of the address: paste it as a token, or add it as a secret query parameter in Advanced Configuration.",
      });
    }
    if (url.hash !== "") {
      context.addIssue({
        code: "custom",
        message: "Leave everything after # out of the address.",
      });
    }
    ownerUrl("The MCP Server's address")(value, context);
  });

export const defaultMcpCallsPerMinute = 60;
export const defaultMcpMaxResultBytes = 1024 * 1024;
export const mcpCallsPerMinuteSchema = z
  .number({ error: "A limit is a whole number of calls." })
  .int({ error: "A limit is a whole number of calls." })
  .min(1, { error: "Allow at least 1 call a minute." })
  .max(6000, { error: "Allow at most 6000 calls a minute." });
export const mcpMaxResultBytesSchema = z
  .number({ error: "A limit is a whole number of bytes." })
  .int({ error: "A limit is a whole number of bytes." })
  .min(1024, { error: "Allow a result at least 1 KB." })
  .max(10 * 1024 * 1024, { error: "Allow a result at most 10 MB." });

/**
 * A secret the Owner pastes: a token or an OAuth app's secret. One line
 * that a header can carry.
 */
const pastedSecret = (what: string) =>
  z
    .string()
    .trim()
    .min(1, { error: `Paste the ${what}.` })
    .max(8000, { error: `That ${what} is too long.` })
    .regex(/^[\x21-\x7e]+$/, {
      error: `A ${what} has no spaces or line breaks.`,
    });

/** An OAuth app the Owner registered at the service (FR-280). */
const oauthClientShape = {
  clientId: z
    .string()
    .trim()
    .min(1, { error: "Paste the client ID." })
    .max(2000, { error: "That client ID is too long." })
    .regex(/^[\x20-\x7e]+$/, { error: "A client ID is one line." })
    .optional(),
  clientSecret: pastedSecret("client secret").optional(),
};

/**
 * The host the Owner agreed to sign in at, where it is not plainly the
 * server's own: asked for with `mcpServerErrorCodes.signInElsewhere`.
 */
const signInAtShape = {
  signInAt: z.string().min(1).max(300).optional(),
};

/** How to sign in to a server being added. */
export const mcpNewAuthSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({ kind: z.literal("token"), token: pastedSecret("token") }),
  z.strictObject({
    kind: z.literal("oauth"),
    ...oauthClientShape,
    ...signInAtShape,
  }),
]);
export type McpNewAuth = z.infer<typeof mcpNewAuthSchema>;

/** The body of `POST /api/mcp-servers` (FR-278). */
export const addMcpServerRequestSchema = z.strictObject({
  ...ownerProofShape,
  name: mcpServerNameSchema,
  /** The MCP Catalogue entry it was added from; null for any other address. */
  service: z.string().min(1).max(40).nullable().default(null),
  url: mcpServerUrlSchema,
  auth: mcpNewAuthSchema,
  /** Sent with every request, the first included (§6.7). */
  advanced: mcpAdvancedInputSchema.optional(),
});
export type AddMcpServerRequest = z.input<typeof addMcpServerRequestSchema>;

/**
 * The body of `PATCH /api/mcp-servers/:id`. A new token, resuming, raising
 * a limit, and Advanced Configuration each need a proof (FR-290).
 */
export const updateMcpServerRequestSchema = z
  .strictObject({
    ...ownerProofShape,
    name: mcpServerNameSchema.optional(),
    paused: z.boolean().optional(),
    callsPerMinute: mcpCallsPerMinuteSchema.optional(),
    maxResultBytes: mcpMaxResultBytesSchema.optional(),
    token: pastedSecret("token").optional(),
    /** Its Advanced Configuration, whole: what is left out goes. */
    advanced: mcpAdvancedInputSchema.optional(),
  })
  .refine(
    ({ name, paused, callsPerMinute, maxResultBytes, token, advanced }) =>
      [name, paused, callsPerMinute, maxResultBytes, token, advanced].some(
        (value) => value !== undefined,
      ),
    { error: "Nothing to change was given." },
  );
export type UpdateMcpServerRequest = z.infer<
  typeof updateMcpServerRequestSchema
>;

/** The body of `POST /api/mcp-servers/:id/sign-in` (FR-280). */
export const mcpSignInRequestSchema = z.strictObject({
  ...ownerProofShape,
  ...oauthClientShape,
  ...signInAtShape,
});
export type McpSignInRequest = z.infer<typeof mcpSignInRequestSchema>;

/** Where the Owner's browser goes to sign in. */
export const mcpSignInStartedSchema = z.object({ url: z.string() });

/** The body of `POST /api/mcp-servers/callback`: what the service sent back. */
export const mcpCallbackRequestSchema = z.strictObject({
  state: z.string().min(1).max(500),
  code: z.string().min(1).max(8000).optional(),
  iss: z.string().min(1).max(2000).optional(),
  error: z.string().min(1).max(500).optional(),
  errorDescription: z.string().max(2000).optional(),
});
export type McpCallbackRequest = z.infer<typeof mcpCallbackRequestSchema>;
export const mcpCallbackResponseSchema = z.object({
  serverId: z.string(),
  name: z.string(),
});

/** Why a tool waits for the Owner (FR-289); null when it does not. */
export const mcpToolReviews = ["new", "changed"] as const;
export type McpToolReview = (typeof mcpToolReviews)[number];

/** What a tool says of itself, as compared when it changes. */
export const mcpToolDefinitionSchema = z.object({
  title: z.string().nullable(),
  description: z.string().nullable(),
  inputSchema: z.unknown(),
  /** The server's own label: true, false, or null when it says nothing. */
  readOnly: z.boolean().nullable(),
});
export type McpToolDefinition = z.infer<typeof mcpToolDefinitionSchema>;

/** One of a server's tools, as the page shows it. All text is the server's. */
export const mcpToolSchema = mcpToolDefinitionSchema.extend({
  name: z.string(),
  setting: z.enum(mcpToolSettings),
  /** What AI Office suggests (FR-288), or what an import held (FR-308). */
  suggestion: z.enum(mcpToolSettings),
  review: z.enum(mcpToolReviews).nullable(),
  /** What it said when the Owner last set it, for a changed tool. */
  previous: mcpToolDefinitionSchema.nullable(),
  /**
   * Stands for this definition: sent back with a setting, so one that
   * changed since the Owner looked is not set unseen.
   */
  version: z.string(),
});
export type McpTool = z.infer<typeof mcpToolSchema>;

/** Suggest allow for a tool said only to read, ask for the rest (FR-288). */
export const suggestedMcpSetting = (
  readOnly: boolean | null,
): McpToolSetting => (readOnly === true ? "allow" : "ask");

/** The body of `PUT /api/mcp-servers/:id/tools`. */
export const setMcpToolsRequestSchema = z.strictObject({
  ...ownerProofShape,
  tools: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(500),
        setting: z.enum(mcpToolSettings),
        version: z.string().min(1).max(100),
      }),
    )
    .min(1, { error: "Choose at least one tool." })
    .max(1000),
});
export type SetMcpToolsRequest = z.infer<typeof setMcpToolsRequestSchema>;

/**
 * The body of `PUT /api/mcp-servers/access` (FR-286): switches turned on
 * and off together, whether for one server or for one caller, so that one
 * proof of the Owner covers them.
 */
export const setMcpAccessRequestSchema = z.strictObject({
  ...ownerProofShape,
  changes: z
    .array(
      z.strictObject({
        serverId: z.string().min(1).max(200),
        caller: mcpCallerRefSchema,
        allowed: z.boolean(),
      }),
    )
    .min(1, { error: "Change at least one switch." })
    .max(1000),
});
export type SetMcpAccessRequest = z.infer<typeof setMcpAccessRequestSchema>;

/** Why a call did not simply work. */
export const mcpCallOutcomes = [
  /** It waits for the Owner's answer. */
  "waiting",
  "ok",
  /** The tool said it failed: the server is well (FR-300). */
  "tool_error",
  /** It went wrong on the way (`errorKind`, `place`). */
  "failed",
  /** AI Office, or the Owner, refused it (`refusal`). */
  "refused",
  /** The Owner did not answer in time. */
  "not_answered",
] as const;
export type McpCallOutcome = (typeof mcpCallOutcomes)[number];

/** Why AI Office refused a call, or stopped one that waited. */
export const mcpRefusals = [
  "not_allowed",
  "tool_off",
  "server_paused",
  "server_down",
  "too_many_calls",
  "too_many_waiting",
  "inputs_too_large",
  "inputs_hidden",
  "screened",
  "owner_refused",
  "caller_gone",
  "restarted",
  "server_removed",
] as const;
export type McpRefusal = (typeof mcpRefusals)[number];

export const mcpRefusalNames: Readonly<Record<McpRefusal, string>> = {
  not_allowed: "Not allowed to use it",
  tool_off: "The tool is off",
  server_paused: "The server is paused",
  server_down: "The server was not working",
  too_many_calls: "Over its limit of calls a minute",
  too_many_waiting: "Too many questions already waiting for you",
  inputs_too_large: "Its inputs were too large",
  inputs_hidden: "Its inputs held what looks like a credential",
  screened: "Stopped by the tool-call screen",
  owner_refused: "Refused by the Owner",
  caller_gone: "The caller stopped waiting",
  restarted: "AI Office restarted",
  server_removed: "The server was removed",
};

/** One call, as a server's history shows it (FR-298): never its result. */
export const mcpCallSchema = z.object({
  id: z.string(),
  serverId: z.string(),
  serverName: z.string(),
  caller: mcpCallerRefSchema,
  callerName: z.string(),
  tool: z.string(),
  outcome: z.enum(mcpCallOutcomes),
  place: z.enum(mcpFaultPlaces).nullable(),
  errorKind: z.enum(mcpErrorKinds).nullable(),
  refusal: z.enum(mcpRefusals).nullable(),
  /** Its inputs as JSON, redacted and cut to a length worth keeping. */
  inputs: z.string(),
  /** What the Owner answered, if it asked them, and when. */
  answer: z.enum(["allowed", "refused"]).nullable(),
  answeredAt: z.iso.datetime({ offset: true }).nullable(),
  /** Which password or API key's session answered. */
  answeredBy: z.string().nullable(),
  /** The Notice that asks, while it waits. */
  noticeId: z.string().nullable(),
  startedAt: z.iso.datetime({ offset: true }),
  durationMs: z.number().int().nonnegative().nullable(),
});
export type McpCall = z.infer<typeof mcpCallSchema>;
export const mcpCallListSchema = z.object({ calls: z.array(mcpCallSchema) });

/** An access given: a line on the map (FR-303). */
export const mcpAccessSchema = z.object({
  caller: mcpCallerRefSchema,
  since: z.iso.datetime({ offset: true }),
  /** Calls the caller made to this server and kept, and the last one's time. */
  calls: z.number().int().nonnegative(),
  lastCallAt: z.iso.datetime({ offset: true }).nullable(),
  /**
   * Where its last call broke (FR-304), until it, or for the server's own
   * faults the server, has worked since; null when the line is whole.
   */
  fault: z
    .object({
      place: z.enum(mcpFaultPlaces),
      errorKind: z.enum(mcpErrorKinds).nullable(),
      refusal: z.enum(mcpRefusals).nullable(),
      tool: z.string(),
      at: z.iso.datetime({ offset: true }),
      /** When it is no longer worth showing; null until it works again. */
      until: z.iso.datetime({ offset: true }).nullable(),
    })
    .nullable(),
  /** The Notice asking the Owner about a call of its that waits (FR-295). */
  waitingNoticeId: z.string().nullable(),
});
export type McpAccess = z.infer<typeof mcpAccessSchema>;

/** How long a caller's or AI Office's own fault is shown on a line. */
export const mcpFaultShownMs = 10 * 60_000;

/** A server, as the page and the switches show it: never a credential. */
export const mcpServerSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  service: z.string().nullable(),
  url: z.string(),
  auth: z.enum(mcpAuthKinds),
  /** Whether AI Office holds a sign-in for it. */
  signedIn: z.boolean(),
  /** The OAuth app's client ID when it is the Owner's own; null otherwise. */
  clientId: z.string().nullable(),
  state: z.enum(mcpServerStates),
  stateSince: z.iso.datetime({ offset: true }),
  /** What is wrong; also a single failure that has not changed its state. */
  error: mcpServerErrorSchema.nullable(),
  lastCheckedAt: z.iso.datetime({ offset: true }).nullable(),
  /** How long its last answer took. */
  latencyMs: z.number().int().nonnegative().nullable(),
  callsPerMinute: z.number().int(),
  maxResultBytes: z.number().int(),
  /** How many tools have each setting, and how many wait for a review. */
  toolCounts: z.object({
    allow: z.number().int(),
    ask: z.number().int(),
    off: z.number().int(),
    review: z.number().int(),
  }),
  /**
   * About how many tokens describing its tools that are not off takes
   * (Tool search PRD, FR-766).
   */
  toolTokens: z.number().int().nonnegative(),
  /** For FR-291's warning: what its usable tools do. */
  reads: z.boolean(),
  actsWithoutAsking: z.boolean(),
  access: z.array(mcpAccessSchema),
  createdAt: z.iso.datetime({ offset: true }),
});
export type McpServer = z.infer<typeof mcpServerSchema>;

/** An Agent or API key, as the map's left side shows it (FR-284). */
export const mcpCallerSchema = mcpCallerRefSchema.extend({
  name: z.string(),
  /** The Agent's Floor; null for an API key. */
  floorId: z.string().nullable(),
  floorName: z.string().nullable(),
  /** Its Role's name, or null for an API key. */
  role: z.string().nullable(),
  contractor: z.boolean(),
  /** Why it cannot use tools; null when it can. */
  unable: z.string().nullable(),
  /** Its Agent is off, or its key disabled: it keeps its access. */
  disabled: z.boolean(),
});
export type McpCaller = z.infer<typeof mcpCallerSchema>;

/** What a caller's tools take, and how it is given them (FR-766). */
export const mcpGivenSchema = z.object({
  caller: mcpCallerRefSchema,
  /** How many tools it may use, of every server it is allowed. */
  tools: z.number().int().nonnegative(),
  /** About how many tokens describing them all takes. */
  tokens: z.number().int().nonnegative(),
  given: z.enum(toolsGivenAs),
});
export type McpGiven = z.infer<typeof mcpGivenSchema>;

/** `GET /api/mcp-servers`: everything the map and the table show. */
export const mcpOverviewSchema = z.object({
  servers: z.array(mcpServerSchema),
  callers: z.array(mcpCallerSchema),
  /** What each caller allowed a server is given (Tool search PRD, FR-766). */
  given: z.array(mcpGivenSchema),
  /** The exact callback address to register an OAuth app with (FR-278). */
  callbackUrl: z.string(),
});
export type McpOverview = z.infer<typeof mcpOverviewSchema>;

/** `GET /api/mcp-servers/:id`: the server with its tools. */
export const mcpServerDetailSchema = z.object({
  server: mcpServerSchema,
  tools: z.array(mcpToolSchema),
  /**
   * Its Advanced Configuration, without its secrets' values; null when it
   * was sealed with a key AI Office no longer has.
   */
  advanced: mcpShownAdvancedSchema.nullable(),
});
export type McpServerDetail = z.infer<typeof mcpServerDetailSchema>;

/** The answer to adding a server. */
export const mcpServerAddedSchema = z.object({
  server: mcpServerSchema,
  /** Where to sign in, for OAuth; null when it is ready. */
  signInUrl: z.string().nullable(),
});

/** What became of the sign-in of a server removed (FR-283). */
export const mcpServerRemovedSchema = z.object({
  /** `none`: there was nothing to withdraw. */
  signIn: z.enum(["none", "withdrawn", "withdraw_there"]),
});
export type McpServerRemoved = z.infer<typeof mcpServerRemovedSchema>;

/**
 * The Notice's buttons when an Agent asks, through its Manager, to use an
 * MCP Server (§6.8).
 */
export const mcpAccessActions = {
  accept: "mcp_access_accept",
  decline: "mcp_access_decline",
} as const;

/**
 * The tool an Agent asks its Manager for access with. No server's tool can
 * have its name: theirs all have `__` in them.
 */
export const requestMcpAccessTool = "request_mcp_access";
/** The longest reason an Agent can give, in characters. */
export const maxMcpAccessReason = 1000;
/** How long a declined Agent may not ask for the same server again. */
export const mcpAskAgainMs = 24 * 60 * 60_000;

/** What the live stream sends the page (FR-304). */
export const mcpLiveMessageSchema = z.discriminatedUnion("type", [
  /** A real call began, or ended: a pulse, and where it broke if it did. */
  z.object({
    type: z.literal("call"),
    phase: z.enum(["started", "finished"]),
    callId: z.string(),
    serverId: z.string(),
    caller: mcpCallerRefSchema,
    outcome: z.enum(mcpCallOutcomes).nullable(),
    place: z.enum(mcpFaultPlaces).nullable(),
  }),
  /** Something the page shows changed: read it again. */
  z.object({ type: z.literal("changed"), serverId: z.string().nullable() }),
]);
export type McpLiveMessage = z.infer<typeof mcpLiveMessageSchema>;
export const mcpLivePath = "/api/mcp-servers/live";

/**
 * FR-291's warning, for a caller by the servers it may use: whether it can
 * both read outside content and use, without asking, a tool not marked as
 * only reading. A page or message it reads could then make it act.
 */
export const mcpRiskOf = (
  servers: readonly Pick<
    McpServer,
    "name" | "reads" | "actsWithoutAsking" | "access"
  >[],
  caller: McpCallerRef,
): { readonly reads: string[]; readonly acts: string[] } | undefined => {
  const key = mcpCallerKey(caller);
  const allowed = servers.filter(({ access }) =>
    access.some((given) => mcpCallerKey(given.caller) === key),
  );
  const reads = allowed.filter((server) => server.reads);
  const acts = allowed.filter((server) => server.actsWithoutAsking);
  return reads.length === 0 || acts.length === 0
    ? undefined
    : {
        reads: reads.map(({ name }) => name),
        acts: acts.map(({ name }) => name),
      };
};

/** Whether a tool brings in outside content: one that says it only reads, or does not say. */
export const mcpToolReads = (
  tool: Pick<McpTool, "readOnly" | "setting">,
): boolean => tool.setting !== "off" && tool.readOnly !== false;
/** Whether a tool acts without asking: allowed, and not said to only read. */
export const mcpToolActs = (
  tool: Pick<McpTool, "readOnly" | "setting">,
): boolean => tool.setting === "allow" && tool.readOnly !== true;

/** A server in a configuration export (FR-308): never a credential. */
export const configurationMcpServerSchema = z.strictObject({
  name: mcpServerNameSchema,
  service: z.string().min(1).max(40).nullable(),
  url: mcpServerUrlSchema,
  auth: z.enum(mcpAuthKinds),
  callsPerMinute: mcpCallsPerMinuteSchema,
  maxResultBytes: mcpMaxResultBytesSchema,
  /** Each tool's setting, by the tool's name: suggestions once imported. */
  tools: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(500),
        setting: z.enum(mcpToolSettings),
      }),
    )
    .max(1000),
});
export type ConfigurationMcpServer = z.infer<
  typeof configurationMcpServerSchema
>;

/** Codes in the `error` field of the MCP Servers API's errors. */
export const mcpServerErrorCodes = {
  notFound: "mcp_server_not_found",
  nameTaken: "mcp_server_name_taken",
  /** The server did not answer as an MCP Server; `message` says why. */
  notUsable: "mcp_server_not_usable",
  /** It has no automatic registration: give an OAuth app's client ID. */
  clientNeeded: "mcp_client_needed",
  /** The sign-in could not be started or finished. */
  signInFailed: "mcp_sign_in_failed",
  /** It would sign the Owner in at another service's address: say so first. */
  signInElsewhere: "mcp_sign_in_elsewhere",
  /** The caller cannot use tools; `message` says why. */
  callerUnable: "mcp_caller_unable",
  callerNotFound: "mcp_caller_not_found",
  /** A tool changed since the Owner looked. */
  toolChanged: "mcp_tool_changed",
  wrongAuth: "mcp_wrong_auth",
  /** Its Advanced Configuration cannot be saved; `message` says why. */
  advancedInvalid: "mcp_advanced_invalid",
} as const;
export type McpServerErrorCode =
  (typeof mcpServerErrorCodes)[keyof typeof mcpServerErrorCodes];

/**
 * Text of a server's or a caller's as the Owner reads it: what cannot be
 * seen (control and formatting characters, such as those that reverse the
 * reading order, and every space but the usual one) is written out, so what
 * the Owner reads is all there is. A few characters are drawn as a blank
 * though Unicode does not say so, and are named one by one.
 */
export const visibleText = (text: string): string =>
  text.replaceAll(
    // An emoji's own variation selector is left: it changes how the emoji
    // looks, and nothing is hidden by it.
    /(?![\n\t ]|(?<=\p{Extended_Pictographic})\ufe0f)(?:[\p{Cc}\p{Cf}\p{Cn}\p{Co}\p{Cs}\p{Z}\p{Default_Ignorable_Code_Point}\u2800\u{13441}\u{13442}\u{1d159}]|\u{16fe4})/gu,
    (character) => {
      const code = (character.codePointAt(0) ?? 0).toString(16);
      return `\\u${code.length > 4 ? `{${code}}` : code.padStart(4, "0")}`;
    },
  );
