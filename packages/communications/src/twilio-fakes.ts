import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

// A fake Twilio for tests: it takes texts and calls as Twilio's API does,
// and plays the part of whoever picks the phone up. It signs what it asks
// AI Office for with its own code, not AI Office's, as Twilio would.

export const fakeTwilioAccount = {
  accountSid: `AC${"0123456789abcdef".repeat(2)}`,
  authToken: "fa4e70cef".repeat(4).slice(0, 32),
  from: "+441632960001",
};
export const fakeOwnerNumber = "+447700900123";

export interface FakeCall {
  readonly sid: string;
  /** What AI Office asked for. */
  readonly asked: Readonly<Record<string, string>>;
  status: string;
  price: string | null;
}

/** One request of Twilio's, as it arrives at AI Office. */
export interface FakeTwilioRequest {
  readonly url: string;
  readonly address: string;
  readonly step: string;
  readonly fields: Record<string, string>;
  readonly signature: string;
}

export interface FakeTwilio {
  readonly url: string;
  readonly texts: {
    readonly sid: string;
    readonly to: string;
    readonly body: string;
    price: string | null;
  }[];
  readonly calls: FakeCall[];
  /** Answers the next request with this instead. */
  failNext(status: number, body?: Record<string, unknown>): void;
  /** Twilio's request to `url` about `call`, signed. */
  request(
    call: FakeCall,
    url: string,
    fields?: Record<string, string>,
  ): FakeTwilioRequest;
  readonly close: () => Promise<void>;
}

/** The signature Twilio puts on a request, as its documentation says. */
export const signedAsTwilio = (
  url: string,
  fields: Readonly<Record<string, string>>,
  authToken: string = fakeTwilioAccount.authToken,
): string => {
  const hmac = createHmac("sha1", authToken);
  hmac.update(url);
  for (const [name, value] of Object.entries(fields).sort(([a], [b]) =>
    a < b ? -1 : 1,
  )) {
    hmac.update(name);
    hmac.update(value);
  }
  return hmac.digest("base64");
};

/** What a call says, in words, as the person on it hears it. */
export const heardOn = (twiml: string): string =>
  [...twiml.matchAll(/<Say[^>]*>([^<]*)<\/Say>/g)]
    .map(([, text = ""]) =>
      text
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, "&"),
    )
    .join(" ");

/** Where the call goes next: its Gather's address; undefined when it ends. */
export const nextOf = (twiml: string): string | undefined =>
  /<Gather[^>]* action="([^"]+)"/.exec(twiml)?.[1]?.replace(/&amp;/g, "&");

export async function serveFakeTwilio(): Promise<FakeTwilio> {
  const texts: FakeTwilio["texts"] = [];
  const calls: FakeCall[] = [];
  let failure:
    | { readonly status: number; readonly body: Record<string, unknown> }
    | undefined;
  let made = 0;
  const sidOf = (prefix: string): string => {
    made += 1;
    return `${prefix}${made.toString(16).padStart(32, "0")}`;
  };
  const right = `Basic ${Buffer.from(
    `${fakeTwilioAccount.accountSid}:${fakeTwilioAccount.authToken}`,
  ).toString("base64")}`;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const answer = (status: number, value: Record<string, unknown>) => {
        response
          .writeHead(status, { "content-type": "application/json" })
          .end(JSON.stringify(value));
      };
      if (request.headers.authorization !== right) {
        answer(401, { code: 20003, message: "Authenticate" });
        return;
      }
      if (failure !== undefined) {
        const { status, body } = failure;
        failure = undefined;
        answer(status, body);
        return;
      }
      const [, kind, sid] =
        /\/(Messages|Calls)(?:\/(\w+))?\.json$/.exec(request.url ?? "") ?? [];
      if (request.method === "GET") {
        const found =
          kind === "Messages"
            ? texts.find((text) => text.sid === sid)
            : calls.find((call) => call.sid === sid);
        answer(found === undefined ? 404 : 200, {
          sid,
          status:
            found !== undefined && "status" in found
              ? found.status
              : "delivered",
          price: found?.price ?? null,
          price_unit: "USD",
        });
        return;
      }
      const form = Object.fromEntries(
        new URLSearchParams(Buffer.concat(chunks).toString("utf8")),
      );
      if (kind === "Messages") {
        const text = {
          sid: sidOf("SM"),
          to: form["To"] ?? "",
          body: form["Body"] ?? "",
          price: null,
        };
        texts.push(text);
        answer(201, { sid: text.sid, status: "queued" });
      } else {
        const call: FakeCall = {
          sid: sidOf("CA"),
          asked: form,
          status: "ringing",
          price: null,
        };
        calls.push(call);
        answer(201, { sid: call.sid, status: "queued" });
      }
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    texts,
    calls,
    failNext(status, body = {}) {
      failure = { status, body };
    },
    request(call, url, fields = {}) {
      const all = {
        AccountSid: fakeTwilioAccount.accountSid,
        CallSid: call.sid,
        CallStatus: call.status,
        From: call.asked["From"] ?? "",
        To: call.asked["To"] ?? "",
        ...fields,
      };
      const [address = "", step = ""] = new URL(url).pathname
        .split("/")
        .slice(-2);
      return {
        url,
        address,
        step,
        fields: all,
        signature: signedAsTwilio(url, all),
      };
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}
