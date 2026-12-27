import {
  putBackBlockText,
  putBackPlace,
  puttingBack,
  type EventBus,
  type EventOfType,
  type PutBackPlace,
} from "@ai-office/events";
import {
  apiErrorCodes,
  putBackErrorCodes,
  putBackPath,
  putBackRequestSchema,
  type ApiError,
  type ChangedSince,
  type PutBackConflict,
  type PutBackResponse,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { sendInvalidRequest } from "../auth/responses.ts";
import {
  currentValue,
  putBackPages,
  sameSetting,
  type PageRequest,
  type RecordedChange,
} from "./pages.ts";

// Put back (Undo a settings change PRD, FR-216 to FR-220): returns the
// settings of a `config.changed` event to their earlier values. Each goes
// through its own settings page's route, as the same signed-in Owner, so
// it is validated, refused and carried out as an edit there is. A page is
// saved in one request, which applies all of it or none (FR-218).

/** What an Owner's request is known by, sent on to a page's route. */
const sentOn = [
  "cookie",
  "x-csrf-token",
  "host",
  "origin",
  "sec-fetch-site",
  "user-agent",
] as const;

const sendRefusal = (
  reply: FastifyReply,
  status: number,
  error: string,
  message: string,
) => reply.code(status).send({ error, message } satisfies ApiError);

/** A setting to put back: its change, and where it is. */
interface Setting {
  readonly change: RecordedChange;
  readonly place: PutBackPlace;
}

export function registerPutBackRoute(
  app: FastifyInstance,
  options: { readonly bus: Pick<EventBus, "history"> },
): void {
  /**
   * Asks one of AI Office's own routes, as the request's Owner. Awaited
   * here, as the request is only sent once it is waited for: in the
   * context (`puttingBack`) it was asked in.
   */
  const ask = async (
    request: FastifyRequest,
    { method, url, body }: Omit<PageRequest, "method"> & { method: string },
  ) =>
    await app.inject({
      method: method as PageRequest["method"],
      url,
      remoteAddress: request.ip,
      headers: Object.fromEntries(
        sentOn.flatMap((name) => {
          const value = request.headers[name];
          return value === undefined ? [] : [[name, value]];
        }),
      ),
      ...(body === undefined ? {} : { payload: body as object }),
    });

  const eventOf = async (
    id: string,
  ): Promise<EventOfType<"config.changed"> | undefined> => {
    if (!/^[1-9]\d{0,14}$/.test(id)) {
      return undefined;
    }
    const [stored] = await options.bus.history({
      filter: { types: ["config.changed"] },
      beforeId: Number(id) + 1,
      limit: 1,
    });
    return stored?.id === Number(id) && stored.event.type === "config.changed"
      ? stored.event
      : undefined;
  };

  const putBack = async (
    request: FastifyRequest<{ Params: { readonly eventId: string } }>,
    reply: FastifyReply,
  ): Promise<unknown> => {
    const parsed = putBackRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendInvalidRequest(reply, parsed.error);
    }
    const { keys, confirmed = [] } = parsed.data;
    const { eventId } = request.params;
    const event = await eventOf(eventId);
    if (event === undefined) {
      return sendRefusal(
        reply,
        404,
        putBackErrorCodes.eventNotFound,
        "There is no settings change of that number in the Activity Feed.",
      );
    }
    const changes = event.changes ?? [];
    const unknown = keys?.find((key) => !changes.some((c) => c.key === key));
    if (unknown !== undefined) {
      return reply.code(400).send({
        error: apiErrorCodes.invalidRequest,
        problems: [`That change did not record "${unknown}".`],
      } satisfies ApiError);
    }

    // Those that can be put back (FR-215); one asked for by name that
    // cannot is refused with its reason.
    const settings: Setting[] = [];
    const reasons: string[] = [];
    for (const change of changes) {
      if (keys !== undefined && !keys.includes(change.key)) {
        continue;
      }
      const place = putBackPlace(event, change);
      if (typeof place === "string" || !("before" in change)) {
        reasons.push(
          `${change.key}: ${typeof place === "string" ? putBackBlockText[place] : putBackBlockText.hidden}`,
        );
      } else {
        settings.push({ change, place });
      }
    }
    const [first] = settings;
    if (first === undefined || (keys !== undefined && reasons.length > 0)) {
      return sendRefusal(
        reply,
        422,
        putBackErrorCodes.notPossible,
        reasons.length === 0
          ? "That change did not record its values, so it cannot be put back."
          : `This cannot be put back. ${reasons.join("; ")}.`,
      );
    }
    // An event is one page's save, so one request puts back all of it.
    const pageOf = ({ place }: Setting) =>
      JSON.stringify([place.page, place.of]);
    if (settings.some((setting) => pageOf(setting) !== pageOf(first))) {
      return sendRefusal(
        reply,
        422,
        putBackErrorCodes.notPossible,
        "Those settings are on different pages: put them back one at a time.",
      );
    }

    const page = putBackPages[first.place.page];
    const subject = { event, of: first.place.of };
    const read = await ask(request, { method: "GET", url: page.read(subject) });
    if (read.statusCode !== 200 && read.statusCode !== 404) {
      return reply
        .code(read.statusCode)
        .type("application/json")
        .send(read.body);
    }
    const now =
      read.statusCode === 404 ? undefined : page.settings(read.json(), subject);
    if (now === undefined) {
      return sendRefusal(
        reply,
        410,
        putBackErrorCodes.gone,
        "What that setting was of no longer exists.",
      );
    }

    // Changed since (FR-217): the Owner says yes to the value it has now.
    const changedSince: ChangedSince[] = [];
    const returning: Setting[] = [];
    for (const setting of settings) {
      const { key, before, after } = setting.change;
      const current = currentValue(setting.place, now);
      if (sameSetting(current, before)) {
        continue;
      }
      returning.push(setting);
      const yes = confirmed.find((each) => each.key === key);
      if (
        !sameSetting(current, after) &&
        (yes === undefined || !sameSetting(yes.current, current))
      ) {
        changedSince.push({
          key,
          current: current as ChangedSince["current"],
          earlier: before,
        });
      }
    }
    if (changedSince.length > 0) {
      return reply.code(409).send({
        error: putBackErrorCodes.changedSince,
        message: "This has changed since. Confirm to put it back.",
        settings: changedSince,
      } satisfies PutBackConflict);
    }
    if (returning.length > 0) {
      const saved = await puttingBack(Number(eventId), () =>
        ask(
          request,
          page.save(
            now,
            returning.map(({ change, place }) => ({
              field: place.field,
              value: change.before,
            })),
            subject,
          ),
        ),
      );
      if (saved.statusCode >= 400) {
        // What the settings page would say.
        return reply
          .code(saved.statusCode)
          .type("application/json")
          .send(saved.body);
      }
      request.log.info(
        { eventId: Number(eventId), settings: returning.length },
        "A settings change was put back.",
      );
    }
    return {
      putBack: returning.map(({ change }) => change.key),
    } satisfies PutBackResponse;
  };

  // One at a time, so two never read and save the same page across each
  // other.
  let previous: Promise<unknown> = Promise.resolve();
  app.post<{ Params: { readonly eventId: string } }>(
    putBackPath(":eventId"),
    { config: { access: "owner" } },
    async (request, reply) => {
      const answer = previous.then(() => putBack(request, reply));
      previous = answer.catch(() => undefined);
      return answer;
    },
  );
}
