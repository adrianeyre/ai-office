import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";

import type { FastifyInstance, FastifyServerFactory } from "fastify";

import type { PreviewDoor } from "./previews/door.ts";
import type { RunnerDoor } from "./runners/door.ts";

/**
 * Whether a request is the AI Gateway's: `/v1` and everything under it
 * (`/v1/messages`, `/v1/chat/completions`, `/v1/responses`, …). The app's
 * own paths (`/api`, `/health`, the web app's pages) never start so.
 */
export const isGatewayPath = (url: string): boolean =>
  /^\/v1(?:[/?#]|$)/.test(url);

/** What a Preview's page is told when it calls AI Office (FR-262). */
export const fromPreviewBody = {
  error: "from_preview",
  message: "AI Office takes no request from a Preview's pages.",
} as const;

/**
 * One entry point (Q32): a server factory for the app that hands every
 * Gateway path, untouched, to the AI Gateway's own Fastify instance (the
 * one that also listens on GATEWAY_PORT for sandboxes) and everything
 * else to the app.
 *
 * Nothing is proxied or copied: the request and response streams are the
 * Gateway's to read and write, so bodies arrive as the bytes sent and
 * server-sent events stream as they do on the Gateway's own port. None of
 * the app's hooks (sessions, CSRF, access) or content-type parsers ever
 * see a Gateway request; it authenticates by Gateway Key alone. `before`
 * is what each Gateway request gets from the app first, all the same: the
 * app's own requests get it from its `rewriteUrl` and hooks.
 *
 * A request for a Preview's host name goes to the `previews` door before
 * either (ADR 0025), whatever its path: neither the app nor the Gateway
 * answers there. Its page's calls to the Gateway are refused.
 *
 * A Runner's connection (ADR 0039) is taken by the `runners` door.
 */
export function gatewayEntry(
  gateway: Pick<FastifyInstance, "routing"> | undefined,
  before: (request: IncomingMessage, response: ServerResponse) => void = () =>
    undefined,
  previews?: PreviewDoor,
  runners?: RunnerDoor,
): FastifyServerFactory {
  return (handler, options): Server => {
    const server = createServer(
      {
        // Only a Preview's and a Runner's upgrades are taken: any other is
        // answered as an ordinary request.
        shouldUpgradeCallback: (request: IncomingMessage) =>
          previews?.isFor(request) === true || runners?.isFor(request) === true,
      },
      (request: IncomingMessage, response: ServerResponse) => {
        if (previews?.handle(request, response) === true) {
          return;
        }
        if (gateway !== undefined && isGatewayPath(request.url ?? "")) {
          before(request, response);
          if (previews?.fromPreview(request) === true) {
            response.writeHead(403, { "content-type": "application/json" });
            response.end(JSON.stringify(fromPreviewBody));
            return;
          }
          gateway.routing(request, response);
        } else {
          handler(request, response);
        }
      },
    );
    server.on("upgrade", (request, socket, head) => {
      if (previews?.upgrade(request, socket, head) === true) {
        return;
      }
      if (runners?.isFor(request) === true) {
        runners.upgrade(request, socket, head);
      } else {
        socket.destroy();
      }
    });
    // As Fastify sets up its own server (its defaults are in `options`).
    const number = (key: string): number | undefined => {
      const value = options[key];
      return typeof value === "number" ? value : undefined;
    };
    server.keepAliveTimeout = number("keepAliveTimeout") ?? 72_000;
    server.requestTimeout = number("requestTimeout") ?? 0;
    server.setTimeout(number("connectionTimeout") ?? 0);
    const perSocket = number("maxRequestsPerSocket") ?? 0;
    if (perSocket > 0) {
      server.maxRequestsPerSocket = perSocket;
    }
    return server;
  };
}
