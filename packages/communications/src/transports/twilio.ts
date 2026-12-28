import {
  twilioCredentialsSchema,
  type OutboundMessage,
  type TwilioCredentials,
} from "@ai-office/shared";

import {
  DeliverySkippedError,
  type ConnectionTransport,
  type OutboundDelivery,
  type Sent,
} from "./transport.ts";

// Texts, as a Connection (Texts and calls PRD, FR-720, FR-723): one short
// text with a message's title, its Floor and its link, to the Owner's
// confirmed number. The phone service says who that is, whether the money
// may be spent, and counts it. Calls are placed by that service itself.

/** What the transport asks of the phone service. */
export interface PhoneOutlet {
  /**
   * Sends `body` to the Owner's confirmed number, once the Paid Feature,
   * its limit and the day's number of texts allow it; throws a
   * `DeliverySkippedError` when they do not. A test may place a call
   * instead, as the Owner chose.
   */
  text(
    account: TwilioCredentials,
    delivery: OutboundDelivery,
    body: string,
  ): Promise<Sent>;
}

/** A text's longest title, so that a text stays about as long as one part. */
const titleLength = 100;

/** "AI Office: Deployment failed on web-shop", and its link; no more. */
export function textBody(message: OutboundMessage): string {
  const title =
    message.title.length <= titleLength
      ? message.title
      : `${message.title.slice(0, titleLength - 1)}…`;
  return [
    `AI Office: ${title}${message.floor === null ? "" : ` (${message.floor.name})`}`,
    message.aiOfficeUrl,
  ].join("\n");
}

export function twilioTransport(
  options: { readonly outlet?: PhoneOutlet } = {},
): ConnectionTransport<TwilioCredentials> {
  return {
    credentials: twilioCredentialsSchema,

    describe({ accountSid, from }) {
      return {
        hint: `account ${accountSid.slice(0, 6)}…`,
        settings: { from: from.slice(-3) },
      };
    },

    secrets: ({ authToken }) => [authToken],

    details(settings) {
      return [`Sends from the number ending ${String(settings["from"])}`];
    },

    async send(delivery, { credentials }) {
      if (options.outlet === undefined) {
        throw new DeliverySkippedError("Texts are not set up here.");
      }
      return options.outlet.text(
        credentials,
        delivery,
        textBody(delivery.message),
      );
    },
  };
}
