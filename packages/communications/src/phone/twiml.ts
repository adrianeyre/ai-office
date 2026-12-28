import { createHmac, timingSafeEqual } from "node:crypto";

// What a call says, as Twilio reads it (TwiML), and Twilio's signature on
// what it sends back (Texts and calls PRD, FR-729 to FR-735). Everything
// spoken is escaped, so a question whose text holds call instructions is
// read out and never followed.

/** The voice, and what it listens for. */
const language = "en-GB";

/** Text as XML text: nothing in it can start or end an element. */
const escaped = (text: string): string =>
  text
    // What XML cannot hold at all.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

/** Text as it is read aloud: an address is not spelled out. */
export const spoken = (text: string): string =>
  text
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/[`*_#>~|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const say = (text: string): string =>
  `<Say language="${language}">${escaped(text)}</Say>`;

const response = (...parts: readonly string[]): string =>
  `<?xml version="1.0" encoding="UTF-8"?><Response>${parts.join("")}</Response>`;

/** Says it, and hangs up. */
export const saysAndEnds = (...texts: readonly string[]): string =>
  response(...texts.map(say), "<Hangup/>");

/** Says it twice over, for one who was slow to lift the phone. */
export const tellsTwice = (text: string): string =>
  response(say(text), `<Pause length="1"/>`, say(text), "<Hangup/>");

/** Asks for the PIN, twice, then hangs up. */
export const asksPin = (action: string, text: string): string => {
  const gather = `<Gather input="dtmf" numDigits="6" timeout="8" finishOnKey="" method="POST" action="${escaped(action)}">${say(text)}</Gather>`;
  return response(gather, gather, "<Hangup/>");
};

/** Asks a question and listens; silence is told of too. */
export const listens = (action: string, texts: readonly string[]): string =>
  response(
    `<Gather input="speech" language="${language}" speechTimeout="auto" timeout="8" profanityFilter="false" actionOnEmptyResult="true" method="POST" action="${escaped(action)}">${texts.map(say).join("")}</Gather>`,
    "<Hangup/>",
  );

/** Reads something out and waits for one key. */
export const waitsForKey = (action: string, texts: readonly string[]): string =>
  response(
    `<Gather input="dtmf" numDigits="1" timeout="10" finishOnKey="" actionOnEmptyResult="true" method="POST" action="${escaped(action)}">${texts.map(say).join("")}</Gather>`,
    "<Hangup/>",
  );

/** Twilio's signature: the address and each field, under the auth token. */
export const twilioSignature = (
  authToken: string,
  url: string,
  fields: Readonly<Record<string, string>>,
): string =>
  createHmac("sha1", authToken)
    .update(
      url +
        Object.keys(fields)
          .sort()
          .map((name) => `${name}${fields[name] ?? ""}`)
          .join(""),
      "utf8",
    )
    .digest("base64");

/** Whether Twilio signed it, compared in the same time either way. */
export function isSignedByTwilio(
  authToken: string,
  url: string,
  fields: Readonly<Record<string, string>>,
  signature: string,
): boolean {
  const given = Buffer.from(signature, "utf8");
  const right = Buffer.from(twilioSignature(authToken, url, fields), "utf8");
  return given.length === right.length && timingSafeEqual(given, right);
}
