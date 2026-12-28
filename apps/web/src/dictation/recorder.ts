import { maxDictationSeconds } from "@ai-office/shared";

import { mixed, wavOf, wavRate } from "./wav.ts";

// The microphone (Dictation PRD, FR-740): a recording is in this page's
// memory only. Nothing is written to the browser's storage, and `discard`
// or leaving the page lets go of it and of the microphone.

/** A recording under way. */
export interface Recording {
  /** When it ends, by itself too: when the microphone is unplugged. */
  readonly ended: Promise<unknown>;
  /** Ends it and gives what was said, as a WAV file. */
  stop(): Promise<Blob>;
  /** Ends it and drops what was said. */
  discard(): void;
}

/** Why there is no recording; `message` says what to do about it. */
export class MicrophoneError extends Error {}

/** Whether this page may ever use a microphone, and why not. */
export function microphoneProblem(): string | undefined {
  // Browsers give it to HTTPS and to this computer's own pages only.
  if (!window.isSecureContext) {
    return "This page is open over plain http. Browsers let a page use the microphone only over HTTPS, or at localhost on the computer AI Office runs on.";
  }
  return typeof MediaRecorder === "undefined" ||
    // Absent in some browsers, whatever its type says.
    (navigator.mediaDevices as MediaDevices | undefined) === undefined
    ? "This browser cannot record from a microphone."
    : undefined;
}

const refusals: Readonly<Record<string, string>> = {
  NotAllowedError:
    "Your browser did not let AI Office use the microphone. Allow it in the browser's settings for this site, from the icon beside the address, and check that your device lets the browser use it. Then press the microphone again.",
  NotFoundError: "No microphone was found. Connect one, then try again.",
  NotReadableError:
    "The microphone could not be used. Another app may have it: close that, then try again.",
};

async function asWav(recorded: Blob): Promise<Blob> {
  // Decoding at this rate converts to it, whatever was recorded.
  const context = new OfflineAudioContext(1, 1, wavRate);
  const audio = await context.decodeAudioData(await recorded.arrayBuffer());
  const channels = Array.from({ length: audio.numberOfChannels }, (_, index) =>
    audio.getChannelData(index),
  );
  return wavOf(mixed(channels).subarray(0, maxDictationSeconds * wavRate));
}

async function start(): Promise<Recording> {
  const problem = microphoneProblem();
  if (problem !== undefined) {
    throw new MicrophoneError(problem);
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    throw new MicrophoneError(
      (error instanceof Error ? refusals[error.name] : undefined) ??
        "The microphone could not be used.",
      { cause: error },
    );
  }
  const release = () => {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  };
  let chunks: Blob[] = [];
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = ({ data }) => {
      chunks.push(data);
    };
    recorder.start();
  } catch (error) {
    release();
    throw new MicrophoneError("The microphone could not be used.", {
      cause: error,
    });
  }
  const ended = new Promise<void>((resolve) => {
    recorder.onstop = () => {
      resolve();
    };
  });
  const end = () => {
    if (recorder.state !== "inactive") {
      recorder.stop();
    }
  };
  return {
    ended,
    async stop() {
      end();
      await ended;
      release();
      const recorded = new Blob(chunks, { type: recorder.mimeType });
      chunks = [];
      try {
        return await asWav(recorded);
      } catch (error) {
        throw new MicrophoneError(
          "Nothing could be made of that recording. Say it again.",
          { cause: error },
        );
      }
    },
    discard() {
      recorder.ondataavailable = null;
      chunks = [];
      end();
      release();
    },
  };
}

/** Starts a recording (tests stub it). */
export const microphone = { start };
