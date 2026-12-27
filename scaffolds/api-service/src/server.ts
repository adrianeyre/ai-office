import { createServer, type Server } from "node:http";

/** The service, not yet listening. */
export function createService(): Server {
  return createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    const [status, body] =
      request.method === "GET" && pathname === "/health"
        ? [200, { name: "scaffold-title", status: "ok" }]
        : [404, { error: "not_found" }];
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  });
}
