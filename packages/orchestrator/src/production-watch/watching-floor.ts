import { createEventBus, memoryEventStore } from "@ai-office/events";
import type { Issue } from "@ai-office/github";
import {
  createRedactor,
  type ProductionWatchSettings,
} from "@ai-office/shared";
import { encryptorFromKey } from "@ai-office/shared/crypto";

import {
  deployingFloor,
  type DeployingFloor,
} from "../deployments/deploying-floor.ts";
import { shop } from "../merge-watch/watched-floor.ts";
import { createServiceTokens } from "../service-tokens/service-tokens.ts";
import { createFakeSentry, type FakeSentry } from "./fake-sentry.ts";
import {
  createProductionWatch,
  type ProductionWatch,
  type ProductionWatchOptions,
} from "./production-watch.ts";

// For tests: a Floor that deploys, or does not, with a fake Sentry.

export interface WatchingFloor extends DeployingFloor {
  readonly sentry: FakeSentry;
  readonly production: ProductionWatch;
  /** How long it waited for the rate limit, each time. */
  readonly waits: number[];
  /** AI Office stops and starts again, on the same records. */
  restartWatch(): void;
  watches(settings: Partial<ProductionWatchSettings> | null): Promise<void>;
  /** Five minutes later, it reads. */
  reads(): Promise<void>;
  /** The issues filed, oldest first. */
  filed(): Promise<Issue[]>;
  comments(issue: number): Promise<string[]>;
}

export async function watchingFloor(
  options: Parameters<typeof deployingFloor>[0] & {
    /** Whether the first reading has been made; it has otherwise. */
    readonly baseline?: boolean;
    readonly watch?: Partial<ProductionWatchOptions>;
  } = {},
): Promise<WatchingFloor> {
  const floor = await deployingFloor({ sameClock: true, ...options });
  const sentry = createFakeSentry({ now: () => floor.now() });
  const waits: number[] = [];
  const redactor = createRedactor();
  const tokens = createServiceTokens({
    store: floor.stores.serviceTokens,
    floors: floor.stores.floors,
    encryptor: encryptorFromKey(Buffer.alloc(32, 7)),
    // Its own: a change would have the Floor read at once.
    events: createEventBus({ store: memoryEventStore() }),
    onSecret: (value) => {
      redactor.register(value);
    },
  });
  const make = () =>
    createProductionWatch({
      store: floor.stores.productionWatch,
      floors: floor.stores.floors,
      tokens,
      deployments: floor.stores.deployments,
      github: floor.github,
      events: floor.bus,
      notices: floor.notices,
      fetch: sentry.fetch,
      redactor,
      now: () => {
        floor.pass(1);
        return floor.now();
      },
      wait: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
      onConfirmed: (floorId, issue, errors) =>
        floor.stores.scorecards.setProductionErrors(floorId, issue, errors),
      onError: (error) => {
        floor.errors.push(error);
      },
      ...options.watch,
    });
  let current = make();
  const watching: WatchingFloor = Object.defineProperties(
    {
      sentry,
      waits,
      restartWatch() {
        current = make();
      },
      async watches(settings: Partial<ProductionWatchSettings> | null) {
        await floor.stores.floors.update("web-shop", {
          productionWatch:
            settings === null
              ? null
              : {
                  address: sentry.address,
                  organization: sentry.organization,
                  project: sentry.project,
                  environment: "production",
                  dailyLimit: 5,
                  ...settings,
                },
        });
      },
      async reads() {
        floor.pass(5 * 60_000);
        await current.read("web-shop");
      },
      filed: async () =>
        (
          await floor.fake
            .repository(shop)
            .listIssues({ labels: ["production-error"], state: "all" })
        ).sort((a, b) => a.number - b.number),
      comments: async (issue: number) =>
        (await floor.fake.repository(shop).listComments(issue)).map(
          ({ body }) => body,
        ),
      async close() {
        await current.stop();
        await floor.close();
      },
    },
    {
      ...Object.fromEntries(
        Object.entries(Object.getOwnPropertyDescriptors(floor)).filter(
          ([name]) => name !== "close",
        ),
      ),
      production: { get: () => current, enumerable: true },
    },
  ) as WatchingFloor;
  await watching.watches({});
  await tokens.set("web-shop", "sentry", sentry.token);
  if (options.baseline !== false) {
    await watching.reads();
  }
  return watching;
}
