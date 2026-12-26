import { describe, expect, it } from "vitest";

import { mcpGallery, mcpGalleryEntry } from "./mcp-gallery.ts";
import {
  addMcpServerRequestSchema,
  mcpServerNameSchema,
} from "./mcp-servers.ts";

describe("the MCP Servers gallery (FR-278)", () => {
  it("has the PRD's eight services", () => {
    expect(mcpGallery.map(({ name }) => name)).toEqual([
      "Slack",
      "Gmail",
      "Google Drive",
      "Google Calendar",
      "GitHub",
      "Notion",
      "Linear",
      "Atlassian",
    ]);
  });

  it("has each server's address, as its service gives it", () => {
    expect(mcpGallery.map(({ url }) => url)).toEqual([
      "https://mcp.slack.com/mcp",
      "https://gmailmcp.googleapis.com/mcp/v1",
      "https://drivemcp.googleapis.com/mcp/v1",
      "https://calendarmcp.googleapis.com/mcp/v1",
      "https://api.githubcopilot.com/mcp/",
      "https://mcp.notion.com/mcp",
      "https://mcp.linear.app/mcp",
      "https://mcp.atlassian.com/v2/mcp?tools=all",
    ]);
  });

  for (const entry of mcpGallery) {
    it(`${entry.name} can be added as it is`, () => {
      expect(mcpServerNameSchema.parse(entry.name)).toBe(entry.name);
      expect(
        addMcpServerRequestSchema.safeParse({
          name: entry.name,
          service: entry.id,
          url: entry.url,
          auth: { kind: "oauth" },
        }).success,
      ).toBe(true);
      expect(mcpGalleryEntry(entry.id)).toBe(entry);
      expect(entry.steps.length).toBeGreaterThan(0);
      expect(entry.checked).toMatch(/^\d{4}-\d\d-\d\d$/);
      for (const url of [
        entry.docs,
        ...entry.steps.flatMap((step) => step.url ?? []),
      ]) {
        expect(new URL(url).protocol).toBe("https:");
      }
      // An app registered by hand needs the exact callback address.
      expect(entry.steps.some(({ copy }) => copy === "callback")).toBe(
        entry.signIn === "oauth_app",
      );
      expect(entry.scopes !== undefined).toBe(entry.signIn === "oauth_app");
    });
  }
});
