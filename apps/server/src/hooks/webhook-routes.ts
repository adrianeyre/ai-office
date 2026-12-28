import type { HookWebhooks } from "@ai-office/orchestrator";
import {
  apiErrorCodes,
  hookWebhookPath,
  maxHookWebhookBytes,
  type ApiError,
} from "@ai-office/shared";
import type { FastifyError, FastifyInstance, FastifyReply } from "fastify";

import { clientKey } from "../auth/login-limiter.ts";
import { notFoundBody } from "../auth/responses.ts";
import {
  createDeliveryLimiter,
  type DeliveryLimits,
} from "../webhooks/delivery-limiter.ts";

// Where another service posts the webhooks that start a Hook (Webhook Hooks
// PRD, FR-748 to FR-752; ADR 0044): `POST /api/hooks/<address>`. It needs
// no session, since the service has none. A sender is counted before
// anything it sent is read, its body is taken as the bytes that came, at
// most 64 KB of them and within ten seconds, and the orchestrator believes
// it only for its signature. A right one is answered `202` at once, whatever
// comes of it. Nothing a delivery held is logged, nor the address it was
// sent to.

/** How many a sender may post in a window, rightly signed or not. */
export const hookWebhookRequestLimits: DeliveryLimits = {
  freeFailures: 120,
  windowMs: 60_000,
};
/** How long a sender has to finish its request. */
const defaultBodyTimeoutMs = 10_000;

const tooMany = (reply: FastifyReply, retryAfter: number): FastifyReply => {
  const body: ApiError = {
    error: apiErrorCodes.tooManyAttempts,
    message: `Too many webhooks. Try again in ${String(retryAfter)} ${retryAfter === 1 ? "second" : "seconds"}.`,
  };
  return reply.code(429).header("retry-after", String(retryAfter)).send(body);
};

const refuse = (
  reply: FastifyReply,
  code: number,
  error: ApiError["error"],
  message: string,
): FastifyReply => {
  const body: ApiError = { error, message };
  return reply.code(code).send(body);
};

/** Registers it; answers what forgets every sender refused until now. */
export async function registerHookWebhookRoutes(
  app: FastifyInstance,
  options: {
    readonly webhooks: HookWebhooks;
    readonly now: () => Date;
    readonly bodyTimeoutMs?: number;
  },
): Promise<() => void> {
  const { webhooks, now } = options;
  /** What each sender posts, and what of it was refused. */
  const requests = createDeliveryLimiter({ ...hookWebhookRequestLimits, now });
  const failures = createDeliveryLimiter({ now });

  // Every secret is known to the redactor before a request is taken.
  app.addHook("onReady", async () => {
    await webhooks.registerSecrets().catch((error: unknown) => {
      app.log.warn({ err: error }, "Hooks' webhook secrets were not read.");
    });
  });

  await app.register((deliveries, _options, done) => {
    deliveries.removeAllContentTypeParsers();
    deliveries.addContentTypeParser(
      "*",
      { parseAs: "buffer", bodyLimit: maxHookWebhookBytes },
      (_request, body, parsed) => {
        parsed(null, body);
      },
    );
    // Before the body is read.
    deliveries.addHook("onRequest", async (request, reply) => {
      const client = clientKey(request.ip);
      const retryAfter =
        requests.refusedFor(client) ?? failures.refusedFor(client);
      if (retryAfter !== undefined) {
        return tooMany(reply, retryAfter);
      }
      requests.failed(client);
      // One that never finishes is hung up on.
      const timer = setTimeout(() => {
        request.raw.destroy();
      }, options.bodyTimeoutMs ?? defaultBodyTimeoutMs);
      const stop = () => {
        clearTimeout(timer);
      };
      request.raw.once("end", stop);
      request.raw.once("close", stop);
      reply.raw.once("close", stop);
    });
    deliveries.post<{ Params: { readonly address: string } }>(
      `${hookWebhookPath}/:address`,
      {
        config: { access: "public" },
        bodyLimit: maxHookWebhookBytes,
        // The address is as good as a name for the Hook: it is not logged.
        logLevel: "warn",
        errorHandler: (error: FastifyError, request, reply) => {
          if (error.code !== "FST_ERR_CTP_BODY_TOO_LARGE") {
            throw error;
          }
          failures.failed(clientKey(request.ip));
          // Noted without waiting, so a real address is no slower to answer.
          void webhooks
            .tooLarge(request.params.address)
            .catch((failure: unknown) => {
              request.log.error({ err: failure }, "A refusal was not noted.");
            });
          refuse(
            reply,
            413,
            apiErrorCodes.invalidRequest,
            `A webhook's body is at most ${String(maxHookWebhookBytes / 1024)} KB.`,
          );
        },
      },
      async (request, reply) => {
        const client = clientKey(request.ip);
        const outcome = await webhooks.receive({
          address: request.params.address,
          header: (name) => {
            const value = request.headers[name];
            return typeof value === "string" ? value : undefined;
          },
          body: Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0),
        });
        switch (outcome.status) {
          case "not_here":
            failures.failed(client);
            return reply.code(404).send(notFoundBody);
          case "refused":
            if (failures.failed(client)) {
              request.log.warn(
                { hookId: outcome.hookId, client },
                "Webhooks to Hooks are refused from this sender for a while: too many were unsigned or wrongly signed.",
              );
            }
            return refuse(
              reply,
              401,
              apiErrorCodes.unauthorized,
              "The webhook's signature is missing or does not match.",
            );
          case "not_text":
            return refuse(
              reply,
              400,
              apiErrorCodes.invalidRequest,
              "The webhook's body is not JSON or text.",
            );
          case "taken":
            failures.passed(client);
            return reply.code(202).send({ accepted: true });
        }
      },
    );
    done();
  });

  return () => {
    failures.clear();
  };
}
