import type { Readable, Writable } from "node:stream";

// What travels in a stream between AI Office and a Runner: records, each a
// line of JSON with its length before it, some with a file's bytes after.

/** The most one record's JSON may be: a command's output, at most. */
const maxRecordBytes = 8 * 1024 * 1024;

/** Writes `chunk`, waiting while the stream is full; rejects once it ends. */
export function writeAll(stream: Writable, chunk: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const failed = () => {
      stream.off("drain", drained);
      reject(stream.errored ?? new Error("The stream was closed."));
    };
    const drained = () => {
      stream.off("close", failed);
      resolve();
    };
    if (stream.destroyed) {
      failed();
    } else if (stream.write(chunk)) {
      resolve();
    } else {
      stream.once("drain", drained);
      stream.once("close", failed);
    }
  });
}

export async function writeRecord(
  stream: Writable,
  record: object,
  content?: Buffer,
): Promise<void> {
  const json = Buffer.from(JSON.stringify(record));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(json.length);
  await writeAll(
    stream,
    Buffer.concat(
      content === undefined ? [length, json] : [length, json, content],
    ),
  );
}

export interface RecordReader {
  /** The next record; undefined at the stream's end. */
  next(): Promise<unknown>;
  /** The next `size` bytes, a chunk at a time: a file's, after its record. */
  content(size: number): AsyncGenerator<Buffer, void>;
}

export function recordReader(stream: Readable): RecordReader {
  // Read to its end, the stream is left open: the answer goes the other way.
  const chunks = stream.iterator({
    destroyOnReturn: false,
  }) as AsyncIterator<Buffer>;
  let held: Buffer = Buffer.alloc(0);
  const more = async (): Promise<boolean> => {
    const next = await chunks.next();
    if (next.done === true) {
      return false;
    }
    held = held.length === 0 ? next.value : Buffer.concat([held, next.value]);
    return true;
  };
  const cutShort = () => new Error("The stream ended part-way.");
  const exactly = async (size: number): Promise<Buffer> => {
    while (held.length < size) {
      if (!(await more())) {
        throw cutShort();
      }
    }
    const taken = held.subarray(0, size);
    held = held.subarray(size);
    return taken;
  };
  return {
    async next() {
      while (held.length === 0) {
        if (!(await more())) {
          return undefined;
        }
      }
      const size = (await exactly(4)).readUInt32BE();
      if (size > maxRecordBytes) {
        throw new Error("A record is too long.");
      }
      return JSON.parse((await exactly(size)).toString()) as unknown;
    },
    async *content(size) {
      let left = size;
      while (left > 0) {
        if (held.length === 0 && !(await more())) {
          throw cutShort();
        }
        const taken = held.subarray(0, left);
        held = held.subarray(taken.length);
        left -= taken.length;
        yield taken;
      }
    },
  };
}
