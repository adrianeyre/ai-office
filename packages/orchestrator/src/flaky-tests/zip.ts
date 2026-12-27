import { inflateRawSync } from "node:zlib";

// Reads the zip archives GitHub Actions' artifacts come in (Flaky Test
// Quarantine PRD, FR-511): only what a report needs. Whatever CI ran wrote
// them, so they are untrusted: nothing is written to a disk, no name in one
// is a path of ours, and no more is unpacked than is asked for.

export interface ZipEntry {
  readonly name: string;
  /** Its size unpacked, as the archive says. */
  readonly bytes: number;
  /** Its content; throws when it is more than `most` bytes, or damaged. */
  read(most: number): Buffer;
}

const endSignature = 0x06054b50;
const entrySignature = 0x02014b50;
const localSignature = 0x04034b50;
const endLength = 22;
const maxComment = 0xffff;

/** The archive's files; throws when it is not a zip archive. */
export function readZip(archive: Uint8Array): ZipEntry[] {
  const zip = Buffer.from(
    archive.buffer,
    archive.byteOffset,
    archive.byteLength,
  );
  let end = zip.length - endLength;
  const first = Math.max(0, end - maxComment);
  while (end >= first && zip.readUInt32LE(end) !== endSignature) {
    end -= 1;
  }
  if (end < first) {
    throw new Error("It is not a zip archive.");
  }
  const entries: ZipEntry[] = [];
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left -= 1) {
    if (zip.readUInt32LE(at) !== entrySignature) {
      throw new Error("The zip archive is damaged.");
    }
    const method = zip.readUInt16LE(at + 10);
    const packed = zip.readUInt32LE(at + 20);
    const bytes = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    at +=
      46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    if (name.endsWith("/")) {
      continue;
    }
    entries.push({
      name,
      bytes,
      read(most) {
        if (bytes > most || packed > most) {
          throw new Error(`${name} is too large.`);
        }
        if (zip.readUInt32LE(local) !== localSignature) {
          throw new Error("The zip archive is damaged.");
        }
        const from =
          local +
          30 +
          zip.readUInt16LE(local + 26) +
          zip.readUInt16LE(local + 28);
        const content = zip.subarray(from, from + packed);
        if (method === 0) {
          return content;
        }
        if (method !== 8) {
          throw new Error(`${name} is packed in a way that is not read.`);
        }
        // What the archive says of a size is not believed.
        return inflateRawSync(content, { maxOutputLength: Math.max(1, most) });
      },
    });
  }
  return entries;
}
