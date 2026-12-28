import { maxDictationSeconds } from "@ai-office/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { withSaid } from "./insert.ts";
import { microphone, microphoneProblem } from "./recorder.ts";
import { mixed, wavOf, wavRate } from "./wav.ts";

// The microphone, the WAV file made of it, and the words put in the box
// (Dictation PRD, FR-739 to FR-741), with the browser's own parts faked.

const stopTrack = vi.fn();
let refusal: Error | undefined;
let samples: number;

class FakeRecorder {
  state = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["webm"]) });
    this.onstop?.();
  }
}

beforeEach(() => {
  refusal = undefined;
  samples = wavRate;
  stopTrack.mockClear();
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal(
    "OfflineAudioContext",
    class {
      decodeAudioData() {
        return samples === 0
          ? Promise.reject(new Error("Unable to decode audio data"))
          : Promise.resolve({
              numberOfChannels: 2,
              getChannelData: (channel: number) =>
                new Float32Array(samples).fill(channel),
            });
      }
    },
  );
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: () =>
        refusal === undefined
          ? Promise.resolve({ getTracks: () => [{ stop: stopTrack }] })
          : Promise.reject(refusal),
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const named = (name: string) =>
  Object.assign(new Error("Refused by the browser."), { name });

describe("a recording", () => {
  it("is a mono 16 kHz WAV file, and lets go of the microphone", async () => {
    const recording = await microphone.start();
    expect(stopTrack).not.toHaveBeenCalled();
    const wav = await recording.stop();
    expect(stopTrack).toHaveBeenCalledOnce();
    expect(wav.type).toBe("audio/wav");
    // One second: a header, and two bytes a sample.
    expect(wav.size).toBe(44 + wavRate * 2);
  });

  it("is never longer than 5 minutes", async () => {
    samples = (maxDictationSeconds + 2) * wavRate;
    const wav = await (await microphone.start()).stop();
    expect(wav.size).toBe(44 + maxDictationSeconds * wavRate * 2);
  });

  it("lets go of the microphone when it is discarded", async () => {
    (await microphone.start()).discard();
    expect(stopTrack).toHaveBeenCalledOnce();
  });

  it("says so when nothing can be made of it", async () => {
    samples = 0;
    await expect((await microphone.start()).stop()).rejects.toThrow(
      "Say it again.",
    );
  });

  it("says what to do when the browser gives no microphone", async () => {
    for (const [name, says] of [
      ["NotAllowedError", "Allow it in the browser's settings for this site"],
      ["NotFoundError", "No microphone was found"],
      ["NotReadableError", "Another app may have it"],
      ["OverconstrainedError", "could not be used"],
    ] as const) {
      refusal = named(name);
      await expect(microphone.start()).rejects.toThrow(says);
    }
  });
});

describe("whether a page can have a microphone", () => {
  it("is no over plain http, and in a browser without one", () => {
    expect(microphoneProblem()).toBeUndefined();
    vi.stubGlobal("navigator", {});
    expect(microphoneProblem()).toContain("cannot record");
    vi.stubGlobal("isSecureContext", false);
    expect(microphoneProblem()).toContain("HTTPS, or at localhost");
  });
});

describe("the WAV file", () => {
  it("holds each sample, kept within its range, and the mean of two channels", async () => {
    const view = new DataView(
      await wavOf(new Float32Array([0, 1, -1, 3])).arrayBuffer(),
    );
    expect([44, 46, 48, 50].map((at) => view.getInt16(at, true))).toEqual([
      0, 32_767, -32_767, 32_767,
    ]);
    expect([
      ...mixed([new Float32Array([1, 0]), new Float32Array([0, 1])]),
    ]).toEqual([0.5, 0.5]);
  });
});

describe("words put into what is written", () => {
  it("keeps all of it, with a space only where words would touch", () => {
    for (const [text, at, result] of [
      ["", 0, "said"],
      ["ab", 1, "a said b"],
      ["a ", 2, "a said"],
      ["a, b", 1, "a said, b"],
      [" b", 0, "said b"],
      ["a\n", 2, "a\nsaid"],
    ] as const) {
      expect(withSaid(text, at, "said").text).toBe(result);
    }
    expect(withSaid("ab", 1, "said").caret).toBe(7);
  });
});
