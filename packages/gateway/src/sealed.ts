import { randomBytes } from "node:crypto";

import { gatewayKeyPrefix } from "@ai-office/shared";

import type { GatewayCaller, GatewayKeyAuthenticator } from "./keys/keys.ts";

// Sealed keys (Coder Trials PRD, FR-467; ADR 0033): a Gateway Key for one
// attempt of a Coder Trial. It calls models as its Agent does, held to the
// same Token Caps and Spend Caps, but the Gateway serves it nothing that
// could look anything up: no MCP Servers, no tool an AI Provider runs itself
// (a web search, a page or file fetched, code run on its machines), and no
// image or document given by its address. Its calls count against no issue,
// so not on the Scorecard, and are added up for its trial.
//
// It lives in memory alone: closing it, or a restart, ends it.

/** What a sealed key's calls are held to, and told of. */
export interface Seal {
  /** Why its next call is refused, such as a spent token limit. */
  refusal(): string | undefined;
  /** Told of each call it made: its tokens, and cost if it has a price. */
  record(tokens: number, costUsd: number | null): void;
}

export interface SealedKeyFor {
  readonly agentId: string;
  readonly floorId: string;
  readonly name: string;
  /** The AI Provider whose agent tool the attempt runs. */
  readonly aiProvider: string;
  /** The Agent's own key's id, which requests are recorded under. */
  readonly keyId: string;
  readonly seal: Seal;
}

export interface SealedKeys {
  issue(of: SealedKeyFor): {
    readonly key: string;
    readonly close: () => void;
  };
  /** `keys`, which also knows the sealed keys that are open. */
  over(keys: GatewayKeyAuthenticator): GatewayKeyAuthenticator;
}

export function createSealedKeys(
  options: { readonly onKey?: (key: string) => void } = {},
): SealedKeys {
  const open = new Map<string, GatewayCaller>();
  return {
    issue({ seal, ...of }) {
      const key = `${gatewayKeyPrefix}${randomBytes(32).toString("base64url")}`;
      options.onKey?.(key);
      open.set(key, { kind: "agent", ...of, sealed: seal });
      return {
        key,
        close: () => {
          open.delete(key);
        },
      };
    },
    over: (keys) => ({
      authenticate: (key) => {
        const caller = open.get(key);
        return caller === undefined
          ? keys.authenticate(key)
          : Promise.resolve(caller);
      },
      ...(keys.allowsBrowserOrigin === undefined
        ? {}
        : {
            allowsBrowserOrigin: (origin: string) =>
              keys.allowsBrowserOrigin?.(origin) ?? Promise.resolve(false),
          }),
    }),
  };
}

/**
 * The tools a client runs itself, by type. Every other type is one an AI
 * Provider runs, now or in future, so is left out.
 */
const clientTool =
  /^(?:custom|function|local_shell|shell|apply_patch|(?:bash|text_editor|computer|memory)_\d+)$/;

/** Fields that give an AI Provider something to look up. */
const lookups = ["mcp_servers", "container", "web_search_options", "plugins"];

/** What a tool is given or answers in its own words: never a source. */
const words = new Set(["input_schema", "parameters", "arguments", "text"]);

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isAddress = (value: unknown): boolean =>
  typeof value === "string" && !/^data:/i.test(value.trim());

/** Whether anything in `value` is to be fetched from its address. */
function namesAddress(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(namesAddress);
  }
  if (!isFields(value)) {
    return false;
  }
  const { type, source, image_url: image, file_url: file } = value;
  if (
    (isFields(source) && source["type"] === "url") ||
    (image !== undefined &&
      isAddress(isFields(image) ? image["url"] : image)) ||
    (file !== undefined && isAddress(file))
  ) {
    return true;
  }
  return Object.entries(value).some(
    ([key, child]) =>
      !words.has(key) &&
      // A tool call's own input; a Responses request's `input` is messages.
      !(key === "input" && type !== undefined) &&
      namesAddress(child),
  );
}

/** A Model that searches the web by itself, by its name. */
const searchingModel = /:online\b|\bsearch\b/i;

/**
 * A sealed key's request with nothing in it that looks anything up, or why
 * it is refused. The words are the same for any key: they say nothing of a
 * trial (FR-468).
 */
export function sealedBody(
  body: Buffer,
): { readonly body: Buffer } | { readonly refused: string } {
  let request: unknown;
  try {
    request = JSON.parse(body.toString("utf8"));
  } catch {
    return { refused: "The request body is not valid JSON." };
  }
  if (!isFields(request)) {
    return { refused: "The request body is not a JSON object." };
  }
  if (searchingModel.test(String(request["model"]))) {
    return { refused: "That Model is not available here." };
  }
  if (namesAddress(request)) {
    return {
      refused:
        "Images and documents are sent as data here, not by their address.",
    };
  }
  const sealed: Fields = Object.fromEntries(
    Object.entries(request).filter(([key]) => !lookups.includes(key)),
  );
  if (Array.isArray(sealed["tools"])) {
    const kept = (sealed["tools"] as unknown[]).filter((tool) => {
      const type = isFields(tool) ? tool["type"] : null;
      return (
        type === undefined ||
        (typeof type === "string" && clientTool.test(type))
      );
    });
    if (kept.length < sealed["tools"].length) {
      sealed["tools"] = kept;
      // It may name a tool that has gone.
      delete sealed["tool_choice"];
      if (kept.length === 0) {
        delete sealed["tools"];
      }
    }
  }
  return { body: Buffer.from(JSON.stringify(sealed)) };
}
