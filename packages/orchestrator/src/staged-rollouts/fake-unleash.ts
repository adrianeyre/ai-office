import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

// For tests: an Unleash of one project, answering as its Admin API does
// (https://docs.getunleash.io/api/admin-api-overview).

interface FakeStrategy {
  id: string;
  name: string;
  disabled: boolean;
  parameters: Record<string, string>;
  [more: string]: unknown;
}
export interface FakeFlag {
  archived: boolean;
  description: string;
  /** By environment. */
  readonly environments: Record<
    string,
    { enabled: boolean; strategies: FakeStrategy[] }
  >;
}

export interface FakeUnleash {
  readonly address: string;
  readonly token: string;
  readonly project: string;
  readonly fetch: typeof fetch;
  readonly flags: Map<string, FakeFlag>;
  /** Every change asked for: its method, path and body. */
  readonly changes: string[];
  /** Makes a flag, at `percent` in production. */
  add(name: string, percent?: number): FakeFlag;
  /** Somebody sets it by hand. */
  sets(name: string, percent: number): void;
  /** Its percentage in production, as people meet it. */
  percent(name: string): number;
  /** Answers every request, or every change, with this status instead. */
  fails: number | undefined;
  failsChanges: number | undefined;
  /** Makes each change, and then the connection breaks. */
  breaksAfter: boolean;
  /** Told of each request before it is answered. */
  onRequest: (() => void) | undefined;
  listen(port?: number): Promise<string>;
  close(): Promise<void>;
}

export function createFakeUnleash(): FakeUnleash {
  const flags = new Map<string, FakeFlag>();
  let next = 1;
  let server: Server | undefined;
  const strategy = (given: Partial<FakeStrategy>): FakeStrategy => ({
    name: "flexibleRollout",
    disabled: false,
    parameters: {},
    ...given,
    id: `strategy-${String(next++)}`,
  });
  const make = (description: string): FakeFlag => ({
    archived: false,
    description,
    environments: {
      development: { enabled: false, strategies: [] },
      production: { enabled: false, strategies: [] },
    },
  });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const missing = () => json({ name: "NotFoundError" }, 404);

  const answer = (method: string, path: string, body: unknown): Response => {
    if (path === `/api/admin/environments/project/${fake.project}`) {
      return json({
        version: 1,
        environments: [{ name: "development" }, { name: "production" }],
      });
    }
    const features = `/api/admin/projects/${fake.project}/features`;
    if (path === features) {
      if (method === "GET") {
        return json({ version: 2, features: [] });
      }
      const { name, description = "" } = body as {
        name: string;
        description?: string;
      };
      if (flags.has(name)) {
        return json({ name: "NameExistsError" }, 409);
      }
      flags.set(name, make(description));
      return json({ name }, 201);
    }
    if (!path.startsWith(`${features}/`)) {
      return missing();
    }
    const [name = "", , environment, action, id] = path
      .slice(features.length + 1)
      .split("/")
      .map(decodeURIComponent);
    const flag = flags.get(name);
    if (flag === undefined) {
      return missing();
    }
    if (environment === undefined) {
      return json({ name, archived: flag.archived, project: fake.project });
    }
    const place = flag.environments[environment];
    if (place === undefined) {
      return missing();
    }
    if (action === undefined) {
      return json({ name: environment, featureName: name, ...place });
    }
    if (action === "on" || action === "off") {
      place.enabled = action === "on";
      return new Response(null, { status: 200 });
    }
    if (id === undefined) {
      place.strategies.push(strategy(body as Partial<FakeStrategy>));
      return json(place.strategies.at(-1));
    }
    const at = place.strategies.findIndex((each) => each.id === id);
    const before = place.strategies[at];
    if (before === undefined) {
      return missing();
    }
    // It replaces what was there, and one not said to be enabled is not.
    place.strategies[at] = {
      disabled: true,
      parameters: {},
      ...(body as Partial<FakeStrategy>),
      id,
      name: before.name,
    };
    return json(place.strategies[at]);
  };

  const fake: FakeUnleash = {
    address: "https://unleash.example",
    token: "*:*.fake-unleash-admin-token",
    project: "default",
    flags,
    changes: [],
    fails: undefined,
    failsChanges: undefined,
    breaksAfter: false,
    onRequest: undefined,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      fake.onRequest?.();
      const change = request.method !== "GET";
      const text = change ? await request.text() : "";
      if (fake.fails !== undefined) {
        return json({ message: "unleash-own-words" }, fake.fails);
      }
      if (request.headers.get("authorization") !== fake.token) {
        return json({ message: "unleash-own-words" }, 401);
      }
      if (change && fake.failsChanges !== undefined) {
        return json({ message: "unleash-own-words" }, fake.failsChanges);
      }
      if (change) {
        fake.changes.push(
          `${request.method} ${pathname.replace(/^\/api\/admin\/projects\/[^/]+/, "")}${text === "" ? "" : ` ${text}`}`,
        );
      }
      const response = answer(
        request.method,
        pathname,
        text === "" ? undefined : JSON.parse(text),
      );
      if (change && fake.breaksAfter) {
        throw new TypeError("fetch failed");
      }
      return response;
    },
    add(name, percent = 0) {
      const flag = make("");
      flags.set(name, flag);
      fake.sets(name, percent);
      return flag;
    },
    sets(name, percent) {
      const production = flags.get(name)?.environments["production"];
      if (production === undefined) {
        throw new Error(`There is no flag ${name}.`);
      }
      production.enabled = percent > 0;
      if (percent > 0) {
        production.strategies = [
          strategy({ parameters: { rollout: String(percent) } }),
        ];
      }
    },
    percent(name) {
      const production = flags.get(name)?.environments["production"];
      const used = production?.strategies.filter(({ disabled }) => !disabled);
      return production?.enabled === true
        ? Number(used?.[0]?.parameters["rollout"] ?? 100)
        : 0;
    },
    async listen(port = 0) {
      server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          void (async () => {
            const body = Buffer.concat(chunks).toString();
            const answered = await fake.fetch(
              `http://localhost${request.url ?? "/"}`,
              {
                method: request.method ?? "GET",
                headers: {
                  authorization: request.headers.authorization ?? "",
                },
                ...(body === "" ? {} : { body }),
              },
            );
            response.writeHead(answered.status, {
              "content-type": "application/json",
            });
            response.end(await answered.text());
          })();
        });
      });
      await new Promise<void>((resolve) => {
        server?.listen(port, "127.0.0.1", resolve);
      });
      return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    },
    async close() {
      const listening = server;
      server = undefined;
      if (listening !== undefined) {
        listening.closeAllConnections();
        await new Promise((resolve) => listening.close(resolve));
      }
    },
  };
  return fake;
}
