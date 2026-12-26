// The preview relay's tunnel (docker/preview-relay/relay.ts, ADR 0025):
// where a connection goes from its first line, and that nothing but a
// Preview's own token leads anywhere. The real relay, with real containers,
// is in preview.pen-test.test.ts beside this.
import { randomBytes } from "node:crypto";
import {
  connect,
  createServer,
  type AddressInfo,
  type Server,
  type Socket,
} from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { previewAlias as orchestratorAlias } from "../../packages/orchestrator/src/previews/container.ts";
import { createPreviewTunnel, greetingTarget, previewAlias } from "./relay.ts";
import type { Target } from "../sandbox-relay/relay.ts";

const servers: Server[] = [];
const sockets: Socket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    socket.destroy();
  }
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise((resolve) => server.close(resolve))),
  );
});

const listening = async (server: Server): Promise<number> => {
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  return (server.address() as AddressInfo).port;
};

const token = randomBytes(32).toString("base64url");

/** A tunnel in front of one echoing Preview, and where it was sent. */
async function tunnel(): Promise<{ port: number; asked: Target[] }> {
  const app = await listening(
    createServer((socket) => {
      sockets.push(socket);
      socket.on("error", () => socket.destroy());
      socket.pipe(socket);
    }),
  );
  const asked: Target[] = [];
  const port = await listening(
    createPreviewTunnel({
      connect: (target) => {
        asked.push(target);
        return connect(
          target.host === previewAlias(token, 5173) ? app : 1,
          "127.0.0.1",
        );
      },
      greetingTimeoutMs: 200,
    }),
  );
  return { port, asked };
}

/** What comes back for `chunks`, until it closes or `until` has come. */
const say = (port: number, chunks: string[], until?: string) =>
  new Promise<string>((resolve) => {
    const socket = connect(port, "127.0.0.1");
    sockets.push(socket);
    let answer = "";
    socket.on("data", (chunk: Buffer) => {
      answer += chunk.toString();
      if (answer === until) {
        resolve(answer);
      }
    });
    socket.on("error", () => undefined);
    socket.on("close", () => {
      resolve(answer);
    });
    void (async () => {
      for (const chunk of chunks) {
        socket.write(chunk);
        await new Promise((next) => setTimeout(next, 10));
      }
    })();
  });

describe("the preview relay's tunnel", () => {
  it("passes a connection on to the Preview its token names, whatever its first line's pieces", async () => {
    const { port, asked } = await tunnel();
    expect(await say(port, [`${token} 5173\nhello`], "hello")).toBe("hello");
    expect(
      await say(
        port,
        [token.slice(0, 10), `${token.slice(10)} 51`, "73\nhel", "lo"],
        "hello",
      ),
    ).toBe("hello");
    expect(asked).toEqual([
      { host: previewAlias(token, 5173), port: 5173 },
      { host: previewAlias(token, 5173), port: 5173 },
    ]);
  });

  it("hangs up on anything else, connecting nowhere", async () => {
    const { port, asked } = await tunnel();
    for (const line of [
      "app 3047\n",
      `${token}\n`,
      `${token} 22\n`,
      `${token} 70000\n`,
      `${token} 5173 app\n`,
      `${previewAlias(token, 5173)} 5173\n`,
      "GET / HTTP/1.1\r\n\r\n",
      "x".repeat(500),
      "",
    ]) {
      expect(await say(port, [line]), line).toBe("");
    }
    expect(asked).toEqual([]);
  });

  it("names a container by a hash, so another token or port is another name", async () => {
    const other = randomBytes(32).toString("base64url");
    expect(greetingTarget(`${token} 5173`)?.host).toMatch(
      /^preview-[0-9a-f]{40}$/,
    );
    expect(previewAlias(other, 5173)).not.toBe(previewAlias(token, 5173));
    expect(previewAlias(token, 5174)).not.toBe(previewAlias(token, 5173));
    // AI Office gives the container the name the relay works out.
    expect(orchestratorAlias(token, 5173)).toBe(previewAlias(token, 5173));
    const { port } = await tunnel();
    expect(await say(port, [`${other} 5173\nhello`])).toBe("");
  });
});
