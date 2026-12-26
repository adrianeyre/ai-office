import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  maxEvidenceImageBytes,
  maxEvidenceImages,
  maxEvidenceScreens,
} from "@ai-office/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { collectEvidence } from "./collect.ts";
import { bothSides, png, saveManifest, saveShots } from "./test-images.ts";

// Pen-test cases for what a sandbox hands over as screenshots (Seeing the
// change PRD, FR-254): files posing as images, links and pipes, paths out
// of the folder, and too much or too many.

let root: string;
let into: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ai-office-evidence-"));
  into = join(root, "screenshots");
  await mkdir(into);
});

afterEach(() => rm(root, { recursive: true, force: true }));

const one = (file: string) => ({
  outcome: "captured",
  images: [{ screen: "Basket", side: "after", width: 1280, file }],
});

const refusedAs = async (reason: string): Promise<void> => {
  const found = await collectEvidence(into);
  expect(found.images).toEqual([]);
  expect(found.outcome).toBe("failed");
  expect(found.problems.map((problem) => problem.reason).join("\n")).toContain(
    reason,
  );
};

describe("a sandbox's screenshots", () => {
  it.each([
    ["HTML", "<!doctype html><script>fetch('/api/office')</script>"],
    ["SVG", '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'],
    ["GIF", "GIF89a\u0001\u0001"],
    ["RIFF but not WebP", "RIFF\u0000\u0000\u0000\u0000WAVEfmt "],
    ["nothing", ""],
  ])("refuses %s named as a PNG", async (_what, content) => {
    await writeFile(join(into, "basket.png"), content);
    await saveManifest(into, one("basket.png"));
    await refusedAs("it is not a PNG, JPEG or WebP image");
  });

  it("goes by content, whatever the name says", async () => {
    await writeFile(join(into, "basket.html"), png());
    await saveManifest(into, one("basket.html"));
    const { images } = await collectEvidence(into);
    expect(images.map(({ mediaType }) => mediaType)).toEqual(["image/png"]);
  });

  it("takes JPEG and WebP", async () => {
    await writeFile(join(into, "a"), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    await writeFile(
      join(into, "b"),
      Buffer.from("RIFF\u0010\u0000\u0000\u0000WEBPVP8 ", "latin1"),
    );
    await saveManifest(into, {
      images: [
        { screen: "Basket", side: "after", width: 1280, file: "a" },
        { screen: "Basket", side: "after", width: 390, file: "b" },
      ],
    });
    const { images } = await collectEvidence(into);
    expect(images.map(({ mediaType }) => mediaType)).toEqual([
      "image/jpeg",
      "image/webp",
    ]);
  });

  it.each([
    "../secret.png",
    "/etc/passwd",
    "a/../../secret.png",
    ".hidden",
    "",
  ])("reads nothing outside the folder: %j", async (file) => {
    await writeFile(join(root, "secret.png"), png("secret"));
    await saveManifest(into, one(file));
    await refusedAs("its file's name is not a plain one");
  });

  it("follows no symbolic link, to an image or as the manifest", async () => {
    await writeFile(join(root, "secret.png"), png("secret"));
    await symlink(join(root, "secret.png"), join(into, "basket.png"));
    await saveManifest(into, one("basket.png"));
    await refusedAs("it is not a plain file");

    await rm(join(into, "evidence.json"));
    await writeFile(
      join(root, "manifest.json"),
      JSON.stringify({ reason: "from outside" }),
    );
    await symlink(join(root, "manifest.json"), join(into, "evidence.json"));
    const found = await collectEvidence(into);
    expect(found.reason).toBe("the Agent left no usable record of any.");
  });

  it("does not wait on a pipe, or read a folder", async () => {
    execFileSync("mkfifo", [join(into, "pipe.png")]);
    await saveManifest(into, one("pipe.png"));
    await refusedAs("it is not a plain file");
    await mkdir(join(into, "folder.png"));
    await saveManifest(into, one("folder.png"));
    await refusedAs("it is not a plain file");
  });

  it("refuses an image over the size limit, and keeps the others", async () => {
    await saveShots(into, bothSides("Basket"));
    await writeFile(
      join(into, "shot-3.png"),
      Buffer.concat([png(), Buffer.alloc(maxEvidenceImageBytes)]),
    );
    const found = await collectEvidence(into);
    expect(found.images).toHaveLength(3);
    expect(found.problems).toEqual([
      {
        screen: "Basket",
        reason:
          "The screenshot after the change at 390 px was left out: it is larger than 4 MB.",
      },
    ]);
  });

  it("keeps at most 20 screens, and says what it left out", async () => {
    await saveShots(
      into,
      Array.from({ length: maxEvidenceScreens + 5 }, (_, index) =>
        bothSides(`Screen ${String(index + 1)}`),
      ).flat(),
    );
    const found = await collectEvidence(into);
    expect(found.images).toHaveLength(maxEvidenceImages);
    expect(new Set(found.images.map(({ screen }) => screen)).size).toBe(
      maxEvidenceScreens,
    );
    expect(found.problems.at(-1)?.screen).toBe("More screens");
  });

  it.each([
    ["no manifest", undefined],
    ["text", "not JSON"],
    ["a list", "[]"],
    ["null", "null"],
    ["the wrong shapes", '{"images":"all","problems":7,"reason":{}}'],
  ])("says so rather than failing, given %s", async (_what, manifest) => {
    if (manifest !== undefined) {
      await writeFile(join(into, "evidence.json"), manifest);
    }
    const found = await collectEvidence(into);
    expect(found.outcome).toBe("failed");
    expect(found.reason).not.toBe("");
  });

  it("keeps an Agent's words to one line of plain text", async () => {
    await saveManifest(into, {
      outcome: "failed",
      reason: "the app\n\n# didn't\u0000 start\u202e",
    });
    expect((await collectEvidence(into)).reason).toBe("the app # didn't start");
  });
});
