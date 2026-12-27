import { Duplex } from "node:stream";

// The connection between a Runner and AI Office (Remote sandbox runners
// PRD, FR-675, FR-679 to FR-681; ADR 0038): many streams over the one
// connection the Runner opened, which outlive it for as long as the lease
// does.
//
// Either end opens a stream with a header saying what it is for: AI Office
// to start a sandbox, run a command in it or fetch what changed; the Runner
// to carry one connection of a sandbox's to the AI Gateway. Each is an
// ordinary Node duplex, with flow control of its own (`streamWindow`), so a
// slow one holds up no other.
//
// Every frame is numbered, and kept until the other end says it has it.
// When the connection drops and the Runner comes back in time, each end
// says the last frame it had and the other sends the rest again, so a
// command that ran meanwhile loses no line. Whoever counts the other as
// lost destroys its link, which ends every stream with the reason.

/** What a link sends frames over: a WebSocket's binary messages. */
export interface FrameSocket {
  send(frame: Buffer): void;
}

/** Bytes a stream may send before the other end has read them. */
export const streamWindow = 1024 * 1024;
/** The most of a stream one frame carries. */
const maxChunk = 64 * 1024;
/** The most a frame may be: a header holds a command line and more. */
export const maxFrameBytes = 2 * 1024 * 1024;
/** Streams the other end may have open at once. */
const maxStreams = 2048;
/** How many frames may come before they are acknowledged. */
const ackEvery = 16;

/** seq (6 bytes), type (1), stream (4), then what it carries. */
const headBytes = 11;
const frameTypes = {
  open: 1,
  data: 2,
  end: 3,
  reset: 4,
  credit: 5,
  /** Not numbered: how far the other end's frames have arrived. */
  ack: 6,
} as const;

/** What a stream is for: `op` and whatever else it needs. */
export interface StreamHeader {
  readonly op: string;
  readonly [key: string]: unknown;
}

/** One stream of a link. */
export class LinkStream extends Duplex {
  /** Bytes it may still send. */
  private credit = streamWindow;
  private waiting: (() => void) | undefined;
  /** What has arrived and not been read yet, then its end. */
  private readonly arrived: (Buffer | null)[] = [];
  private wanted = false;
  private ended = { here: false, there: false };
  private readonly send: (type: number, payload: Buffer) => void;
  private readonly forget: () => void;

  constructor(
    send: (type: number, payload: Buffer) => void,
    forget: () => void,
  ) {
    super({ allowHalfOpen: true });
    this.send = send;
    this.forget = forget;
  }

  override _read(): void {
    this.wanted = true;
    this.deliver();
  }

  private deliver(): void {
    while (this.wanted) {
      const next = this.arrived.shift();
      if (next === undefined) {
        return;
      }
      if (next !== null) {
        const credit = Buffer.alloc(4);
        credit.writeUInt32BE(next.length);
        this.send(frameTypes.credit, credit);
      }
      this.wanted = this.push(next);
    }
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    done: (error?: Error | null) => void,
  ): void {
    let at = 0;
    const next = (): void => {
      while (at < chunk.length) {
        if (this.destroyed) {
          return;
        }
        if (this.credit === 0) {
          this.waiting = next;
          return;
        }
        const size = Math.min(maxChunk, this.credit, chunk.length - at);
        this.credit -= size;
        this.send(frameTypes.data, chunk.subarray(at, at + size));
        at += size;
      }
      done();
    };
    next();
  }

  override _final(done: (error?: Error | null) => void): void {
    this.send(frameTypes.end, Buffer.alloc(0));
    this.ended.here = true;
    this.over();
    done();
  }

  override _destroy(
    error: Error | null,
    done: (error?: Error | null) => void,
  ): void {
    if (!this.ended.here || !this.ended.there) {
      this.ended = { here: true, there: true };
      this.send(
        frameTypes.reset,
        Buffer.from((error?.message ?? "").slice(0, 2000)),
      );
    }
    this.forget();
    done(error);
  }

  private over(): void {
    if (this.ended.here && this.ended.there) {
      this.forget();
    }
  }

  /** A frame of it from the other end. */
  receive(type: number, payload: Buffer): void {
    if (type === frameTypes.data) {
      const held = this.arrived.reduce(
        (total, each) => total + (each?.length ?? 0),
        0,
      );
      if (held + payload.length > streamWindow || this.ended.there) {
        this.destroy(new Error("The other end sent more than it may."));
        return;
      }
      if (payload.length > 0) {
        this.arrived.push(payload);
      }
      this.deliver();
    } else if (type === frameTypes.end) {
      this.ended.there = true;
      this.arrived.push(null);
      this.deliver();
      this.over();
    } else if (type === frameTypes.credit && payload.length === 4) {
      this.credit = Math.min(
        streamWindow,
        this.credit + payload.readUInt32BE(),
      );
      const waiting = this.waiting;
      this.waiting = undefined;
      waiting?.();
    } else if (type === frameTypes.reset) {
      this.ended = { here: true, there: true };
      const reason = payload.toString();
      this.destroy(
        new Error(reason === "" ? "The other end closed it." : reason),
      );
    }
  }
}

export interface LinkOptions {
  /** Which end this is: each numbers its streams apart. */
  readonly side: "office" | "runner";
  /** A stream the other end opened. */
  readonly onStream: (header: StreamHeader, stream: LinkStream) => void;
}

