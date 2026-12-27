import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * What passes a Runner's sandbox's call on to the Gateway, on the port every
 * sandbox's call reaches it on (FR-581). It adds nothing and reads nothing:
 * the call carries the Agent's own Gateway key, which the Gateway checks as
 * it checks any other.
 */
export function gatewayPipe(gatewayUrl: string): (stream: Duplex) => void {
  const { hostname, port } = new URL(gatewayUrl);
  const host = hostname.replaceAll(/^\[|\]$/g, "");
  return (stream) => {
    const onward = connect({ host, port: Number(port), allowHalfOpen: true });
    // Either end's failure ends both; the caller sees its connection close.
    pipeline(stream, onward, stream).catch(() => {
      stream.destroy();
      onward.destroy();
    });
  };
}
