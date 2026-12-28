import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { createOutsideOffice, type OutsideOfficeOptions } from "./office.ts";

// The pen test of what is reached from outside AI Office (ADR 0042;
// Telegram PRD, FR-714; Texts and calls PRD, FR-734). It must hold by how
// the code is made, not by what a message says: what takes the Owner's
// messages and calls lives in a package that cannot import the rest of the
// Office, and is handed an object with no way to approve, merge, deploy,
// release, allow a tool call or change a setting. The same, tried in words,
// is in `telegram-scenario.test.ts`.

const read = (path: string) => readFile(new URL(path, import.meta.url), "utf8");

describe("what is reached from outside AI Office", () => {
  it("is eight things, none of which approves or changes anything", () => {
    const office = createOutsideOffice({} as OutsideOfficeOptions);
    expect(Object.keys(office).sort()).toEqual([
      "answerIssue",
      "answerRound",
      "ask",
      "chatPath",
      "floors",
      "read",
      "status",
      "waiting",
    ]);
  });

  it("cannot import the Office, GitHub or the Gateway where messages and calls are taken", async () => {
    const { dependencies } = JSON.parse(
      await read("../../../communications/package.json"),
    ) as { dependencies: Record<string, string> };
    expect(
      Object.keys(dependencies).filter((name) => name.startsWith("@ai-office")),
    ).toEqual(["@ai-office/db", "@ai-office/events", "@ai-office/shared"]);
  });

  it("is given no more than it needs to make those eight", async () => {
    const source = await read("./office.ts");
    for (const word of [
      "act(",
      "approve(",
      "carryOut",
      "sendBack",
      "updateSettings",
      "mergeFlow",
      "deployments",
      "releases",
      "permission",
      ".send(",
    ]) {
      expect(source, word).not.toContain(word);
    }
  });
});
