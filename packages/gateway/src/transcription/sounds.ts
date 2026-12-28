// Sound files made for the tests, each with a known length (Dictation PRD,
// FR-742). Not exported from the package.

/** Silence, as 16 kHz mono WAV. */
export function wavFile(seconds: number, rate = 16_000): Buffer {
  const data = Buffer.alloc(Math.round(seconds * rate) * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** MPEG-1 layer III frames: 128 kbit/s at 44.1 kHz. */
export function mp3File(frames: number): Buffer {
  const frame = Buffer.alloc(417);
  frame.set([0xff, 0xfb, 0x90, 0x00]);
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}

/** A FLAC file's header, saying `seconds` at 16 kHz mono 16 bits. */
export function flacFile(seconds: number, size = 100): Buffer {
  const file = Buffer.alloc(size);
  file.write("fLaC", 0, "latin1");
  file.writeBigUInt64BE(
    (16_000n << 44n) | (15n << 36n) | BigInt(seconds * 16_000),
    18,
  );
  return file;
}

/** One page of an Ogg stream. */
function oggPage(first: boolean, granule: bigint, body: Buffer): Buffer {
  const header = Buffer.alloc(28);
  header.write("OggS", 0, "latin1");
  header[5] = first ? 2 : 0;
  header.writeBigInt64LE(granule, 6);
  header.writeUInt32LE(7, 14);
  header[26] = 1;
  header[27] = body.length;
  return Buffer.concat([header, body]);
}

/** Ogg Opus: its head, then pages up to `seconds`. */
export function oggFile(seconds: number): Buffer {
  return Buffer.concat([
    oggPage(true, 0n, Buffer.from("OpusHead\u0001\u0001".padEnd(19, "\0"))),
    oggPage(false, BigInt(seconds * 48_000), Buffer.alloc(100)),
  ]);
}

/** A transcription request's form. */
export function formOf(
  file: Uint8Array | string | undefined,
  fields: Readonly<Record<string, string>> = { model: "whisper-1" },
  name = "speech.wav",
): FormData {
  const form = new FormData();
  for (const [field, value] of Object.entries(fields)) {
    form.set(field, value);
  }
  if (typeof file === "string") {
    form.set("file", file);
  } else if (file !== undefined) {
    form.set("file", new Blob([new Uint8Array(file)]), name);
  }
  return form;
}
