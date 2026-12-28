import type { Phone, PhoneView } from "@ai-office/communications";
import {
  apiErrorCodes,
  connectionErrorCodes,
  phoneCallPath,
  phoneCodeRequestSchema,
  phoneNumberRequestSchema,
  phonePinRequestSchema,
  phoneSettingsRequestSchema,
  type ApiError,
  type PhoneInfo,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import { clientKey } from "../auth/login-limiter.ts";
import { sendInvalidRequest } from "../auth/responses.ts";
import {
  createDeliveryLimiter,
  type DeliveryLimits,
} from "../webhooks/delivery-limiter.ts";
import { sendConnectionError } from "./routes.ts";

// The Owner's number, the Phone PIN and when AI Office may ring (Texts and
// calls PRD, FR-720 to FR-727), each behind a signed-in session; and the one
// way in for Twilio (FR-735; ADR 0043), `POST /api/phone/calls/<address>/
// <step>`, which has none. A sender is counted before anything it sent is
// read, and the phone service believes a request only for its signature, for
// a call still going. Every refusal is the same, so none says whether an
// address is real. Neither the address nor what came is ever logged.

const infoBody = (view: PhoneView): PhoneInfo => ({
  number: view.number,
  codeExpiresAt: view.codeExpiresAt?.toISOString() ?? null,
  pinSet: view.pinSet,
  callKinds: [...view.callKinds],
  waitMinutes: view.waitMinutes,
  callsPerDay: view.callsPerDay,
  textsPerDay: view.textsPerDay,
  textPriceUsd: view.textPriceUsd,
  callMinutePriceUsd: view.callMinutePriceUsd,
  onlyTells: view.onlyTells,
});

interface ConnectionParams {
  readonly connectionId: string;
}

/** The Owner's side of it. */
export function registerPhoneRoutes(
  app: FastifyInstance,
  options: { readonly phone: Phone | undefined },
): void {
  const answer = async (
    reply: FastifyReply,
    task: (phone: Phone) => Promise<PhoneView>,
  ): Promise<unknown> => {
    const { phone } = options;
    if (phone === undefined) {
      const body: ApiError = {
        error: connectionErrorCodes.connectionNotFound,
        message: "Texts and calls are not available here.",
      };
      return reply.code(404).send(body);
    }
    try {
      return infoBody(await task(phone));
    } catch (error) {
      return sendConnectionError(reply, error);
    }
  };
  const path = "/api/connections/:connectionId/phone";
  const owner = { config: { access: "owner" } } as const;

  app.get<{ Params: ConnectionParams }>(path, owner, (request, reply) =>
    answer(reply, (phone) => phone.view(request.params.connectionId)),
  );

  app.patch<{ Params: ConnectionParams }>(path, owner, (request, reply) => {
    const parsed = phoneSettingsRequestSchema.safeParse(request.body);
    return parsed.success
      ? answer(reply, (phone) =>
          phone.change(request.params.connectionId, parsed.data),
        )
      : sendInvalidRequest(reply, parsed.error);
  });

  app.put<{ Params: ConnectionParams }>(
    `${path}/number`,
    owner,
    (request, reply) => {
      const parsed = phoneNumberRequestSchema.safeParse(request.body);
      return parsed.success
        ? answer(reply, (phone) =>
            phone.setNumber(request.params.connectionId, parsed.data.number),
          )
        : sendInvalidRequest(reply, parsed.error);
    },
  );

  app.delete<{ Params: ConnectionParams }>(
    `${path}/number`,
    owner,
    (request, reply) =>
      answer(reply, (phone) => phone.removeNumber(request.params.connectionId)),
  );

  app.post<{ Params: ConnectionParams }>(
    `${path}/confirm`,
    owner,
    (request, reply) => {
      const parsed = phoneCodeRequestSchema.safeParse(request.body);
      return parsed.success
        ? answer(reply, (phone) =>
            phone.confirmNumber(request.params.connectionId, parsed.data.code),
          )
        : sendInvalidRequest(reply, parsed.error);
    },
  );

  app.put<{ Params: ConnectionParams }>(
    `${path}/pin`,
    owner,
    (request, reply) => {
      const parsed = phonePinRequestSchema.safeParse(request.body);
      return parsed.success
        ? answer(reply, (phone) =>
            phone.setPin(request.params.connectionId, parsed.data.pin),
          )
        : sendInvalidRequest(reply, parsed.error);
    },
  );

  app.post<{ Params: ConnectionParams }>(
    `${path}/test-call`,
    owner,
    (request, reply) =>
      answer(reply, (phone) => phone.testCall(request.params.connectionId)),
  );
}

/** How many a sender may post in a window, rightly signed or not. */
export const twilioRequestLimits: DeliveryLimits = {
  freeFailures: 120,
  windowMs: 60_000,
};
/** Twilio's requests are small: this is far more than any needs. */
const maxBodyBytes = 16 * 1024;

/** Twilio's side of it. */
export async function registerTwilioRoutes(
  app: FastifyInstance,
  options: { readonly phone: Phone | undefined; readonly now: () => Date },
): Promise<void> {
  const { phone, now } = options;
  const requests = createDeliveryLimiter({ ...twilioRequestLimits, now });
  const failures = createDeliveryLimiter({ now });

  await app.register((twilio, _options, done) => {
    twilio.removeAllContentTypeParsers();
    twilio.addContentTypeParser(
      "application/x-www-form-urlencoded",
      { parseAs: "string", bodyLimit: maxBodyBytes },
      (_request, body, parsed) => {
        parsed(null, body);
      },
    );
    // Before the body is read.
    twilio.addHook("onRequest", async (request, reply) => {
      const client = clientKey(request.ip);
      const retryAfter =
        requests.refusedFor(client) ?? failures.refusedFor(client);
      if (retryAfter !== undefined) {
        const body: ApiError = {
          error: apiErrorCodes.tooManyAttempts,
          message: "Too many requests.",
        };
        return reply
          .code(429)
          .header("retry-after", String(retryAfter))
          .send(body);
      }
      requests.failed(client);
    });
    twilio.post<{
      Params: { readonly address: string; readonly step: string };
    }>(
      `${phoneCallPath}/:address/:step`,
      {
        config: { access: "public" },
        bodyLimit: maxBodyBytes,
        // The address belongs to one call: it is not logged.
        logLevel: "warn",
      },
      async (request, reply) => {
        const client = clientKey(request.ip);
        const signature = request.headers["x-twilio-signature"];
        const form = new URLSearchParams(
          typeof request.body === "string" ? request.body : "",
        );
        const fields = Object.fromEntries(form);
        const answered =
          phone === undefined ||
          typeof signature !== "string" ||
          // Twilio repeats no field; one repeated would be read two ways.
          Object.keys(fields).length !== form.size
            ? ({ outcome: "refused" } as const)
            : await phone.take({ ...request.params, fields, signature });
        if (answered.outcome === "refused") {
          if (failures.failed(client)) {
            request.log.warn(
              { client },
              "Requests about calls are refused from this sender for a while: too many were not Twilio's, or not for a call going on.",
            );
          }
          const body: ApiError = {
            error: apiErrorCodes.unauthorized,
            message: "Refused.",
          };
          return reply.code(403).send(body);
        }
        failures.passed(client);
        return reply.type("text/xml; charset=utf-8").send(answered.twiml);
      },
    );
    done();
  });
}
