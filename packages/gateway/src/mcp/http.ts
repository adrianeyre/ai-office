import { SseReader } from "../translate/sse.ts";
import { McpError, fetchError } from "./errors.ts";

// One HTTP exchange with an MCP Server, or with where it signs in: held to
// ADR 0007 by the `fetch` it is given, following a redirect only within the
// server's own origin (its credential goes nowhere else), and reading no
// more of an answer than its limit.

/** The most redirects followed, all within one origin. */
const maxRedirects = 3;

/** Sends a request, following redirects within its origin (FR-279). */
export async function send(
  fetchTo: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<Response> {
  let target = url;
  for (let hop = 0; ; hop += 1) {
    let response: Response;
    try {
      response = await fetchTo(target, { ...init, redirect: "manual" });
    } catch (error) {
      throw fetchError(error);
    }
    if (response.status < 300 || response.status > 399) {
      return response;
    }
    await response.body?.cancel().catch(() => undefined);
    const location = response.headers.get("location");
    let next: URL | undefined;
    try {
      next = location === null ? undefined : new URL(location, target);
    } catch {
      next = undefined;
    }
    if (
      next === undefined ||
      hop >= maxRedirects ||
      next.origin !== new URL(url).origin
    ) {
      // Where it pointed is the server's own words: shown, never followed.
      throw new McpError("redirected", {
        details:
          next === undefined ? undefined : `Redirected to ${next.origin}`,
      });
    }
    target = next.href;
  }
}

/**
 * Reads a body's chunks, up to `maxBytes` of it. One that is larger throws,
 * or, where its start will do, is cut at exactly that.
 */
async function* chunksOf(
  response: Response,
  maxBytes: number,
  beyond: "throw" | "cut" = "throw",
): AsyncGenerator<Uint8Array> {
  if (response.body === null) {
    return;
  }
  const reader = response.body.getReader();
  let read = 0;
  try {
    for (;;) {
      let part: Awaited<ReturnType<typeof reader.read>>;
      try {
        part = await reader.read();
      } catch (error) {
        throw fetchError(error);
      }
      if (part.done) {
        return;
      }
      const chunk = part.value as Uint8Array;
      const room = maxBytes - read;
      read += chunk.byteLength;
      if (read > maxBytes) {
        if (beyond === "cut") {
          yield chunk.subarray(0, room);
          return;
        }
        throw new McpError("too_large");
      }
      yield chunk;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** A whole body as text, no larger than `maxBytes`. */
export async function readText(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of chunksOf(response, maxBytes)) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * The start of an error's body, for its details; never throws. A longer one
 * is read up to the limit, however its chunks fall: `redactedStart` knows by
 * the length that the end may be half a credential.
 */
export async function readDetails(response: Response): Promise<string> {
  let text = "";
  const decoder = new TextDecoder();
  try {
    for await (const chunk of chunksOf(response, 64 * 1024, "cut")) {
      text += decoder.decode(chunk, { stream: true });
    }
  } catch {
    // What was read of it will do.
  }
  return text;
}

/** The data of each server-sent event in a body, as it arrives. */
export async function* readEvents(
  response: Response,
  maxBytes: number,
): AsyncGenerator<string> {
  const reader = new SseReader();
  for await (const chunk of chunksOf(response, maxBytes)) {
    for (const { data } of reader.push(chunk)) {
      yield data;
    }
  }
  for (const { data } of reader.end()) {
    yield data;
  }
}
