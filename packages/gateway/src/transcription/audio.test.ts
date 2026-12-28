import { describe, expect, it } from "vitest";

import { audioOf } from "./audio.ts";
import { flacFile, mp3File, oggFile, wavFile } from "./sounds.ts";

// What a sound file is and how long, from its bytes alone (Dictation PRD,
// FR-742, FR-743): what a Model billed by the minute costs rests on it.

describe("a sound file's length", () => {
  it("is told for each format the AI Gateway takes", () => {
    expect(audioOf(wavFile(12.5))).toEqual({
      format: "wav",
      contentType: "audio/wav",
      seconds: 12.5,
    });
    expect(audioOf(mp3File(100))).toMatchObject({
      format: "mp3",
      seconds: 2.612,
    });
    expect(audioOf(flacFile(90))).toMatchObject({
      format: "flac",
      seconds: 90,
    });
    expect(audioOf(oggFile(61))).toMatchObject({ format: "ogg", seconds: 61 });
  });

  it("is that of the sound, whatever the header of the file says", () => {
    const lying = wavFile(700);
    lying.writeUInt32LE(3200, 40);
    expect(audioOf(lying)?.seconds).toBe(700);
    // A second by its header, with far more in it than a second holds.
    expect(audioOf(flacFile(1, 5_000_000))?.seconds).toBeGreaterThan(100);
    const ogg = Buffer.concat([oggFile(1), Buffer.alloc(3_000_000)]);
    expect(audioOf(ogg)?.seconds).toBeGreaterThan(20);
  });

  it("skips an MP3's tags, and a WAV's other chunks", () => {
    const tag = Buffer.alloc(110);
    tag.write("ID3", 0, "latin1");
    tag[9] = 100;
    expect(audioOf(Buffer.concat([tag, mp3File(10)]))?.format).toBe("mp3");
    const wav = wavFile(2);
    const list = Buffer.from("LIST\u0003\0\0\0abc\0", "latin1");
    expect(
      audioOf(Buffer.concat([wav.subarray(0, 36), list, wav.subarray(36)]))
        ?.seconds,
    ).toBe(2);
  });

  it("is not told of anything else", () => {
    for (const other of [
      Buffer.alloc(0),
      Buffer.from("What a lovely day."),
      Buffer.from("<html><script>alert(1)</script></html>"),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from("%PDF-1.7"),
      Buffer.from("RIFF\0\0\0\0AVI LIST", "latin1"),
      wavFile(1).subarray(0, 40),
      wavFile(0),
      // One frame's mark is chance; two in a row are not.
      Buffer.concat([mp3File(1), Buffer.from("not another frame")]),
      flacFile(0),
      Buffer.concat([Buffer.from("OggS"), Buffer.alloc(200)]),
      Buffer.alloc(5000, 0xff),
    ]) {
      expect(audioOf(other), other.toString("latin1", 0, 20)).toBeUndefined();
    }
  });

  it("is refused where a header makes no sense", () => {
    const wav = wavFile(1);
    wav.writeUInt32LE(0, 24);
    expect(audioOf(wav)).toBeUndefined();
  });
});