export interface Link {
  /** The last frame this end has of the other's. */
  readonly received: number;
  /** Opens a stream; throws once the link is destroyed. */
  open(header: StreamHeader): LinkStream;
  /**
   * Goes on over `socket`, sending again what the other end, which has all
   * up to `received`, never had. False when it cannot: it no longer keeps
   * what is missing.
   */
  attach(socket: FrameSocket, received: number): boolean;
  /** The connection dropped: frames wait for the next. */
  detach(socket: FrameSocket): void;
  /** A frame that arrived; throws on one that no honest end sends. */
  take(frame: Buffer): void;
  /** Ends every stream with `error`, and the link. */
  destroy(error: Error): void;
}

export function createLink(options: LinkOptions): Link {
  let socket: FrameSocket | undefined;
  let sent = 0;
  let received = 0;
  let acknowledged = 0;
  let over: Error | undefined;
  /** Frames the other end has not said it has, oldest first. */
  let kept: { readonly seq: number; readonly frame: Buffer }[] = [];
  const streams = new Map<number, LinkStream>();
  let nextStream = options.side === "office" ? 1 : 2;

  const frameOf = (
    seq: number,
    type: number,
    stream: number,
    payload: Buffer,
  ): Buffer => {
    const head = Buffer.alloc(headBytes);
    head.writeUIntBE(seq, 0, 6);
    head.writeUInt8(type, 6);
    head.writeUInt32BE(stream, 7);
    return Buffer.concat([head, payload]);
  };
  const send = (type: number, stream: number, payload: Buffer): void => {
    if (over !== undefined) {
      return;
    }
    sent += 1;
    const frame = frameOf(sent, type, stream, payload);
    kept.push({ seq: sent, frame });
    socket?.send(frame);
  };
  const acknowledge = (): void => {
    acknowledged = received;
    const upTo = Buffer.alloc(6);
    upTo.writeUIntBE(received, 0, 6);
    socket?.send(frameOf(0, frameTypes.ack, 0, upTo));
  };
  const has = (seq: number): void => {
    const first = kept.findIndex((each) => each.seq > seq);
    kept = first === -1 ? [] : kept.slice(first);
  };
  const add = (id: number): LinkStream => {
    const stream = new LinkStream(
      (type, payload) => {
        send(type, id, payload);
      },
      () => {
        streams.delete(id);
      },
    );
    // Told of by whoever uses it; never left to end the process.
    stream.on("error", () => undefined);
    streams.set(id, stream);
    return stream;
  };

  return {
    get received() {
      return received;
    },
    open(header) {
      if (over !== undefined) {
        throw over;
      }
      const payload = Buffer.from(JSON.stringify(header));
      if (payload.length > maxFrameBytes - headBytes) {
        throw new Error("What was asked of the Runner is too long.");
      }
      const id = nextStream;
      nextStream += 2;
      const stream = add(id);
      send(frameTypes.open, id, payload);
      return stream;
    },
    attach(next, upTo) {
      const oldest = kept[0]?.seq ?? sent + 1;
      if (over !== undefined || upTo > sent || upTo < oldest - 1) {
        return false;
      }
      has(upTo);
      socket = next;
      for (const { frame } of kept) {
        next.send(frame);
      }
      return true;
    },
    detach(dropped) {
      if (socket === dropped) {
        socket = undefined;
      }
    },
    take(frame) {
      if (over !== undefined) {
        return;
      }
      if (frame.length < headBytes) {
        throw new Error("A frame was cut short.");
      }
      const seq = frame.readUIntBE(0, 6);
      const type = frame.readUInt8(6);
      const id = frame.readUInt32BE(7);
      const payload = Buffer.from(frame.subarray(headBytes));
      if (type === frameTypes.ack) {
        if (payload.length === 6) {
          has(payload.readUIntBE(0, 6));
        }
        return;
      }
      if (seq <= received) {
        // Sent again, and here already.
        return;
      }
      if (seq !== received + 1) {
        throw new Error("A frame went missing.");
      }
      received = seq;
      if (received - acknowledged >= ackEvery) {
        acknowledge();
      }
      if (type === frameTypes.open) {
        const theirs = options.side === "office" ? 0 : 1;
        if (id % 2 !== theirs || streams.has(id)) {
          throw new Error("A stream was opened under another's number.");
        }
        const stream = add(id);
        if (streams.size > maxStreams) {
          stream.destroy(new Error("Too many streams are open."));
          return;
        }
        let header: unknown;
        try {
          header = JSON.parse(payload.toString());
        } catch {
          header = undefined;
        }
        if (
          typeof header !== "object" ||
          header === null ||
          typeof (header as { op?: unknown }).op !== "string"
        ) {
          stream.destroy(new Error("A stream did not say what it is for."));
          return;
        }
        options.onStream(header as StreamHeader, stream);
        return;
      }
      // One that has ended here may still have frames on their way.
      streams.get(id)?.receive(type, payload);
    },
    destroy(error) {
      if (over !== undefined) {
        return;
      }
      over = error;
      socket = undefined;
      kept = [];
      for (const stream of [...streams.values()]) {
        stream.destroy(error);
      }
      streams.clear();
    },
  };
}
