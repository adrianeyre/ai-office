// A recording as the server takes it (Dictation PRD, FR-742): one channel
// at 16 kHz, 16 bits a sample, in a WAV file. That is all a voice needs,
// every AI Provider reads it, and its length is plain from its size.
// Browsers record in formats of their own that they do not agree on.

export const wavRate = 16_000;

/** `samples`, from -1 to 1 at `wavRate`, as a WAV file. */
export function wavOf(samples: Float32Array): Blob {
  const header = 44;
  const view = new DataView(new ArrayBuffer(header + samples.length * 2));
  const text = (at: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(at + index, value.charCodeAt(index));
    }
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, wavRate, true);
  view.setUint32(28, wavRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, index) => {
    view.setInt16(
      header + index * 2,
      Math.round(Math.max(-1, Math.min(1, sample)) * 0x7fff),
      true,
    );
  });
  return new Blob([view.buffer], { type: "audio/wav" });
}

/** Several channels as one: their average. */
export function mixed(channels: readonly Float32Array[]): Float32Array {
  const [first] = channels;
  if (first === undefined || channels.length === 1) {
    return first ?? new Float32Array();
  }
  return first.map(
    (_sample, index) =>
      channels.reduce((sum, channel) => sum + (channel[index] ?? 0), 0) /
      channels.length,
  );
}
