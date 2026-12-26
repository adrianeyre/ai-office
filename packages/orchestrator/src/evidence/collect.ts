import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";

import {
  evidenceMediaTypes,
  evidenceSides,
  evidenceWidths,
  maxEvidenceImageBytes,
  maxEvidenceImages,
  maxEvidenceReason,
  maxEvidenceScreenName,
  maxEvidenceScreens,
  maxEvidenceTotalBytes,
  type EvidenceMediaType,
  type EvidenceOutcome,
  type EvidenceProblem,
  type EvidenceSide,
  type EvidenceWidth,
} from "@ai-office/shared";

import { imageTypeOf } from "../images.ts";

// Taking screenshots out of a sandbox (Seeing the change PRD, FR-250 to
// FR-254). The Agent saved them, with a manifest, in the directory mounted
// for them; its sandbox has gone by the time AI Office reads it. All of it
// is untrusted: only plain files named in the manifest are read, never
// through a link or outside the directory, up to limits on each one's size
// and on their number, and only what starts as a PNG, JPEG or WebP image
// does is kept, whatever its name says. Nothing here fails a run: what
// cannot be used is said in the evidence.

/** The manifest's name in the screenshots directory. */
export const evidenceManifest = "evidence.json";

/** The most of the manifest that is read. */
const maxManifestBytes = 256 * 1024;

/** One screenshot taken out, checked. */
export interface CollectedImage {
  readonly screen: string;
  readonly side: EvidenceSide;
  readonly width: EvidenceWidth;
  readonly mediaType: EvidenceMediaType;
  readonly content: Buffer;
}

/** What a sandbox captured. */
export interface CollectedEvidence {
  readonly outcome: EvidenceOutcome;
  /** Why there are no screenshots; empty when there are. */
  readonly reason: string;
  readonly images: readonly CollectedImage[];
  readonly problems: readonly EvidenceProblem[];
}

/** An Agent's words on one line, without control characters. */
const plain = (value: unknown, most: number): string =>
  typeof value === "string"
    ? value
        .replaceAll(/[\p{Cc}\p{Cf}\s]+/gu, " ")
        .trim()
        .slice(0, most)
    : "";

const listOf = (value: unknown): readonly Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter(
        (each): each is Record<string, unknown> =>
          typeof each === "object" && each !== null,
      )
    : [];

/**
 * Reads the file `name` in `directory`, up to `most` bytes. Throws, saying
 * why, for anything but a plain file of that size directly in it.
 */
async function readPlainFile(
  directory: string,
  name: string,
  most: number,
): Promise<Buffer> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._ -]{0,199}$/.test(name)) {
    throw new Error("its file's name is not a plain one");
  }
  const path = join(directory, name);
  // Looked at before it is opened: opening a pipe would wait for a writer.
  const found = await lstat(path).catch(() => undefined);
  if (found === undefined) {
    throw new Error("its file is missing");
  }
  if (!found.isFile()) {
    throw new Error("it is not a plain file");
  }
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const { size } = await file.stat();
    if (size > most) {
      throw new Error(
        `it is larger than ${String(Math.round(most / 1024 / 1024))} MB`,
      );
    }
    const content = Buffer.alloc(size);
    let read = 0;
    while (read < size) {
      const { bytesRead } = await file.read(content, read, size - read, read);
      if (bytesRead === 0) {
        break;
      }
      read += bytesRead;
    }
    return content.subarray(0, read);
  } finally {
    await file.close();
  }
}

const failed = (reason: string): CollectedEvidence => ({
  outcome: "failed",
  reason,
  images: [],
  problems: [],
});

const why = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Each captured screen's missing widths, which its evidence should have. */
function gapsIn(images: readonly CollectedImage[]): EvidenceProblem[] {
  const problems: EvidenceProblem[] = [];
  for (const screen of new Set(images.map((image) => image.screen))) {
    const has = (side: EvidenceSide, width: EvidenceWidth): boolean =>
      images.some(
        (image) =>
          image.screen === screen &&
          image.side === side &&
          image.width === width,
      );
    // A screen with no "before" at all is a new one (FR-251).
    const isNew = !evidenceWidths.some((width) => has("before", width));
    for (const side of evidenceSides) {
      for (const width of evidenceWidths) {
        if (!has(side, width) && !(side === "before" && isNew)) {
          problems.push({
            screen,
            reason: `No screenshot of it ${side} the change at ${String(width)} px.`,
          });
        }
      }
    }
  }
  return problems;
}

