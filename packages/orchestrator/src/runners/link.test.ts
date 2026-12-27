import { text } from "node:stream/consumers";

import { describe, expect, it } from "vitest";

import {
  createLink,
  streamWindow,
  type FrameSocket,
  type Link,
  type LinkStream,
  type StreamHeader,
} from "./link.ts";

/** Two ends joined by a wire that can be cut, losing what is on it. */
function wired(
  onStream: (header: StreamHeader, stream: LinkStream) => void = () =>
    undefined,
) {
  const office = createLink({ side: "office", onStream });
  const runner = createLink({ side: "runner", onStream });
  let cable = 0;
  const join = () => {
    cable += 1;
    const mine = cable;
    const to = (other: Link): FrameSocket => ({
      send: (frame) => {
        setImmediate(() => {
          if (cable === mine) {
            other.take(frame);
          }
        });
      },
    });
    return [
      office.attach(to(runner), runner.received),
      runner.attach(to(office), office.received),
    ];
  };
  return {
    office,
    runner,
    join,
    cut: () => {
      cable += 1;
    },
  };
}

const soon = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("a Runner's link", () => {
  it("carries many streams both ways at once, each with its header", async () => {
    const headers: StreamHeader[] = [];
    const { office, runner, join } = wired((header, stream) => {
      headers.push(header);
      stream.pipe(stream);
    });
    join();
    const said = await Promise.all(
      [office, runner, office].map((end, index) => {
        const stream = end.open({ op: "echo", index });
        stream.end(`hello ${String(index)}`);
        return text(stream);
      }),
    );
    expect(said).toEqual(["hello 0", "hello 1", "hello 2"]);
    expect(headers).toHaveLength(3);
  });

  it("loses and repeats nothing when the connection drops part-way", async () => {
    const { office, join, cut } = wired((_, stream) => {
      stream.pipe(stream);
    });
    join();
    const sent = Array.from(
      { length: 4000 },
      (_, at) => `line ${String(at)}\n`,
    );
    const stream = office.open({ op: "echo" });
    const came = text(stream);
    for (const [at, line] of sent.entries()) {
      stream.write(line);
      if (at % 500 === 250) {
        await soon();
        cut();
        // Written while there is no connection.
        stream.write("");
      }
      if (at % 500 === 300) {
        expect(join()).toEqual([true, true]);
      }
    }
    stream.end();
    expect(await came).toBe(sent.join(""));
  });

  it("sends no more than the other end has room for, until it is read", async () => {
    let theirs: LinkStream | undefined;
    const { office, join } = wired((_, stream) => {
      theirs = stream;
    });
    join();
    const stream = office.open({ op: "slow" });
    let done = false;
    stream.write(Buffer.alloc(streamWindow * 3), () => {
      done = true;
    });
    await soon();
    expect(done).toBe(false);
    expect(theirs?.readableLength ?? 0).toBeLessThanOrEqual(streamWindow);
    let read = 0;
    theirs?.on("data", (chunk: Buffer) => {
      read += chunk.length;
    });
    await expect.poll(() => read).toBe(streamWindow * 3);
    expect(done).toBe(true);
  });

  it("ends every stream with the reason, and opens no more, once destroyed", async () => {
    const { office, join } = wired();
    join();
    const stream = office.open({ op: "work" });
    const failed = new Promise((resolve) => stream.on("error", resolve));
    office.destroy(new Error("The Runner loft was lost."));
    expect(await failed).toMatchObject({
      message: "The Runner loft was lost.",
    });
    expect(() => office.open({ op: "work" })).toThrow("was lost");
    expect(office.attach({ send: () => undefined }, 0)).toBe(false);
  });

  it("refuses frames no honest end sends", () => {
    const frame = (seq: number, type: number, stream: number, body = "") => {
      const head = Buffer.alloc(11);
      head.writeUIntBE(seq, 0, 6);
      head.writeUInt8(type, 6);
      head.writeUInt32BE(stream, 7);
      return Buffer.concat([head, Buffer.from(body)]);
    };
    const office = () =>
      createLink({ side: "office", onStream: () => undefined });
    expect(() => {
      office().take(Buffer.alloc(3));
    }).toThrow("cut short");
    expect(() => {
      office().take(frame(2, 1, 2));
    }).toThrow("went missing");
    // An odd number is one AI Office gives.
    expect(() => {
      office().take(frame(1, 1, 1, '{"op":"gateway"}'));
    }).toThrow("another's number");
    // Data for a stream that is not open is dropped.
    expect(() => {
      office().take(frame(1, 2, 1, "late"));
    }).not.toThrow();
  });
});
