import type { TwilioCredentials } from "@ai-office/shared";

import {
  DeliveryError,
  retryAfterMs,
  unreachable,
} from "./transports/transport.ts";

// Twilio's API (Texts and calls PRD, FR-720, FR-737, FR-738): texts and
// calls placed on the Owner's own account, and what each came to. Nothing
// Twilio sends back is repeated in an error, as it may hold a telephone
// number, which AI Office never logs. No recording is ever asked for.

/** Twilio never answered, so it may have been sent, and may cost money. */
export class TwilioSilentError extends DeliveryError {
  constructor(error: unknown) {
    super(unreachable("Twilio", error).message, { cause: error });
    this.name = "TwilioSilentError";
  }
}

/** Whose account it is, and the number it sends from. */
export type TwilioAccount = TwilioCredentials;

/** What came of a text or a call, as Twilio says. */
export interface TwilioOutcome {
  /** Its state in Twilio's own word, such as `delivered` or `no-answer`. */
  readonly status: string;
  /** Its price in US dollars; undefined until Twilio has one. */
  readonly costUsd?: number;
  /** Set when Twilio priced it in another currency. */
  readonly currency?: string;
  readonly cost?: number;
}

/** How a call goes: from an address of AI Office's, or told all at once. */
export type TwilioCallScript =
  | {
      readonly kind: "asks";
      /** Where Twilio fetches each step, and tells how the call ended. */
      readonly url: string;
      readonly statusUrl: string;
    }
  | { readonly kind: "tells"; readonly twiml: string };

export interface TwilioApi {
  text(
    account: TwilioAccount,
    to: string,
    body: string,
  ): Promise<{ readonly sid: string }>;
  call(
    account: TwilioAccount,
    to: string,
    script: TwilioCallScript,
  ): Promise<{ readonly sid: string }>;
  textOutcome(account: TwilioAccount, sid: string): Promise<TwilioOutcome>;
  callOutcome(account: TwilioAccount, sid: string): Promise<TwilioOutcome>;
}

/** The longest call, in seconds (FR-737). */
export const longestCallSeconds = 300;
/** How long it rings: short of most voicemail, which picks up at 25 or so. */
const ringSeconds = 25;

export interface TwilioApiOptions {
  /** Twilio's API; a test's fake Twilio in tests. */
  readonly apiUrl?: string;
  readonly timeoutMs?: number;
}

export function createTwilioApi(options: TwilioApiOptions = {}): TwilioApi {
  const apiUrl = (options.apiUrl ?? "https://api.twilio.com").replace(
    /\/+$/,
    "",
  );
  const timeoutMs = options.timeoutMs ?? 15_000;

  const request = async (
    account: TwilioAccount,
    path: string,
    form?: Record<string, string>,
  ): Promise<Record<string, unknown>> => {
    let response: Response;
    try {
      response = await fetch(
        `${apiUrl}/2010-04-01/Accounts/${account.accountSid}/${path}.json`,
        {
          method: form === undefined ? "GET" : "POST",
          headers: {
            authorization: `Basic ${Buffer.from(
              `${account.accountSid}:${account.authToken}`,
            ).toString("base64")}`,
            "user-agent": "AI-Office",
          },
          ...(form === undefined ? {} : { body: new URLSearchParams(form) }),
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
        },
      );
    } catch (error) {
      throw new TwilioSilentError(error);
    }
    const answer = (await response.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    if (response.ok) {
      return answer;
    }
    const status = String(response.status);
    if (response.status === 401 || response.status === 403) {
      throw new DeliveryError(
        `Twilio refused the account's SID or auth token (${status}).`,
      );
    }
    if (response.status === 429) {
      const wait = retryAfterMs(response.headers.get("retry-after"));
      throw new DeliveryError(
        "Twilio asked AI Office to wait (429).",
        wait === undefined ? {} : { retryAfterMs: wait },
      );
    }
    // Twilio's own number for what was wrong; never its words.
    const code = answer["code"];
    throw new DeliveryError(
      response.status >= 500
        ? `Twilio answered ${status}.`
        : `Twilio refused it (${status}${typeof code === "number" ? `, Twilio's error ${String(code)}` : ""}).`,
    );
  };

  const sidOf = (answer: Record<string, unknown>): { sid: string } => {
    const { sid } = answer;
    if (typeof sid !== "string" || !/^[A-Z]{2}[0-9a-fA-F]{32}$/.test(sid)) {
      throw new DeliveryError("Twilio did not say what it made.");
    }
    return { sid };
  };

  const outcomeOf = (answer: Record<string, unknown>): TwilioOutcome => {
    // A price is negative, as it leaves the account: "-0.00750".
    const price = answer["price"];
    const cost =
      typeof price === "string" && price.trim() !== ""
        ? Math.abs(Number(price))
        : Number.NaN;
    const unit = answer["price_unit"];
    const currency =
      typeof unit === "string" && /^[A-Za-z]{3}$/.test(unit)
        ? unit.toUpperCase()
        : "USD";
    return {
      status:
        typeof answer["status"] === "string"
          ? answer["status"].slice(0, 40)
          : "unknown",
      ...(Number.isFinite(cost)
        ? currency === "USD"
          ? { costUsd: cost }
          : { cost, currency }
        : {}),
    };
  };

  return {
    async text(account, to, body) {
      return sidOf(
        await request(account, "Messages", {
          To: to,
          From: account.from,
          Body: body,
        }),
      );
    },
    async call(account, to, script) {
      return sidOf(
        await request(account, "Calls", {
          To: to,
          From: account.from,
          TimeLimit: String(longestCallSeconds),
          Timeout: String(ringSeconds),
          Record: "false",
          ...(script.kind === "tells"
            ? { Twiml: script.twiml }
            : {
                Url: script.url,
                Method: "POST",
                StatusCallback: script.statusUrl,
                StatusCallbackMethod: "POST",
                StatusCallbackEvent: "completed",
              }),
        }),
      );
    },
    textOutcome: async (account, sid) =>
      outcomeOf(await request(account, `Messages/${sid}`)),
    callOutcome: async (account, sid) =>
      outcomeOf(await request(account, `Calls/${sid}`)),
  };
}