/** What the Agent left in `directory`, checked. */
export async function collectEvidence(
  directory: string,
): Promise<CollectedEvidence> {
  let manifest: Record<string, unknown>;
  try {
    const text = await readPlainFile(
      directory,
      evidenceManifest,
      maxManifestBytes,
    );
    const parsed: unknown = JSON.parse(text.toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) {
      throw new Error("not an object");
    }
    manifest = parsed as Record<string, unknown>;
  } catch {
    return failed("the Agent left no usable record of any.");
  }

  const reason = plain(manifest["reason"], maxEvidenceReason);
  const listed = listOf(manifest["images"]);
  const problems: EvidenceProblem[] = listOf(manifest["problems"])
    .slice(0, maxEvidenceScreens)
    .map((problem) => ({
      screen: plain(problem["screen"], maxEvidenceScreenName) || "A screen",
      reason: plain(problem["reason"], maxEvidenceReason) || "No reason given.",
    }));
  if (listed.length === 0) {
    if (manifest["outcome"] === "no_screens") {
      return { outcome: "no_screens", reason: "", images: [], problems: [] };
    }
    return {
      ...failed(reason === "" ? "no reason was given." : reason),
      problems,
    };
  }

  const images: CollectedImage[] = [];
  const screens = new Set<string>();
  let total = 0;
  const refuse = (screen: string, text: string): void => {
    if (problems.length < maxEvidenceImages) {
      problems.push({ screen, reason: text });
    }
  };
  for (const entry of listed.slice(0, maxEvidenceImages)) {
    const screen = plain(entry["screen"], maxEvidenceScreenName);
    const side = evidenceSides.find((each) => each === entry["side"]);
    const width = evidenceWidths.find((each) => each === entry["width"]);
    if (screen === "" || side === undefined || width === undefined) {
      refuse(
        screen || "A screen",
        "A screenshot of it was left out: it does not say its screen, side and width.",
      );
      continue;
    }
    if (
      images.some(
        (image) =>
          image.screen === screen &&
          image.side === side &&
          image.width === width,
      )
    ) {
      continue;
    }
    if (!screens.has(screen) && screens.size === maxEvidenceScreens) {
      refuse(
        screen,
        `Left out: at most ${String(maxEvidenceScreens)} screens are kept.`,
      );
      continue;
    }
    try {
      const content = await readPlainFile(
        directory,
        typeof entry["file"] === "string" ? entry["file"] : "",
        maxEvidenceImageBytes,
      );
      if (total + content.length > maxEvidenceTotalBytes) {
        throw new Error("the screenshots are too large together");
      }
      const mediaType = imageTypeOf(content, evidenceMediaTypes);
      if (mediaType === undefined) {
        throw new Error("it is not a PNG, JPEG or WebP image");
      }
      total += content.length;
      screens.add(screen);
      images.push({ screen, side, width, mediaType, content });
    } catch (error) {
      refuse(
        screen,
        `The screenshot ${side} the change at ${String(width)} px was left out: ${why(error)}.`,
      );
    }
  }
  if (listed.length > maxEvidenceImages) {
    refuse(
      "More screens",
      `Left out: at most ${String(maxEvidenceImages)} screenshots are kept.`,
    );
  }
  if (images.length === 0) {
    return { ...failed("none of those taken could be kept."), problems };
  }
  const said = new Set(problems.map(({ screen }) => screen));
  return {
    outcome: "captured",
    reason: "",
    images,
    problems: [
      ...problems,
      // One already explained is not said twice.
      ...gapsIn(images).filter(({ screen }) => !said.has(screen)),
    ],
  };
}
