import { describe, expect, it } from "vitest";

import {
  isEmptyMcpAdvanced,
  maxMcpAdvancedRows,
  mcpAdvancedInputSchema,
  mcpBodyFormats,
  mergedMcpAdvanced,
  noMcpAdvanced,
  shownMcpAdvanced,
  type McpAdvanced,
  type McpAdvancedInput,
} from "./mcp-advanced.ts";

// What an MCP Server's Advanced Configuration may be (MCP Servers PRD, §6.7).

const none = { headers: [], query: [], body: null };
const row = (name: string, value?: string, secret = false) => ({
  name,
  ...(value === undefined ? {} : { value }),
  secret,
});
const problemsOf = (input: unknown): string[] =>
  mcpAdvancedInputSchema
    .safeParse(input)
    .error?.issues.map(({ message }) => message) ?? [];

describe("an MCP Server's Advanced Configuration", () => {
  it("is none, one or more of each, and a body in each format", () => {
    expect(problemsOf(none)).toEqual([]);
    expect(isEmptyMcpAdvanced(none)).toBe(true);
    expect(
      problemsOf({
        headers: [row("X-Api-Key", "k", true), row("X-Team", "web")],
        query: [row("tag", "a"), row("tag", "b"), row("empty", "")],
        body: null,
      }),
    ).toEqual([]);
    for (const format of mcpBodyFormats) {
      const body =
        format === "form_data" || format === "form_urlencoded"
          ? { format, fields: [row("message", "{{message}}")] }
          : format === "json"
            ? { format, text: '{"team":"web"}' }
            : {
                format,
                text: "<{{message}}>",
                ...(format === "other" ? { contentType: "text/csv" } : {}),
              };
      expect(problemsOf({ ...none, body }), format).toEqual([]);
    }
  });

  it("refuses a header that is not one, is AI Office's own, or is there twice", () => {
    const headers = (...rows: unknown[]) =>
      problemsOf({ ...none, headers: rows });
    expect(headers(row("X Key", "k"))[0]).toContain("no spaces");
    expect(headers(row("X-Key", "a\r\nHost: evil"))[0]).toContain("one line");
    expect(headers(row("X-Key", "é"))[0]).toContain("ASCII");
    for (const name of [
      "Host",
      "content-TYPE",
      "Transfer-Encoding",
      "Mcp-Session-Id",
      "Proxy-Authorization",
    ]) {
      expect(headers(row(name, "x"))[0], name).toContain("sets the header");
    }
    expect(headers(row("X-Key", "a"), row("x-key", "b"))[0]).toContain("twice");
    expect(
      headers(
        ...Array.from({ length: maxMcpAdvancedRows + 1 }, (_, at) =>
          row(`X-${String(at)}`, "x"),
        ),
      )[0],
    ).toContain(`at most ${String(maxMcpAdvancedRows)}`);
  });

  it("refuses a body with nowhere for the message, or that is not its format", () => {
    const body = (given: unknown) => problemsOf({ ...none, body: given });
    expect(body({ format: "xml", text: "<a/>" })[0]).toContain("{{message}}");
    expect(body({ format: "json", text: "{" })[0]).toContain("not JSON");
    expect(body({ format: "json", text: "[1]" })[0]).toContain("an object");
    expect(body({ format: "json", text: '["{{message}}"]' })).toEqual([]);
    expect(
      body({ format: "json", text: `${"[".repeat(40)}${"]".repeat(40)}` })[0],
    ).toContain("too deeply");
    expect(body({ format: "form_data", fields: [row("a", "b")] })[0]).toContain(
      "form field",
    );
    // Hidden, it could not be seen that the message has a place.
    expect(
      body({ format: "form_data", fields: [row("a", "{{message}}", true)] }),
    ).toHaveLength(1);
    expect(
      body({
        format: "other",
        contentType: "nonsense",
        text: "{{message}}",
      })[0],
    ).toContain("content type");
  });

  it("never shows a secret, and keeps it only in a secret row of its kind", () => {
    const kept: McpAdvanced = {
      headers: [{ id: "h", name: "X-Key", value: "hush", secret: true }],
      query: [{ id: "q", name: "team", value: "web", secret: false }],
      body: {
        format: "form_data",
        fields: [{ id: "f", name: "pin", value: "1234", secret: true }],
      },
    };
    const shown = shownMcpAdvanced(kept);
    expect(JSON.stringify(shown)).not.toMatch(/hush|1234/);
    expect(shown.headers[0]?.value).toBeNull();
    expect(shown.query[0]?.value).toBe("web");

    const merge = (input: Partial<McpAdvancedInput>) =>
      mergedMcpAdvanced({ ...noMcpAdvanced, ...input }, kept, () => "new");
    // Kept as it was, under another name if it was given one.
    expect(
      merge({ headers: [{ id: "h", name: "X-Other", secret: true }] }),
    ).toEqual({
      advanced: {
        ...noMcpAdvanced,
        headers: [{ id: "h", name: "X-Other", value: "hush", secret: true }],
      },
    });
    // It cannot be shown by calling it no secret, or moved to be sent another
    // way, and a row that was not saved has nothing to keep.
    expect(
      merge({ headers: [{ id: "h", name: "X-Key", secret: false }] }),
    ).toEqual({ missing: "X-Key" });
    expect(merge({ query: [{ id: "h", name: "key", secret: true }] })).toEqual({
      missing: "key",
    });
    expect(merge({ headers: [{ name: "X-New", secret: true }] })).toEqual({
      missing: "X-New",
    });
  });
});
