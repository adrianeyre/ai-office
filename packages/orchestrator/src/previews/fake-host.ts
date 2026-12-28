import { createServer, type Server } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";

import {
  spawnProgram,
  type PreviewContainer,
  type PreviewHost,
  type PreviewRun,
} from "./container.ts";

// For tests: runs Previews without Docker. Each "container" is a small HTTP
// server in this process, which answers as the test says, and records what
// it was started with.

export interface FakePreview extends PreviewRun {
  removed: boolean;
  /** Adds to what it has printed. */
  print(text: string): void;
  /** Ends its app by itself, with an exit code. */
  exit(code: number): void;
}

export interface FakePreviewHost extends PreviewHost {
  readonly started: FakePreview[];
  /** How often what an earlier AI Office left was cleared away. */
  readonly sweeps: () => number;
  /** Connections made to any of them, by the Preview's id. */
  readonly connections: string[];
}

export function fakePreviewHost(
  options: {
    /** The app; "<id> at <commit's directory>" unless given. */
    readonly app?: (run: PreviewRun) => Server;
    /** Whether a new one answers; never, for one still starting. */
    readonly answers?: (run: PreviewRun) => boolean;
    /** Runs as each is started, before it is there. */
    readonly onStart?: (run: PreviewRun) => Promise<void>;
  } = {},
): FakePreviewHost {
  const started: FakePreview[] = [];
  const connections: string[] = [];
  let sweeps = 0;
  return {
    started,
    connections,
    sweeps: () => sweeps,
    async start(run) {
      await options.onStart?.(run);
      const server =
        options.app?.(run) ??
        createServer((_request, response) => {
          response.end(`Preview ${run.id}`);
        });
      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", resolve);
      });
      const { port } = server.address() as AddressInfo;
      let output = "";
      let end: (code: number | null) => void = () => undefined;
      const exited = new Promise<number | null>((resolve) => {
        end = resolve;
      });
      const close = () => {
        server.closeAllConnections();
        server.close();
      };
      const preview: FakePreview = {
        ...run,
        removed: false,
        print: (text) => {
          output += text;
        },
        exit: (code) => {
          close();
          end(code);
        },
      };
      started.push(preview);
      const container: PreviewContainer = {
        connect: (): Socket => {
          connections.push(run.id);
          const answers = options.answers?.(run) ?? true;
          // A port nothing listens on, for one that does not answer.
          return connect(answers ? port : 1, "127.0.0.1");
        },
        run: ([file = "", ...args]) => spawnProgram(file, args),
        output: () => output,
        exited,
        remove: () => {
          preview.removed = true;
          close();
          end(null);
          return Promise.resolve();
        },
      };
      return container;
    },
    sweep: () => {
      sweeps += 1;
      return Promise.resolve();
    },
  };
}
