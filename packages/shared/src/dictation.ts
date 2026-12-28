import { z } from "zod";

import { modelNameSchema } from "./pricing.ts";

// Dictation (its PRD, FR-739 to FR-746): a microphone button that turns
// what the Owner says into text in the box they are writing in. The text is
// made by a Model on one of the Owner's AI Accounts, through the AI
// Gateway. The recording is held in memory only. The AI Gateway, the server
// and the web app share these.

/** A recording stops by itself at this (FR-740). */
export const maxDictationSeconds = 5 * 60;

/** The longest file the AI Gateway's transcription endpoint takes. */
export const maxTranscriptionSeconds = 10 * 60;

/** The largest one, as OpenAI's own endpoint. */
export const maxTranscriptionBytes = 25 * 1024 * 1024;

/** The most a recording from the microphone takes: 5 minutes of WAV. */
export const maxDictationBytes = 12 * 1024 * 1024;

/**
 * Models that turn speech into text, as their AI Providers name them, to
 * choose from; the Owner may name any other.
 */
export const suggestedDictationModels: readonly {
  readonly model: string;
  readonly from: string;
}[] = [
  { model: "openai/whisper-large-v3-turbo", from: "OpenRouter" },
  { model: "openai/gpt-4o-mini-transcribe", from: "OpenRouter" },
  { model: "mistralai/voxtral-mini-transcribe-3-1", from: "OpenRouter" },
  { model: "grok-voice-transcribe-2.0", from: "an xAI API key" },
  { model: "gemini-3.5-flash", from: "a Gemini API key; give it a price" },
  { model: "qwen3-asr-flash", from: "a Qwen API key" },
  { model: "glm-asr-2512", from: "a Z.ai API key, up to 30 seconds" },
  { model: "gpt-4o-mini-transcribe", from: "OpenAI, as a compatible endpoint" },
  { model: "whisper-1", from: "OpenAI, as a compatible endpoint" },
];

/** The body of `PUT /api/office/dictation`: null for no Model. */
export const dictationSettingsSchema = z.strictObject({
  model: modelNameSchema.nullable(),
});
export type DictationSettings = z.infer<typeof dictationSettingsSchema>;

/** The body of `GET /api/office/dictation`, and of a change's answer. */
export const dictationSchema = z.object({
  model: z.string().nullable(),
  /** Whether it is turned on under Paid Features. */
  enabled: z.boolean(),
  /**
   * What keeps it from working, a sentence each, but for what only the
   * browser knows; the button is hidden while there is any (FR-745).
   */
  problems: z.array(z.string()),
});
export type Dictation = z.infer<typeof dictationSchema>;

/** The body of `POST /api/floors/:floorId/dictation`'s answer. */
export const dictatedSchema = z.object({ text: z.string() });

/** Where its settings are, for links. */
export const dictationPath = "/ai-settings#dictation";

/** The error a recording that gave no text is answered with. */
export const dictationErrorCodes = { failed: "dictation_failed" } as const;
