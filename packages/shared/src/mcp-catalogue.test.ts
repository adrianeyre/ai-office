import { describe, expect, it } from "vitest";

import {
  mcpBlankProblem,
  mcpCatalogue,
  mcpCatalogueCovers,
  mcpCatalogueEntry,
  mcpCatalogueKnowsHost,
  mcpCatalogueUrl,
  mcpCategories,
  mcpSignInTypes,
  type McpCatalogueEntry,
} from "./mcp-catalogue.ts";
import {
  addMcpServerRequestSchema,
  mcpServerNameSchema,
} from "./mcp-servers.ts";

const entryOf = (id: string): McpCatalogueEntry => {
  const entry = mcpCatalogueEntry(id);
  if (entry === undefined) {
    throw new Error(`No ${id} in the catalogue.`);
  }
  return entry;
};
/** A value for each blank a customer fills in. */
const filled = (entry: McpCatalogueEntry) =>
  Object.fromEntries(
    (entry.blanks ?? []).map(({ key, options }) => [
      key,
      options?.[0]?.value ?? "example",
    ]),
  );

describe("the MCP Catalogue (FR-337)", () => {
  it("has each service once, and the first eight by the ids servers keep", () => {
    const ids = mcpCatalogue.map(({ id }) => id);
    const names = mcpCatalogue.map(({ name }) => name.toLowerCase());
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(names).size).toBe(names.length);
    expect(ids).toEqual(
      expect.arrayContaining([
        "slack",
        "gmail",
        "google-drive",
        "google-calendar",
        "github",
        "notion",
        "linear",
        "atlassian",
      ]),
    );
  });

  it("has as many services as the guide says", () => {
    // docs/guide/ai-gateway.md gives this number: change both together.
    expect(mcpCatalogue).toHaveLength(255);
  });

  it("has at least three services in every category, and every type", () => {
    for (const category of Object.keys(mcpCategories)) {
      expect(
        mcpCatalogue.filter((entry) => entry.category === category).length,
        category,
      ).toBeGreaterThanOrEqual(3);
    }
    expect(new Set(mcpCatalogue.map(({ signIn }) => signIn))).toEqual(
      new Set(Object.keys(mcpSignInTypes)),
    );
  });

  for (const entry of mcpCatalogue) {
    it(`${entry.name} can be added as it is`, () => {
      const url = mcpCatalogueUrl(entry, filled(entry));
      expect(url).not.toMatch(/[{}]/);
      expect(new URL(url).protocol).toBe("https:");
      expect(mcpServerNameSchema.parse(entry.name)).toBe(entry.name);
      expect(
        addMcpServerRequestSchema.safeParse({
          name: entry.name,
          service: entry.id,
          url,
          auth: { kind: "oauth" },
        }).success,
      ).toBe(true);
      expect(mcpCatalogueEntry(entry.id)).toBe(entry);
      expect(mcpCatalogueCovers(entry, url)).toBe(true);
      expect(entry.steps.length).toBeGreaterThan(0);
      expect(entry.checked).toMatch(/^\d{4}-\d\d-\d\d$/);
      for (const link of [
        entry.docs,
        ...entry.steps.flatMap((step) => step.url ?? []),
      ]) {
        expect(new URL(link).protocol).toBe("https:");
      }
      for (const { key } of entry.blanks ?? []) {
        expect(entry.url).toContain(`{${key}}`);
      }
      // An app registered by hand needs the exact callback address.
      expect(entry.steps.some(({ copy }) => copy === "callback")).toBe(
        entry.signIn === "oauth_app",
      );
      if (entry.signIn !== "oauth_app") {
        expect(entry.scopes).toBeUndefined();
      }
    });
  }
});

describe("an entry's address (FR-340)", () => {
  const datadog = entryOf("datadog");
  const snowflake = entryOf("snowflake");
  const n8n = entryOf("n8n");

  it("is made from a region or a customer's own part", () => {
    expect(mcpCatalogueUrl(datadog)).toBe("https://mcp.datadoghq.com/v1/mcp");
    expect(mcpCatalogueUrl(datadog, { region: "mcp.datadoghq.eu" })).toBe(
      "https://mcp.datadoghq.eu/v1/mcp",
    );
    expect(
      mcpCatalogueUrl(snowflake, {
        account: "acme-main",
        database: "SALES",
        schema: "PUBLIC",
        server: "my_server",
      }),
    ).toBe(
      "https://acme-main.snowflakecomputing.com/api/v2/databases/SALES/schemas/PUBLIC/mcp-servers/my_server",
    );
  });

  it("refuses a value that would leave the service (pen-test)", () => {
    const [instance] = n8n.blanks ?? [];
    const database = snowflake.blanks?.find(({ key }) => key === "database");
    const [region] = datadog.blanks ?? [];
    if (!instance || !database || !region) {
      throw new Error("Those entries have blanks.");
    }
    expect(mcpBlankProblem(n8n, instance, "acme")).toBeUndefined();
    for (const value of [
      "",
      "evil.example/",
      "evil.example#",
      "me@evil.example",
      "a.b",
      "a_b",
      "-a",
      "a\\b",
      "a?b",
      "a:1",
    ]) {
      expect(mcpBlankProblem(n8n, instance, value), value).toBeDefined();
    }
    expect(mcpBlankProblem(snowflake, database, "SALES_1")).toBeUndefined();
    for (const value of ["..", "a/b", "a?b", "a#b", "%2e%2e"]) {
      expect(mcpBlankProblem(snowflake, database, value), value).toBeDefined();
    }
    expect(mcpBlankProblem(datadog, region, "evil.example")).toBeDefined();
  });

  it("vouches for no other address (pen-test)", () => {
    for (const url of [
      "https://mcp.datadoghq.com.evil.example/v1/mcp",
      "https://evil.example/mcp.datadoghq.com",
      "https://mcpxdatadoghq.com/v1/mcp",
      "http://mcp.datadoghq.com/v1/mcp",
      "https://mcp.datadoghq.com:8443/v1/mcp",
      "not an address",
    ]) {
      expect(mcpCatalogueCovers(datadog, url), url).toBe(false);
    }
    expect(mcpCatalogueCovers(n8n, "https://acme.app.n8n.cloud/x")).toBe(true);
    for (const url of [
      "https://app.n8n.cloud/mcp-server/http",
      "https://a.b.app.n8n.cloud/mcp-server/http",
      "https://acme.app.n8n.cloud.evil.example/mcp-server/http",
    ]) {
      expect(mcpCatalogueCovers(n8n, url), url).toBe(false);
    }
  });

  it("knows a host only when the customer gives none of it (pen-test)", () => {
    expect(mcpCatalogueKnowsHost(entryOf("slack"))).toBe(true);
    expect(mcpCatalogueKnowsHost(datadog)).toBe(true);
    expect(mcpCatalogueKnowsHost(n8n)).toBe(false);
    expect(mcpCatalogueKnowsHost(snowflake)).toBe(false);
  });
});
