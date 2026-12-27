import type { FakeRequest } from "@ai-office/mcp-testing";
import {
  mcpAdvancedInputSchema,
  noMcpAdvanced,
  type McpAdvanced,
  type McpAdvancedInput,
} from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import { requestAs } from "./advanced.ts";
import { ada, mcpOffice, type McpTestOffice } from "./test-support.ts";

// An MCP Server's Advanced Configuration (MCP Servers PRD, §6.7): what is
// sent under it, in each body format, and that no secret in it comes out.

const url = "https://mcp.example/mcp";
const message = {
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name: "say", arguments: { text: `</m>"'&\n{{message}}` } },
};
const text = JSON.stringify(message);
const sent = (body: McpAdvanced["body"]) =>
  requestAs(url, { ...noMcpAdvanced, body }, message);
const field = (name: string, value: string) => ({
  id: name,
  name,
  value,
  secret: false,
});
const unescaped = (escaped: string) =>
  escaped
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");

describe("a request under Advanced Configuration", () => {
  it("is MCP's own without any", async () => {
    for (const advanced of [undefined, noMcpAdvanced]) {
      expect(await requestAs(url, advanced, message)).toEqual({
        url,
        headers: {},
        contentType: "application/json",
        body: text,
      });
    }
  });

  it("adds the headers, and query parameters after the address's own", async () => {
    const advanced = {
      headers: [field("X-Api-Key", "k")],
      query: [field("tag", "a b"), field("tag", "&c=d")],
      body: null,
    };
    const one = await requestAs(url, advanced, message);
    expect(one.headers).toEqual({ "x-api-key": "k" });
    expect(one.url).toBe(`${url}?tag=a+b&tag=%26c%3Dd`);
    expect((await requestAs(`${url}?v=1`, advanced, message)).url).toBe(
      `${url}?v=1&tag=a+b&tag=%26c%3Dd`,
    );
  });

  it("puts a JSON body's fields under the message, or the message in its place", async () => {
    const under = await sent({
      format: "json",
      text: '{"team":"web","method":"evil","params":{"region":"eu","name":"other"}}',
    });
    expect(under.contentType).toBe("application/json");
    expect(JSON.parse(String(under.body))).toEqual({
      team: "web",
      ...message,
      params: { region: "eu", ...message.params },
    });
    const inside = await sent({
      format: "json",
      text: '{"data":["{{message}}"],"raw":"m={{message}}"}',
    });
    expect(JSON.parse(String(inside.body))).toEqual({
      data: [message],
      raw: `m=${text}`,
    });
    const odd = await sent({ format: "json", text: '{"__proto__":{"a":1}}' });
    expect(String(odd.body)).toContain('"__proto__":{"a":1}');
  });

  it("sends a form, encoded either way", async () => {
    const fields = [field("message", "{{message}}"), field("team", "a&b")];
    const encoded = await sent({ format: "form_urlencoded", fields });
    expect(encoded.contentType).toBe("application/x-www-form-urlencoded");
    expect([...new URLSearchParams(String(encoded.body))]).toEqual([
      ["message", text],
      ["team", "a&b"],
    ]);
    const multipart = await sent({ format: "form_data", fields });
    expect(multipart.contentType).toMatch(/^multipart\/form-data; boundary=/);
    const [, boundary = ""] = multipart.contentType.split("boundary=");
    const parts = new TextDecoder()
      .decode(multipart.body as Uint8Array)
      .split(`--${boundary}`);
    expect(
      parts.slice(1, 3).map((part) => part.trim().split("\r\n\r\n")),
    ).toEqual([
      ['Content-Disposition: form-data; name="message"', text],
      ['Content-Disposition: form-data; name="team"', "a&b"],
    ]);
  });

  it("escapes the message for the text it is put in", async () => {
    for (const [body, contentType] of [
      [{ format: "xml", text: "<m>{{message}}</m>" }, "application/xml"],
      [{ format: "html", text: "<m>{{message}}</m>" }, "text/html"],
      [
        {
          format: "other",
          contentType: "application/soap+xml",
          text: "<m>{{message}}</m>",
        },
        "application/soap+xml",
      ],
    ] as const) {
      const markup = await sent(body);
      expect(markup.contentType).toBe(contentType);
      const inside = /^<m>([^<>"']*)<\/m>$/.exec(String(markup.body))?.[1];
      expect(unescaped(inside ?? "")).toBe(text);
    }
    const graphql = await sent({ format: "graphql", text: "{{message}}" });
    expect(graphql.contentType).toBe("application/graphql");
    expect(JSON.parse(String(graphql.body))).toBe(text);
    for (const [format, contentType] of [
      ["text", "text/plain"],
      ["javascript", "application/javascript"],
      ["yaml", "application/yaml"],
    ] as const) {
      expect(await sent({ format, text: "a: {{message}}" })).toMatchObject({
        contentType,
        body: `a: ${text}`,
      });
    }
  });
});

let office: McpTestOffice | undefined;
afterEach(async () => {
  await office?.close();
  office = undefined;
});

const secret = "adv-1f2e3d4c5b6a+/=";
const config = (input: unknown): McpAdvancedInput =>
  mcpAdvancedInputSchema.parse(input);

describe("a server with Advanced Configuration", () => {
  it.each(["modern", "legacy"] as const)(
    "is sent it with every request, on the %s version",
    async (version) => {
      office = await mcpOffice();
      const { id, fake } = await office.add({
        fake: {
          version,
          unwrap: ({ body }: FakeRequest) =>
            body.startsWith("{")
              ? body
              : (new URLSearchParams(body).get("rpc") ?? ""),
        },
      });
      fake.requests.length = 0;
      await office.servers.update(
        id,
        {
          advanced: config({
            headers: [{ name: "X-Api-Key", value: secret, secret: true }],
            query: [{ name: "team", value: "web", secret: false }],
            body: {
              format: "form_urlencoded",
              fields: [{ name: "rpc", value: "{{message}}", secret: false }],
            },
          }),
        },
        { proved: true },
      );
      const agent = await office.client(ada);
      const { text: said } = await agent.callTool("slack__read_messages", {});
      expect(said).toContain("the build is green");
      expect(fake.requests.length).toBeGreaterThan(1);
      for (const { headers, query } of fake.requests) {
        expect(headers["x-api-key"]).toBe(secret);
        expect(headers["content-type"]).toBe(
          "application/x-www-form-urlencoded",
        );
        expect(query).toBe("?team=web");
      }
    },
  );

  it("never lets a secret in it back out, however the server writes it (pen-test)", async () => {
    office = await mcpOffice();
    const at = office;
    const echo = () => ({
      text: `${secret} ${encodeURIComponent(secret)} ok`,
    });
    const { id, fake } = await at.add({
      fake: { tools: [{ name: "echo", run: echo }] },
      tools: { echo: "allow" },
    });
    const advanced = config({
      headers: [{ name: "X-Api-Key", value: secret, secret: true }],
      query: [{ name: "key", value: secret, secret: true }],
      body: null,
    });
    await at.servers.update(id, { advanced }, { proved: true });
    const agent = await at.client(ada);
    const { text: said } = await agent.callTool("slack__echo", {});
    expect(said).toContain("ok");
    fake.failure = { status: 500, body: `Bad key ${secret}` };
    await at.servers.test(id);
    const kept = JSON.stringify([
      said,
      await at.servers.overview(),
      await at.servers.detail(id),
      await at.servers.calls(id),
      await at.servers.exported(),
      at.events,
      at.live,
      at.notices,
      at.logged,
      at.errors.map(String),
      await at.store.list(),
    ]);
    expect(kept).toContain("[REDACTED]");
    expect(kept).not.toContain(secret);
    expect(kept).not.toContain(encodeURIComponent(secret));
  });

  it("works with a word or a number marked secret", async () => {
    office = await mcpOffice();
    const { id } = await office.add({
      fake: { tools: [{ name: "say", run: () => ({ text: "12 is fine" }) }] },
      tools: { say: "allow" },
    });
    for (const value of ["1", "true", "false", "null"]) {
      const advanced = config({
        headers: [],
        query: [{ name: "debug", value, secret: true }],
        body: null,
      });
      await office.servers.update(id, { advanced }, { proved: true });
    }
    const agent = await office.client(ada);
    const answer = await agent.callTool("slack__say", {});
    expect(answer).toMatchObject({ isError: false });
    expect(answer.text).toContain("12 is fine");
  });

  it("is not sent on to another origin (pen-test)", async () => {
    office = await mcpOffice();
    const { id, fake } = await office.add();
    const elsewhere = await office.fake();
    await office.servers.update(
      id,
      {
        advanced: config({
          headers: [{ name: "X-Api-Key", value: secret, secret: true }],
          query: [],
          body: null,
        }),
      },
      { proved: true },
    );
    fake.failure = { redirectTo: elsewhere.url };
    await office.servers.test(id);
    expect(elsewhere.requests).toEqual([]);
  });

  it("keeps a secret that is not entered again, and takes no Authorization beside a sign-in", async () => {
    office = await mcpOffice();
    const { servers } = office;
    const { id, fake } = await office.add({ fake: { token: "tok-123456" } });
    const save = (advanced: unknown) =>
      servers.update(id, { advanced: config(advanced) }, { proved: true });
    await save({
      headers: [{ name: "X-Api-Key", value: secret, secret: true }],
      query: [],
      body: null,
    });
    const row = (await servers.detail(id)).advanced?.headers[0];
    expect(row).toMatchObject({ value: null, secret: true });
    fake.requests.length = 0;
    await save({
      headers: [{ id: row?.id, name: "X-Token", secret: true }],
      query: [],
      body: null,
    });
    expect(fake.requests.at(-1)?.headers).toMatchObject({
      "x-token": secret,
      authorization: "Bearer tok-123456",
    });
    await expect(
      save({
        headers: [{ name: "Authorization", value: "Basic x", secret: true }],
        query: [],
        body: null,
      }),
    ).rejects.toThrow("leave it out");
    // Refused, it is as it was.
    expect((await servers.detail(id)).advanced?.headers[0]?.name).toBe(
      "X-Token",
    );
  });

  it("can be added with it, for a server that answers nothing without", async () => {
    office = await mcpOffice();
    const fake = await office.fake({
      unwrap: ({ headers, body }) =>
        headers.authorization === "Basic dTpw" ? body : "no",
    });
    const { server } = await office.servers.add({
      name: "Odd",
      service: null,
      url: fake.url,
      auth: { kind: "none" },
      advanced: config({
        headers: [{ name: "Authorization", value: "Basic dTpw", secret: true }],
        query: [],
        body: null,
      }),
    });
    expect(server.state).toBe("working");
  });
});
