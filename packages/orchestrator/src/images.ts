// Telling an image by its content, whatever its name or type says: what an
// Owner attaches to the Manager chat, and what a sandbox hands over as a
// screenshot, are both untrusted.

const startOf = {
  "image/png": (is: Is) => is([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  "image/jpeg": (is: Is) => is([0xff, 0xd8, 0xff]),
  "image/gif": (is: Is) => is([0x47, 0x49, 0x46, 0x38]),
  // RIFF, its size, then WEBP.
  "image/webp": (is: Is) =>
    is([0x52, 0x49, 0x46, 0x46]) && is([0x57, 0x45, 0x42, 0x50], 8),
} as const;
type Is = (bytes: readonly number[], at?: number) => boolean;

/** The image types that can be told. */
export type ImageMediaType = keyof typeof startOf;

const comparing =
  (content: Buffer): Is =>
  (bytes, at = 0) =>
    bytes.every((byte, index) => content[at + index] === byte);

/** Whether `content` starts as an image of `mediaType` does. */
export const looksLikeImage = (mediaType: string, content: Buffer): boolean =>
  Object.hasOwn(startOf, mediaType) &&
  startOf[mediaType as ImageMediaType](comparing(content));

/** Which of `allowed` types `content` is, by how it starts, if any. */
export const imageTypeOf = <Type extends ImageMediaType>(
  content: Buffer,
  allowed: readonly Type[],
): Type | undefined => allowed.find((type) => looksLikeImage(type, content));
