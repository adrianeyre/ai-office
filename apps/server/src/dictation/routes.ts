import {
  dictationErrorCodes,
  dictationSettingsSchema,
  maxDictationBytes,
  type ApiError,
} from "@ai-office/shared";
import type { FastifyInstance } from "fastify";

import { notFoundBody, sendInvalidRequest } from "../auth/responses.ts";
import { DictationError, type Dictation } from "./dictation.ts";

// The Dictation API (its PRD, FR-739 to FR-746): the Model it uses with
// what keeps it from working, and turning one recording into text for the
// box the Owner is writing in. The recording is the request's body, held in
// memory while it is answered. Neither it nor its text is logged. Every
// route needs a signed-in session.

export async function registerDictationRoutes(
  app: FastifyInstance,
  options: { readonly dictation: Dictation },
): Promise<void> {
  const { dictation } = options;

  app.get("/api/office/dictation", { config: { access: "owner" } }, () =>
    dictation.view(),
  );

  app.put(
    "/api/office/dictation",
    { config: { access: "owner" } },
    async (request, reply) => {
      const parsed = dictationSettingsSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      const set = await dictation.setSettings(parsed.data);
      request.log.info(parsed.data, "The Dictation Model was set.");
      return set;
    },
  );

  // Its own scope, whose bodies are the recording's bytes.
  await app.register((recordings, _options, done) => {
    recordings.removeAllContentTypeParsers();
    recordings.addContentTypeParser(
      "*",
      { parseAs: "buffer", bodyLimit: maxDictationBytes },
      (_request, body, parsed) => {
        parsed(null, body);
      },
    );
    recordings.post<{ Params: { readonly floorId: string } }>(
      "/api/floors/:floorId/dictation",
      { config: { access: "owner" }, bodyLimit: maxDictationBytes },
      async (request, reply) => {
        const gone = new AbortController();
        reply.raw.once("close", () => {
          if (!reply.raw.writableFinished) {
            gone.abort();
          }
        });
        try {
          const text = await dictation.textOf(
            request.params.floorId,
            Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0),
            gone.signal,
          );
          return text === undefined
            ? await reply.code(404).send(notFoundBody)
            : { text };
        } catch (error) {
          if (gone.signal.aborted) {
            // The Owner left the page: there is nobody to answer.
            return reply;
          }
          if (!(error instanceof DictationError)) {
            throw error;
          }
          // Its words may repeat what was said, so they are not logged.
          request.log.warn(
            { status: error.status },
            "A recording could not be turned into text.",
          );
          const body: ApiError = {
            error: dictationErrorCodes.failed,
            message: error.message,
          };
          return reply.code(error.status).send(body);
        }
      },
    );
    done();
  });
}
