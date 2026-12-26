import type { McpErrorKind } from "@ai-office/shared";
import { InternalHostError } from "@ai-office/shared/internal-hosts-guard";

// What can go wrong between AI Office and an MCP Server (MCP Servers PRD,
// FR-301), as one error with a kind the page, a Notice and a caller each
// have words for.

/** The most of a server's own words kept, in characters. */
export const maxErrorDetails = 2000;

/** A call to an MCP Server, or to where it signs in, that did not work. */
export class McpError extends Error {
  readonly kind: McpErrorKind;
  /** The server's own words, unredacted; undefined for none. */
  readonly details: string | undefined;
  /** What its `WWW-Authenticate` said, for finding where to sign in. */
  readonly challenge: string | undefined;
  /**
   * The sealed credential that was refused, so an answer about one that has
   * been replaced since is known for what it is.
   */
  refused: string | null = null;

  constructor(
    kind: McpErrorKind,
    options: {
      readonly details?: string | undefined;
      readonly challenge?: string | undefined;
      readonly cause?: unknown;
    } = {},
  ) {
    super(
      `MCP Server error: ${kind}`,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "McpError";
    this.kind = kind;
    this.details =
      options.details === undefined || options.details.trim() === ""
        ? undefined
        : options.details.trim().slice(0, maxErrorDetails);
    this.challenge = options.challenge;
  }
}

const certificateCodes =
  /^(?:CERT_|ERR_TLS_CERT|DEPTH_ZERO_SELF_SIGNED|SELF_SIGNED|UNABLE_TO_(?:VERIFY|GET_ISSUER|DECRYPT_CERT)|ERR_SSL_)/;
const timeoutCodes = /^(?:UND_ERR_\w*TIMEOUT|ETIMEDOUT|ESOCKETTIMEDOUT)$/;

/** Every error in a chain of causes, and in an `AggregateError`'s. */
function* causes(error: unknown): Generator<Error> {
  const seen = new Set<unknown>();
  const queue = [error];
  while (queue.length > 0) {
    const next = queue.shift();
    if (!(next instanceof Error) || seen.has(next)) {
      continue;
    }
    seen.add(next);
    yield next;
    queue.push(next.cause);
    if (next instanceof AggregateError) {
      queue.push(...(next.errors as unknown[]));
    }
  }
}

/** A failed `fetch`, or reading its body, as an `McpError`. */
export function fetchError(error: unknown): McpError {
  if (error instanceof McpError) {
    return error;
  }
  const chain = [...causes(error)];
  if (chain.some((each) => each instanceof InternalHostError)) {
    return new McpError("blocked_address", { cause: error });
  }
  if (chain.some(({ name }) => name === "TimeoutError")) {
    return new McpError("timed_out", { cause: error });
  }
  const codes = chain.flatMap((each) => {
    const { code } = each as { code?: unknown };
    return typeof code === "string" ? [code] : [];
  });
  const [code] = codes;
  const details = code === undefined ? undefined : `Connection error: ${code}`;
  return new McpError(
    codes.some((each) => certificateCodes.test(each))
      ? "certificate"
      : codes.some((each) => timeoutCodes.test(each))
        ? "timed_out"
        : "unreachable",
    { details, cause: error },
  );
}
