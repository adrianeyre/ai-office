// What a sound file is, and how long, read from its own bytes (Dictation
// PRD, FR-742, FR-743): never from its name, or from what its sender says.
// Its length is what a Model billed by the minute costs, and how a file
// that is too long is refused before it goes anywhere, so a format whose
// length cannot be told is not taken. WAV, MP3, FLAC and Ogg can be. Where
// a header states the length, a file with more in it than could be that
// short is taken to be as long as its size says.

export type AudioFormat = "wav" | "mp3" | "flac" | "ogg";

export interface Audio {
  readonly format: AudioFormat;
  readonly seconds: number;
  readonly contentType: string;
}

/** Shorter than this holds no words. */
const minSeconds = 0.05;

const ascii = (bytes: Buffer, at: number, length: number): string =>
  bytes.toString("latin1", at, at + length);

function wavSeconds(bytes: Buffer): number | undefined {
  if (ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WAVE") {
    return undefined;
  }
  let perSecond: number | undefined;
  for (let at = 12; at + 8 <= bytes.length;) {
    const name = ascii(bytes, at, 4);
    const size = bytes.readUInt32LE(at + 4);
    const start = at + 8;
    if (name === "fmt " && start + 16 <= bytes.length) {
      const channels = bytes.readUInt16LE(start + 2);
      const rate = bytes.readUInt32LE(start + 4);
      const bits = bytes.readUInt16LE(start + 14);
      perSecond = (rate * channels * bits) / 8;
    }
    if (name === "data") {
      // To the end, whatever the header says: a recorder that streams
      // writes no size.
      return perSecond === undefined || perSecond === 0
        ? undefined
        : (bytes.length - start) / perSecond;
    }
    at = start + size + (size % 2);
  }
  return undefined;
}

const mp3Rates = [44_100, 48_000, 32_000];
const mp3Kbps: Record<string, readonly number[]> = {
  "1:1": [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  "1:2": [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  "1:3": [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  "2:1": [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  "2:3": [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};

/** One MPEG audio frame's length in bytes and in seconds. */
function mp3Frame(
  bytes: Buffer,
  at: number,
): { readonly size: number; readonly seconds: number } | undefined {
  if (at + 4 > bytes.length || bytes[at] !== 0xff) {
    return undefined;
  }
  const second = bytes[at + 1] ?? 0;
  const third = bytes[at + 2] ?? 0;
  const version = (second >> 3) & 3;
  const layer = 4 - ((second >> 1) & 3);
  const base = mp3Rates[(third >> 2) & 3];
  if (second >> 5 !== 7 || version === 1 || layer === 4 || base === undefined) {
    return undefined;
  }
  const first = version === 3;
  const kbps =
    mp3Kbps[
      `${first ? "1" : "2"}:${String(first || layer === 1 ? layer : 3)}`
    ]?.[(third >> 4) - 1];
  if (kbps === undefined) {
    return undefined;
  }
  const rate = first ? base : version === 2 ? base / 2 : base / 4;
  const samples = layer === 1 ? 384 : layer === 3 && !first ? 576 : 1152;
  const padding = (third >> 1) & 1;
  const size =
    layer === 1
      ? (Math.floor((12_000 * kbps) / rate) + padding) * 4
      : Math.floor(((samples / 8) * kbps * 1000) / rate) + padding;
  return { size, seconds: samples / rate };
}

function mp3Seconds(bytes: Buffer): number | undefined {
  let at = 0;
  if (ascii(bytes, 0, 3) === "ID3" && bytes.length > 10) {
    const size = [6, 7, 8, 9].reduce(
      (total, index) => total * 128 + ((bytes[index] ?? 0) & 0x7f),
      0,
    );
    at = 10 + size;
  }
  // It starts with a frame, and another follows it: chance does not do that
  // to a file that is something else.
  const head = mp3Frame(bytes, at);
  const next = head === undefined ? undefined : at + head.size;
  if (
    head === undefined ||
    next === undefined ||
    mp3Frame(bytes, next) === undefined
  ) {
    return undefined;
  }
  let seconds = 0;
  while (at < bytes.length) {
    const frame = mp3Frame(bytes, at);
    if (frame === undefined) {
      // A decoder finds the next frame past what it cannot read; so here.
      at += 1;
      continue;
    }
    seconds += frame.seconds;
    at += frame.size;
  }
  return seconds;
}

function flacSeconds(bytes: Buffer): number | undefined {
  if (ascii(bytes, 0, 4) !== "fLaC" || bytes.length < 42) {
    return undefined;
  }
  const packed = bytes.readBigUInt64BE(18);
  const rate = Number(packed >> 44n);
  const channels = Number((packed >> 41n) & 7n) + 1;
  const bits = Number((packed >> 36n) & 31n) + 1;
  const samples = Number(packed & 0xf_ffff_ffffn);
  if (rate === 0 || samples === 0) {
    return undefined;
  }
  return Math.max(
    samples / rate,
    // FLAC never takes more room than the samples do, but for its tags.
    ((bytes.length * 8) / (rate * channels * bits)) * 0.8,
  );
}

/** The most an Ogg stream holds a second, by either codec. */
const oggBitsPerSecond = 1_024_000;

function oggSeconds(bytes: Buffer): number | undefined {
  if (ascii(bytes, 0, 4) !== "OggS") {
    return undefined;
  }
  const streams: { rate: number; last: number }[] = [];
  const current = new Map<number, { rate: number; last: number }>();
  for (let at = 0; at + 27 <= bytes.length;) {
    if (ascii(bytes, at, 4) !== "OggS") {
      break;
    }
    const segments = bytes[at + 26] ?? 0;
    const start = at + 27 + segments;
    let size = 0;
    for (let index = 0; index < segments; index += 1) {
      size += bytes[at + 27 + index] ?? 0;
    }
    const serial = bytes.readUInt32LE(at + 14);
    if (((bytes[at + 5] ?? 0) & 2) !== 0) {
      const rate =
        ascii(bytes, start, 8) === "OpusHead"
          ? 48_000
          : ascii(bytes, start, 7) === "\u0001vorbis" &&
              start + 16 <= bytes.length
            ? bytes.readUInt32LE(start + 12)
            : undefined;
      if (rate !== undefined && rate > 0) {
        const stream = { rate, last: 0 };
        streams.push(stream);
        current.set(serial, stream);
      }
    }
    const granule = bytes.readBigInt64LE(at + 6);
    const stream = current.get(serial);
    if (stream !== undefined && granule > 0n) {
      stream.last = Math.max(stream.last, Number(granule));
    }
    at = start + size;
  }
  return streams.length === 0
    ? undefined
    : Math.max(
        streams.reduce((total, { rate, last }) => total + last / rate, 0),
        (bytes.length * 8) / oggBitsPerSecond,
      );
}

const readers = [
  ["wav", "audio/wav", wavSeconds],
  ["flac", "audio/flac", flacSeconds],
  ["ogg", "audio/ogg", oggSeconds],
  ["mp3", "audio/mpeg", mp3Seconds],
] as const;

/** What `bytes` is; undefined when it is no sound file AI Office can read. */
export function audioOf(bytes: Buffer): Audio | undefined {
  for (const [format, contentType, read] of readers) {
    const seconds = read(bytes);
    if (seconds !== undefined) {
      return Number.isFinite(seconds) && seconds >= minSeconds
        ? { format, contentType, seconds: Math.round(seconds * 1000) / 1000 }
        : undefined;
    }
  }
  return undefined;
}
