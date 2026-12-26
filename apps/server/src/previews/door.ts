import {
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
} from "node:http";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";

import {
  previewEntryPath,
  previewHostId,
  type Previews,
} from "@ai-office/orchestrator";

import { proxyHeader } from "../auth/proxy.ts";
import { sessionCookie } from "../auth/sessions.ts";

// The door to Previews (Seeing the change PRD, FR-261, FR-262; ADR 0025).
// A request whose Host is under the preview domain is a Preview's, and is
// answered here, before AI Office's own server sees it: none of its routes,
// sessions or pages exist on those names. It is let through to the Preview
// named only with a session of that Preview's, which the Owner's one-time
// link is exchanged for.
//
// What passes is the app's own traffic and nothing of AI Office's: the
// preview cookie, AI Office's own cookie, the proxy's proof, forwarding
// headers and any address but the Preview's own are taken off. The app sees
// itself asked for at `localhost:<its port>`, which development servers
// accept, and what it answers is put back under its own host name.
//
// And the other way: `fromPreview` tells AI Office's API that a request
// comes from a Preview's page.

/** The cookie holding a Preview's session, on its own host name alone. */
export const previewCookie = "ai_office_preview";

/** Over https, a browser takes it from no other host, and no path. */
const securePreviewCookie = `__Host-${previewCookie}`;

/** Cookies a Preview never sees or sets. */
const reservedCookies = new Set([
  previewCookie,
  securePreviewCookie,
  sessionCookie,
  `__Host-${sessionCookie}`,
]);

export interface PreviewDoor {
  /** Whether a request's Host is a Preview's, or any under its domain. */
  isFor(request: IncomingMessage): boolean;
  /** Answers the request if it is for a Preview's host. */
  handle(request: IncomingMessage, response: ServerResponse): boolean;
  /** The same for an upgrade, such as a WebSocket. */
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean;
  /** Lets go of every upgraded connection, which outlive a server's close. */
  close(): void;
  /** Whether a request to AI Office itself comes from a Preview's page. */
  fromPreview(request: IncomingMessage): boolean;
}

/** `name=value` pairs of a Cookie header. */
const cookiesOf = (header: string | undefined): [string, string][] =>
  (header ?? "").split(";").flatMap((pair) => {
    const at = pair.indexOf("=");
    return at < 1
      ? []
      : [[pair.slice(0, at).trim(), pair.slice(at + 1).trim()]];
  });

/** Headers about one connection, never passed on (RFC 9110, 7.6.1). */
const hopByHop = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const page = (title: string, text: string): string =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font:16px/1.5 system-ui;max-width:36rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.25rem">${title}</h1><p>${text}</p></body></html>`;

const pageHeaders = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

