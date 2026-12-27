import type { RolloutOverview } from "@ai-office/shared";

import type { NoticeRecord } from "../notices/store.ts";
import {
  watchingFloor,
  type WatchingFloor,
} from "../production-watch/watching-floor.ts";
import { createEventBus, memoryEventStore } from "@ai-office/events";
import { encryptorFromKey } from "@ai-office/shared/crypto";
import {
  createServiceTokens,
  type ServiceTokens,
} from "../service-tokens/service-tokens.ts";
import { createFakeUnleash, type FakeUnleash } from "./fake-unleash.ts";
import {
  createStagedRollouts,
  type StagedRollouts,
} from "./staged-rollouts.ts";

// For tests: a Floor that Production Watch reads, with a fake Unleash.

export const hourMs = 60 * 60_000;

export interface RollingFloor extends WatchingFloor {
  readonly unleash: FakeUnleash;
  readonly tokens: ServiceTokens;
  /** The one in use: another after `restartRollouts`. */
  readonly rollouts: StagedRollouts;
  restartRollouts(): Promise<void>;
  /** Time goes by, with a reading every five minutes and a look at the end. */
  hours(hours: number): Promise<void>;
  /** `times` errors happen and are read. */
  errorsHappen(times: number): Promise<void>;
  rollout(): Promise<RolloutOverview["rollouts"][number]>;
  suggested(): Promise<NoticeRecord | undefined>;
}

export async function rollingFloor(
  options: Parameters<typeof watchingFloor>[0] = {},
): Promise<RollingFloor> {
  const floor = await watchingFloor({ settings: null, ...options });
  const unleash = createFakeUnleash();
  await floor.stores.floors.update("web-shop", {
    stagedRollouts: {
      address: unleash.address,
      project: unleash.project,
      environment: "production",
    },
  });
  const tokens = createServiceTokens({
    store: floor.stores.serviceTokens,
    floors: floor.stores.floors,
    encryptor: encryptorFromKey(Buffer.alloc(32, 7)),
    // Its own: a change would have the Floor looked at at once.
    events: createEventBus({ store: memoryEventStore() }),
  });
  await tokens.set("web-shop", "unleash", unleash.token);
  const make = () =>
    createStagedRollouts({
      store: floor.stores.rollouts,
      floors: floor.stores.floors,
      tokens,
      errors: floor.stores.productionWatch,
      github: floor.github,
      events: floor.bus,
      notices: floor.notices,
      fetch: unleash.fetch,
      now: () => floor.now(),
      onError: (error) => {
        floor.errors.push(error);
      },
    });
  let current = make();
  const { id } = floor.sentry.add({ count: 1 });
  const read = async () => {
    floor.pass(5 * 60_000);
    await floor.production.read("web-shop");
  };
  await read();
  return Object.defineProperties(
    {
      unleash,
      tokens,
      async restartRollouts() {
        await current.stop();
        current = make();
      },
      async hours(hours: number) {
        for (let passed = 0; passed < hours * 12; passed += 1) {
          await read();
        }
        await current.look("web-shop");
      },
      async errorsHappen(times: number) {
        floor.sentry.happens(id, floor.now(), times);
        await read();
        await current.look("web-shop");
      },
      async rollout() {
        const [first] = (await current.overview("web-shop")).rollouts;
        if (first === undefined) {
          throw new Error("There is no Staged Rollout.");
        }
        return first;
      },
      suggested: async () =>
        (await floor.notices.open({ floorId: "web-shop" })).find(
          ({ actions }) =>
            actions.some(({ id: is }) => is.startsWith("rollout_")),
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
      rollouts: { get: () => current, enumerable: true },
    },
  ) as RollingFloor;
}
