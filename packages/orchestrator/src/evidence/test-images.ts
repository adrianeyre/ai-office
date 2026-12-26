import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { evidenceManifest } from "./collect.ts";

// Small stand-ins for screenshots, for tests: each starts as its type does.

/** Bytes that start as a PNG does, `tag` telling one from another. */
export const png = (tag = ""): Buffer =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from(tag),
  ]);

/** A manifest entry and its image, for each side and width asked for. */
export async function saveShots(
  directory: string,
  shots: readonly {
    readonly screen: string;
    readonly side: "before" | "after";
    readonly width: number;
    readonly tag?: string;
  }[],
  rest: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  const images = [];
  for (const [index, { tag, ...shot }] of shots.entries()) {
    const file = `shot-${String(index)}.png`;
    await writeFile(
      join(directory, file),
      png(tag ?? `${shot.screen} ${shot.side} ${String(shot.width)}`),
    );
    images.push({ ...shot, file });
  }
  await saveManifest(directory, { outcome: "captured", images, ...rest });
}

export const saveManifest = (
  directory: string,
  manifest: unknown,
): Promise<void> =>
  writeFile(join(directory, evidenceManifest), JSON.stringify(manifest));

/** A changed screen: before and after, at both widths. */
export const bothSides = (screen: string) =>
  (["before", "after"] as const).flatMap((side) =>
    [1280, 390].map((width) => ({ screen, side, width })),
  );
