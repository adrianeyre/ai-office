import type { McpCatalogueEntry } from "@ai-office/shared";
import { encryptorFromKey } from "@ai-office/shared/crypto";
import { describe, expect, it } from "vitest";

import { checkCatalogueEntry } from "./check-catalogue.ts";
import { createMcpClient } from "./client.ts";
import { createMcpConnections } from "./connections.ts";
import type { McpServerRecord, McpServerStore } from "./store.ts";

// FR-341, and who is trusted to sign in elsewhere (FR-280), against made-up
// services: nothing here goes out.

const host = "https://mcp.example.com";
const entry = (over: Partial<McpCatalogueEntry> = {}): McpCatalogueEntry => ({
  id: "example",
  name: "Example",
  category: "files",
  about: "Does things",
  url: `${host}/mcp`,
  signIn: "oauth",
  steps: [{ text: "Nothing to set up." }],
  docs: "https://docs.example.com/mcp",
  checked: "2026-12-26",
  ...over,
});

/** A service that asks for a sign-in, and what is asked of it. */
function service(
  options: {
    readonly registers?: boolean;
    readonly pages?: Readonly<Record<string, () => Response>>;
  } = {},
) {
  const asked: { url: string; init: RequestInit | undefined }[] = [];
  const answer: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    asked.push({ url, init });
    const page = options.pages?.[url];
    if (page !== undefined) {
      return Promise.resolve(page());
    }
    if (url === `${host}/mcp`) {
      return Promise.resolve(new Response(null, { status: 401 }));
    }
    if (url === `${host}/.well-known/oauth-authorization-server`) {
      return Promise.resolve(
        Response.json({
          issuer: host,
          authorization_endpoint: `${host}/authorize`,
          token_endpoint: `${host}/token`,
          ...(options.registers === false
            ? {}
            : { registration_endpoint: `${host}/register` }),
          code_challenge_methods_supported: ["S256"],
        }),
      );
    }
    return Promise.resolve(
      new Response(null, {
        status: url === "https://docs.example.com/mcp" ? 200 : 404,
      }),
    );
  };
  return { fetch: answer, asked };
}

describe("checking a catalogue entry (FR-341)", () => {
  it("passes one that is as it says, registering nothing and sending no credential", async () => {
    const { fetch, asked } = service();
    expect(await checkCatalogueEntry(fetch, entry())).toEqual({
      problems: [],
      notes: [],
    });
    expect(asked.some(({ url }) => url.endsWith("/register"))).toBe(false);
    for (const { init } of asked) {
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
    }
  });

  it("says when the way to sign in has changed", async () => {
    const own = service({ registers: false });
    expect((await checkCatalogueEntry(own.fetch, entry())).problems).toEqual([
      "It no longer registers AI Office by itself.",
    ]);
    const registers = service();
    expect(
      (
        await checkCatalogueEntry(
          registers.fetch,
          entry({ signIn: "oauth_app" }),
        )
      ).problems,
    ).toEqual(["It now registers AI Office by itself."]);
    expect(
      (await checkCatalogueEntry(registers.fetch, entry({ signIn: "none" })))
        .problems,
    ).toEqual(["It now asks for a sign-in."]);
  });

  it("says when the server or a link has gone, also behind a redirect", async () => {
    const gone = service({
      pages: {
        [`${host}/mcp`]: () => new Response("Not here", { status: 404 }),
        "https://docs.example.com/mcp": () =>
          new Response(null, {
            status: 301,
            headers: { location: "https://docs.example.com/moved" },
          }),
      },
    });
    const { problems } = await checkCatalogueEntry(gone.fetch, entry());
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain("did not answer as an MCP server");
    expect(problems[1]).toContain("is gone (404)");
  });

  it("notes what it cannot check: a customer's address, a page closed to scripts", async () => {
    const closed = service({
      pages: {
        "https://docs.example.com/mcp": () =>
          new Response(null, { status: 403 }),
      },
    });
    expect(
      await checkCatalogueEntry(
        closed.fetch,
        entry({
          url: "https://{account}.example.com/mcp",
          blanks: [{ key: "account", label: "Account", hint: "Yours." }],
        }),
      ),
    ).toEqual({
      problems: [],
      notes: [
        "Its address needs a customer's own part.",
        "https://docs.example.com/mcp answered 403 to a script.",
      ],
    });
  });
});

describe("a sign-in on another host (FR-280)", () => {
  const signInFor = (id: string, url: string) => {
    const signsIn = "https://auth.other.example";
    const fetchTo: typeof fetch = (input) => {
      const asked = new URL(
        input instanceof Request ? input.url : String(input),
      );
      if (asked.pathname.startsWith("/.well-known/oauth-protected-resource")) {
        return Promise.resolve(
          Response.json({ resource: url, authorization_servers: [signsIn] }),
        );
      }
      return Promise.resolve(
        asked.origin === signsIn
          ? Response.json({
              issuer: signsIn,
              authorization_endpoint: `${signsIn}/authorize`,
              token_endpoint: `${signsIn}/token`,
              code_challenge_methods_supported: ["S256"],
            })
          : new Response(null, { status: 401 }),
      );
    };
    return createMcpConnections({
      store: {} as McpServerStore,
      client: createMcpClient({ fetch: fetchTo }),
      encryptor: encryptorFromKey(Buffer.alloc(32, 7)),
      fetch: fetchTo,
      publicUrl: "https://office.example",
    }).prepare(
      {
        id: "one",
        service: id,
        url,
        oauth: null,
        advanced: null,
      } as McpServerRecord,
      { clientId: "own" },
      undefined,
    );
  };

  it("is taken from a service whose every host the catalogue names", async () => {
    const { oauth } = await signInFor(
      "datadog",
      "https://mcp.datadoghq.com/v1/mcp",
    );
    expect(oauth.issuer).toBe("https://auth.other.example");
  });

  it("is asked about where a customer gives part of the host (pen-test)", async () => {
    await expect(
      signInFor("n8n", "https://acme.app.n8n.cloud/mcp-server/http"),
    ).rejects.toMatchObject({
      code: "mcp_sign_in_elsewhere",
      signInAt: "auth.other.example",
    });
  });
});