export function createPreviewDoor(options: {
  readonly previews: Pick<Previews, "domain" | "enter" | "visit">;
  /** AI Office's own address. */
  readonly officeUrl: string;
  readonly onError?: (error: unknown) => void;
}): PreviewDoor {
  const { previews, officeUrl } = options;
  const secure = new URL(officeUrl).protocol === "https:";
  const cookieName = secure ? securePreviewCookie : previewCookie;

  const upgraded = new Set<Duplex>();

  /** The Preview's id a request's Host names; undefined for AI Office's. */
  const idOf = (request: IncomingMessage): string | undefined =>
    previewHostId(request.headers.host, previews.domain(), officeUrl);

  const say = (
    response: ServerResponse,
    status: number,
    title: string,
    text: string,
  ): void => {
    response.writeHead(status, pageHeaders);
    response.end(page(title, text));
  };
  const closed = (response: ServerResponse): void => {
    say(
      response,
      403,
      "This Preview is not open",
      "Open it from its pull request in AI Office. A link works once, for a minute, and a Preview stops when it is not used.",
    );
  };

  const visitOf = (id: string, request: IncomingMessage) =>
    previews.visit(
      id,
      // Another Preview could set one for the whole preview domain beside
      // this one's: any that is a session of this Preview's will do.
      cookiesOf(request.headers.cookie).flatMap(([name, value]) =>
        name === cookieName ? [value] : [],
      ),
    );

  /**
   * Whether another site's page, another Preview's included, sent this:
   * only its own pages do, or the Owner following a link to it.
   */
  const foreign = (request: IncomingMessage): boolean => {
    const site = request.headers["sec-fetch-site"];
    if (site === "same-site" || site === "cross-site") {
      return !(
        request.method === "GET" &&
        request.headers["sec-fetch-mode"] === "navigate" &&
        request.headers["sec-fetch-dest"] === "document"
      );
    }
    if (site !== undefined) {
      return false;
    }
    // A browser that says no more than `Origin`: `null` is no page of its.
    const { origin, host } = request.headers;
    return (
      origin !== undefined &&
      (!URL.canParse(origin) || new URL(origin).host !== host?.toLowerCase())
    );
  };

  /** The request's headers as the Preview's app gets them. */
  const passedOn = (
    request: IncomingMessage,
    port: number,
  ): OutgoingHttpHeaders => {
    const local = `http://localhost:${String(port)}`;
    const headers: OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (
        value === undefined ||
        hopByHop.has(name) ||
        name === proxyHeader ||
        name === "forwarded" ||
        name === "via" ||
        name === "x-real-ip" ||
        name.startsWith("x-forwarded-")
      ) {
        continue;
      }
      headers[name] = value;
    }
    headers.host = `localhost:${String(port)}`;
    const cookies = cookiesOf(request.headers.cookie)
      .filter(([name]) => !reservedCookies.has(name))
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
    if (cookies === "") {
      delete headers.cookie;
    } else {
      headers.cookie = cookies;
    }
    // Its own addresses as it knows them; any other, AI Office's say, not
    // at all.
    const own = request.headers.host?.toLowerCase();
    const { origin, referer } = request.headers;
    delete headers.origin;
    delete headers.referer;
    if (origin !== undefined && URL.canParse(origin)) {
      if (new URL(origin).host === own) {
        headers.origin = local;
      }
    }
    if (referer !== undefined && URL.canParse(referer)) {
      const from = new URL(referer);
      if (from.host === own) {
        headers.referer = `${local}${from.pathname}${from.search}`;
      }
    }
    return headers;
  };

  /** An answer's headers as the browser gets them. */
  const sentBack = (
    headers: IncomingHttpHeaders,
    port: number,
  ): OutgoingHttpHeaders => {
    const back: OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(headers)) {
      if (value !== undefined && !hopByHop.has(name)) {
        back[name] = value;
      }
    }
    const { location } = headers;
    if (location !== undefined) {
      back.location = location.replace(
        new RegExp(
          `^https?://(?:localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0):${String(port)}(?=[/?#]|$)`,
          "i",
        ),
        "",
      );
      if (back.location === "") {
        back.location = "/";
      }
    }
    // Its cookies stay on its own host name, and never pass for AI Office's.
    const cookies = (headers["set-cookie"] ?? [])
      .filter(
        (cookie) => !reservedCookies.has(cookie.split("=", 1)[0]?.trim() ?? ""),
      )
      .map((cookie) => cookie.replace(/;\s*domain=[^;]*/gi, ""));
    if (cookies.length > 0) {
      back["set-cookie"] = cookies;
    } else {
      delete back["set-cookie"];
    }
    // It speaks for one short-lived host name only.
    delete back["strict-transport-security"];
    return back;
  };

  const enter = async (
    id: string,
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ): Promise<void> => {
    const token = url.searchParams.get("link") ?? "";
    const session =
      request.method === "GET" && token.length <= 100
        ? await previews.enter(id, token)
        : undefined;
    if (session === undefined) {
      closed(response);
      return;
    }
    response.writeHead(303, {
      ...pageHeaders,
      location: "/",
      // Lax, so the Owner's own way here from AI Office carries it, and
      // another site's page does not.
      "set-cookie": `${cookieName}=${session}; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`,
    });
    response.end();
  };

  const pass = (
    id: string,
    request: IncomingMessage,
    response: ServerResponse,
  ): void => {
    const visit = foreign(request) ? undefined : visitOf(id, request);
    if (visit === undefined) {
      closed(response);
      return;
    }
    // With `createConnection` and no agent, each request has a connection of
    // its own: none is ever reused for another Preview.
    const onward = httpRequest({
      method: request.method,
      path: request.url,
      headers: passedOn(request, visit.port),
      createConnection: () => visit.connect(),
      setHost: false,
    });
    const failed = () => {
      if (response.headersSent) {
        response.destroy();
      } else {
        say(
          response,
          502,
          "This Preview did not answer",
          "Its app may still be starting again. Its state and output are on its pull request in AI Office.",
        );
      }
    };
    onward.on("error", failed);
    onward.on("response", (answer) => {
      response.writeHead(
        answer.statusCode ?? 502,
        answer.statusMessage,
        sentBack(answer.headers, visit.port),
      );
      answer.on("error", () => response.destroy());
      answer.pipe(response);
    });
    response.on("close", () => {
      onward.destroy();
    });
    request.pipe(onward);
  };

  const refuseUpgrade = (socket: Duplex): void => {
    // Not left half open for a client that never closes its end.
    socket.end(
      "HTTP/1.1 403 Forbidden\r\nconnection: close\r\ncontent-length: 0\r\n\r\n",
      () => socket.destroy(),
    );
  };

  /** An answer's head, as raw lines to send on. */
  const rawHead = (
    first: string,
    headers: OutgoingHttpHeaders,
    kept: readonly (readonly [string, string])[],
  ): string =>
    `${[
      first,
      ...[...Object.entries(headers), ...kept].flatMap(([name, value]) =>
        [value ?? []].flat().map((each) => `${name}: ${String(each)}`),
      ),
    ].join("\r\n")}\r\n\r\n`;

  const passUpgrade = (
    id: string,
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void => {
    upgraded.add(socket);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => upgraded.delete(socket));
    const visit = foreign(request) ? undefined : visitOf(id, request);
    if (visit === undefined) {
      refuseUpgrade(socket);
      return;
    }
    const onward = httpRequest({
      method: request.method,
      path: request.url,
      headers: {
        ...passedOn(request, visit.port),
        connection: "Upgrade",
        upgrade: request.headers.upgrade,
      },
      createConnection: () => visit.connect(),
      setHost: false,
    });
    onward.on("error", () => socket.destroy());
    socket.on("close", () => onward.destroy());
    onward.on("response", (answer) => {
      // It would not upgrade: its answer, and no more on this connection.
      socket.write(
        rawHead(
          `HTTP/1.1 ${String(answer.statusCode ?? 502)} ${answer.statusMessage ?? ""}`,
          sentBack(answer.headers, visit.port),
          [["connection", "close"]],
        ),
      );
      answer.on("end", () => socket.end(() => socket.destroy()));
      answer.pipe(socket, { end: false });
    });
    onward.on("upgrade", (answer, app: Socket, appHead: Buffer) => {
      app.on("error", () => app.destroy());
      app.on("close", () => socket.destroy());
      socket.on("close", () => app.destroy());
      // Either end hanging up is the end of it: an upgraded connection left
      // half open would be held for as long as the other end liked.
      app.on("end", () => socket.end(() => socket.destroy()));
      socket.on("end", () => app.end(() => app.destroy()));
      socket.write(
        rawHead(
          "HTTP/1.1 101 Switching Protocols",
          sentBack(answer.headers, visit.port),
          [
            ["connection", "Upgrade"],
            ["upgrade", answer.headers.upgrade ?? "websocket"],
          ],
        ),
      );
      if (appHead.length > 0) {
        socket.write(appHead);
      }
      if (head.length > 0) {
        app.write(head);
      }
      socket.pipe(app, { end: false });
      app.pipe(socket, { end: false });
    });
    onward.end();
  };

  return {
    isFor: (request) => idOf(request) !== undefined,
    handle(request, response) {
      const id = idOf(request);
      if (id === undefined) {
        return false;
      }
      let url: URL | undefined;
      try {
        url = new URL(request.url ?? "/", "http://preview.invalid");
      } catch {
        url = undefined;
      }
      if (id === "" || url === undefined) {
        closed(response);
      } else if (url.pathname === previewEntryPath) {
        void enter(id, request, response, url).catch((error: unknown) => {
          options.onError?.(error);
          response.destroy();
        });
      } else {
        pass(id, request, response);
      }
      return true;
    },
    upgrade(request, socket, head) {
      const id = idOf(request);
      if (id === undefined) {
        return false;
      }
      if (id === "") {
        refuseUpgrade(socket);
      } else {
        passUpgrade(id, request, socket, head);
      }
      return true;
    },
    close() {
      for (const socket of upgraded) {
        socket.destroy();
      }
    },
    fromPreview(request) {
      const domain = previews.domain();
      return [request.headers.origin, request.headers.referer].some(
        (address) =>
          address !== undefined &&
          URL.canParse(address) &&
          previewHostId(new URL(address).host, domain, officeUrl) !== undefined,
      );
    },
  };
}
