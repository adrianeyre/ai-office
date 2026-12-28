import { createEventBus, memoryEventStore } from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import { previewErrorCodes, verifySkillPath } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

import { createFloors } from "../floors/floors.ts";
import type { ModelRequest } from "../models/client.ts";
import { memoryStores } from "../stores.ts";
import { createPreviewSuggestions } from "./suggest.ts";

// The Manager's suggestion of a Floor's Start command and Port (Seeing the
// change PRD, FR-257): from the repository's Verification Skill, and never
// saved.

const repository = "adrianeyre/web-shop";

async function setUp(reply: string, files: Record<string, string>) {
  const github = createFakeGitHub();
  github.installRepository(repository);
  github.pushCommit(repository, "main", { files });
  const stores = memoryStores();
  await createFloors({
    store: stores.floors,
    github,
    events: createEventBus({ store: memoryEventStore() }),
  }).add(repository);
  const calls: ModelRequest[] = [];
  const suggestions = createPreviewSuggestions({
    floors: stores.floors,
    agents: stores.agents,
    github,
    defaultModels: () => Promise.resolve({ Claude: "claude-opus-5-6" }),
    models: {
      complete: (call) => {
        calls.push(call);
        return Promise.resolve({
          text: reply,
          stopReason: "end_turn",
        });
      },
      stream: () => {
        throw new Error("A suggestion is not streamed.");
      },
    },
  });
  return { suggestions, stores, calls };
}

const skill = "# Verify\n\nRun `pnpm dev`; the app is on port 5173.";

describe("the Manager's suggestion", () => {
  it("is read from the Verification Skill, and saves nothing", async () => {
    const suggestion = {
      command: "pnpm dev --host 0.0.0.0",
      port: 5173,
      note: "The Verification Skill starts it so.",
    };
    const { suggestions, stores, calls } = await setUp(
      JSON.stringify(suggestion),
      { [verifySkillPath]: skill },
    );
    expect(await suggestions.suggest("web-shop")).toEqual(suggestion);
    expect(JSON.stringify(calls)).toContain("the app is on port 5173");
    expect(await stores.floors.get("web-shop")).toMatchObject({
      previewCommand: "",
      previewPort: null,
      briefOutput: false,
    });
  });

  it.each([
    ["the repository says nothing", "{}", {}, /no Verification Skill/],
    [
      "it finds no app to start",
      JSON.stringify({ command: "", port: null, note: "It is a library." }),
      { "package.json": "{}" },
      /It is a library\./,
    ],
    [
      "its answer is no suggestion",
      JSON.stringify({ command: "pnpm dev", port: 80, note: "" }),
      { "package.json": "{}" },
      /no usable suggestion/,
    ],
  ])("says so when %s", async (_when, reply, files, message) => {
    const { suggestions } = await setUp(reply, files);
    await expect(suggestions.suggest("web-shop")).rejects.toMatchObject({
      code: previewErrorCodes.noSuggestion,
      message: expect.stringMatching(message) as string,
    });
  });
});
