import { mcpCatalogueUrl, type McpCatalogueEntry } from "@ai-office/shared";

import { createMcpClient } from "./client.ts";
import { asMcpError } from "./servers.ts";
import { discoverSignIn } from "./oauth.ts";

// Whether a service in the MCP Catalogue still is as its entry says (MCP
// Servers PRD, FR-341): asked as AI Office asks it, with no account. It
// registers nothing and sends no credential.

export interface CatalogueCheck {
  /** What is not as the entry says. */
  readonly problems: readonly string[];
  /** What could not be checked from here. */
  readonly notes: readonly string[];
}

const linkTimeoutMs = 15_000;
const maxRedirects = 8;

async function checkLink(
  fetchTo: typeof fetch,
  url: string,
): Promise<{ problem?: string; note?: string }> {
  try {
    const signal = AbortSignal.timeout(linkTimeoutMs);
    let at = url;
    let response: Response;
    // Followed, so a page that moved and then went is not taken for open.
    for (let hop = 0; ; hop += 1) {
      response = await fetchTo(at, {
        signal,
        redirect: "manual",
        headers: { accept: "text/html", "user-agent": "Mozilla/5.0" },
      });
      await response.body?.cancel().catch(() => undefined);
      const next = response.headers.get("location");
      if (
        response.status < 300 ||
        response.status > 399 ||
        next === null ||
        hop >= maxRedirects
      ) {
        break;
      }
      at = new URL(next, at).href;
    }
    if (response.status === 404 || response.status === 410) {
      return {
        problem: `Its link ${url} is gone (${String(response.status)}).`,
      };
    }
    // A site that turns scripts away still opens in a browser.
    return response.ok
      ? {}
      : { note: `${url} answered ${String(response.status)} to a script.` };
  } catch {
    return { note: `${url} did not answer a script.` };
  }
}

async function checkAddress(
  fetchTo: typeof fetch,
  entry: McpCatalogueEntry,
): Promise<{ problem?: string; note?: string }> {
  if (entry.blanks?.some(({ options }) => options === undefined) === true) {
    return { note: "Its address needs a customer's own part." };
  }
  const url = mcpCatalogueUrl(entry);
  let listed = false;
  let challenge: string | undefined;
  try {
    await createMcpClient({ fetch: fetchTo }).listTools({
      id: entry.id,
      url,
      token: undefined,
      protocolVersion: null,
    });
    listed = true;
  } catch (error) {
    const failed = asMcpError(error);
    if (
      failed.kind !== "sign_in_rejected" &&
      failed.kind !== "sign_in_missing"
    ) {
      return {
        problem: `It did not answer as an MCP server: ${failed.kind}${
          failed.details === undefined
            ? ""
            : `, ${failed.details.slice(0, 120)}`
        }.`,
      };
    }
    challenge = failed.challenge;
  }
  if (entry.signIn === "none") {
    return listed ? {} : { problem: "It now asks for a sign-in." };
  }
  if (entry.signIn === "token") {
    return listed ? { problem: "It asks for no token." } : {};
  }
  try {
    const found = await discoverSignIn(fetchTo, { url, challenge });
    if (found === undefined) {
      return { problem: "It does not say where to sign in." };
    }
    const registers = found.registrationEndpoint !== null;
    return registers === (entry.signIn === "oauth")
      ? {}
      : {
          problem: registers
            ? "It now registers AI Office by itself."
            : "It no longer registers AI Office by itself.",
        };
  } catch (error) {
    const failed = asMcpError(error);
    return {
      problem: `Its sign-in cannot be used: ${failed.details ?? failed.kind}`,
    };
  }
}

/** Asks a service, and opens the links its entry has. */
export async function checkCatalogueEntry(
  fetchTo: typeof fetch,
  entry: McpCatalogueEntry,
): Promise<CatalogueCheck> {
  const links = new Set([
    entry.docs,
    ...entry.steps.flatMap(({ url }) => url ?? []),
  ]);
  const answers = await Promise.all([
    checkAddress(fetchTo, entry),
    ...[...links].map((link) => checkLink(fetchTo, link)),
  ]);
  return {
    problems: answers.flatMap(({ problem }) => problem ?? []),
    notes: answers.flatMap(({ note }) => note ?? []),
  };
}
