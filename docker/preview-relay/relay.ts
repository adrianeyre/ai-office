// The preview relay: the only way into a Preview, and its only way out
// (Seeing the change PRD, FR-261 to FR-263; ADR 0025). Each Preview's
// container is on an internal network of its own, which nothing joins but
// this relay. It:
// - takes AI Office's connections on its tunnel port (3050) and passes each
//   on, byte for byte, to one Preview's container and port. A connection
//   starts with a line AI Office alone can write: the Preview's routing
//   token, 32 random bytes, and its port. The container's name on its
//   network is a hash of the two (`previewAlias`), so the relay keeps no
//   list, and a Preview, which can reach this port as well, cannot name
//   another without a token it never sees;
// - is the same HTTPS proxy (3128) to the hosts SANDBOX_EGRESS_HOSTS names
//   as the sandbox relay is to a sandbox, under the same name,
//   `sandbox-relay`. It forwards nothing to the AI Gateway: a Preview has
//   no Gateway Key, and no way to the Gateway either.
//
// It uses nothing but Node and the sandbox relay's own file, so compose runs
// it from the Node image as it is: `node preview-relay/relay.ts`.
import { createHash } from "node:crypto";
import { connect, createServer, type Server, type Socket } from "node:net";

import {
  createEgressProxy,
  parseAllowedHosts,
  sandboxRelay,
  type Target,
} from "../sandbox-relay/relay.ts";

/** Where AI Office connects, to reach a Preview. */
export const previewTunnelPort = 3050;

/** The most a connection's first line may hold. */
const maxGreeting = 128;

/** How long a connection may take to say where it goes. */
const greetingTimeoutMs = 10_000;

/**
 * A Preview's container's name on its own network, from its routing token
 * and port: `packages/orchestrator/src/previews/container.ts` gives it the
 * same one.
 */
export const previewAlias = (token: string, port: number): string =>
  `preview-${createHash("sha256")
    .update(`${token}:${String(port)}`)
    .digest("hex")
    .slice(0, 40)}`;

/** The first line's target; undefined for anything else. */
export function greetingTarget(line: string): Target | undefined {
  const match = /^([A-Za-z0-9_-]{43}) (\d{4,5})$/.exec(line);
  if (match?.[1] === undefined || match[2] === undefined) {
    return undefined;
  }
  const port = Number(match[2]);
  return port < 1024 || port > 65_535
    ? undefined
    : { host: previewAlias(match[1], port), port };
}

/** The tunnel: one line naming the Preview, then its bytes both ways. */
export function createPreviewTunnel(
  options: {
    /** Opens the connection to a Preview; TCP unless given. */
    readonly connect?: (target: Target) => Socket;
    readonly greetingTimeoutMs?: number;
  } = {},
): Server {
  const open =
    options.connect ?? ((target: Target) => connect(target.port, target.host));
  return createServer({ allowHalfOpen: true }, (office) => {
    let greeting = Buffer.alloc(0);
    const timer = setTimeout(
      () => office.destroy(),
      options.greetingTimeoutMs ?? greetingTimeoutMs,
    );
    office.on("error", () => office.destroy());
    office.on("close", () => {
      clearTimeout(timer);
    });
    // Whoever hangs up before saying where to go is let go.
    const ended = () => office.destroy();
    office.on("end", ended);
    const onData = (chunk: Buffer) => {
      greeting = Buffer.concat([greeting, chunk]);
      const end = greeting.indexOf(0x0a);
      if (end === -1 ? greeting.length > maxGreeting : end > maxGreeting) {
        office.destroy();
        return;
      }
      if (end === -1) {
        return;
      }
      office.off("data", onData);
      office.off("end", ended);
      office.pause();
      clearTimeout(timer);
      const target = greetingTarget(greeting.subarray(0, end).toString());
      if (target === undefined) {
        office.destroy();
        return;
      }
      const rest = greeting.subarray(end + 1);
      const preview = open(target);
      preview.on("error", () => office.destroy());
      preview.on("close", () => office.destroy());
      office.on("close", () => preview.destroy());
      preview.once("connect", () => {
        if (rest.length > 0) {
          preview.write(rest);
        }
        office.pipe(preview).pipe(office);
      });
    };
    office.on("data", onData);
  });
}

if (import.meta.main) {
  const allowedHosts = parseAllowedHosts(process.env["SANDBOX_EGRESS_HOSTS"]);
  const tunnel = createPreviewTunnel();
  const egress = createEgressProxy({
    allowedHosts,
    log: (entry) => {
      process.stdout.write(`${JSON.stringify(entry)}\n`);
    },
  });
  egress.listen(sandboxRelay.egressPort, "0.0.0.0");
  tunnel.listen(previewTunnelPort, "0.0.0.0", () => {
    console.error(
      `The preview relay passes AI Office's connections on ${String(previewTunnelPort)} to its Previews, and relays HTTPS on ${String(sandboxRelay.egressPort)} to ${allowedHosts.length === 0 ? "no host" : allowedHosts.join(", ")}.`,
    );
  });
  const stop = () => {
    tunnel.close();
    egress.close(() => process.exit(0));
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
