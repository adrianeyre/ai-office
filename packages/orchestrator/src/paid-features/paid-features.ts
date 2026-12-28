import { randomUUID } from "node:crypto";

import { configChanged, settingChange, type EventBus } from "@ai-office/events";
import {
  dayIn,
  moneyInBoth,
  paidFeatureGroupName,
  paidFeatureGroupOf,
  paidFeatureNames,
  paidFeatures as allFeatures,
  paidFeaturesIn,
  paidFeaturesPath,
  paidFeatureUnitsOf,
  spendPeriodBounds,
  type PaidFeature,
  type PaidFeatureGroup,
  type PaidFeatureLimit,
  type PaidFeatureRequest,
  type PaidFeatures as PaidFeaturesView,
} from "@ai-office/shared";

import type { Notices } from "../notices/notices.ts";
import type {
  PaidFeatureLimitRecord,
  PaidFeatureStore,
  PaidFeatureTotals,
} from "./store.ts";

// Paid Features (their PRD, FR-696 to FR-704): the switch and the monthly
// limit of each optional feature that can cost money, checked just before
// the money is spent rather than in a page.
//
// - **A Model call** a feature makes names it as it is made
//   (`ModelRequest.paidFeature`). The AI Gateway asks `refusal` before it
//   sends the call anywhere, beside the Token Caps and Spend Caps that also
//   apply, and tells `count` what it used before the next one of the same
//   feature goes. So a feature stops within one call of its limit, as an
//   Agent does at its Token Cap.
// - **A text or a call** is `reserve`d at its estimated cost first, and
//   `settle`d once the provider gives the price (FR-701). Reserving is one
//   at a time, so however many are sent at once none passes the limit.
//
// A feature is off until the Owner turns it on, which needs a limit. Turning
// it off keeps its settings, and stops it at its very next check. At 80% and
// at 100% of a limit the Owner gets a Notice, once each a month, which links
// to the Connection of the feature that reached it, if it has one: a Notice
// about a Connection is never sent to it, so no feature spends money to say
// it has none left.

/** Why the Owner's change was refused. */
export class PaidFeatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaidFeatureError";
  }
}

/** Why a feature may not spend now. */
export interface PaidFeatureRefusal {
  readonly reason: "off" | "limit" | "no_price";
  /** What the caller, or the Owner, is told: a sentence. */
  readonly message: string;
}

export interface PaidFeaturesOptions {
  readonly store: PaidFeatureStore;
  readonly notices: Pick<Notices, "raise">;
  readonly events: Pick<EventBus, "publish">;
  /** The Office's time zone, whose months they are. */
  readonly timeZone: () => Promise<string>;
  /** US dollars to one of `currency`; undefined when no rate is known. */
  readonly usdPer: (currency: string) => Promise<number | undefined>;
  /** AI Office's own address, for the Notices' links. */
  readonly publicUrl: string;
  readonly now?: () => Date;
  readonly newId?: () => string;
  readonly onError?: (error: unknown) => void;
}

export interface PaidFeatures {
  view(): Promise<PaidFeaturesView>;
  /** Turns a feature on or off, setting its limit when one is given. */
  set(
    feature: PaidFeature,
    request: PaidFeatureRequest,
  ): Promise<PaidFeaturesView>;
  turnAllOff(): Promise<PaidFeaturesView>;
  /** Why the feature may not spend now; undefined when it may. */
  refusal(feature: PaidFeature): Promise<PaidFeatureRefusal | undefined>;
  /** Whether its switch is on, whatever its limit. */
  isOn(feature: PaidFeature): Promise<boolean>;
  /**
   * Counts `usd`, an estimate, before it is spent: the use's id, or why it
   * may not be. Undefined `usd` is no known price, which is refused.
   */
  reserve(
    feature: PaidFeature,
    usd: number | undefined,
  ): Promise<
    | { readonly ok: true; readonly id: string }
    | { readonly ok: false; readonly refusal: PaidFeatureRefusal }
  >;
  /** Corrects a use to what the provider says it cost. */
  settle(id: string, usd: number): Promise<void>;
  /** Takes back a use that never happened. */
  release(id: string): Promise<void>;
  /** Counts what a Model call used, once it is over. */
  count(
    feature: PaidFeature,
    use: { readonly at: Date; readonly tokens: number; readonly usd: number },
  ): Promise<void>;
  /** How many texts or calls were reserved from `from` until `to`. */
  countBetween(feature: PaidFeature, from: Date, to: Date): Promise<number>;
  /**
   * What a feature still needs before it can be turned on, a sentence each;
   * a feature nobody registers is not built, and is not shown.
   */
  register(
    feature: PaidFeature,
    of: {
      readonly needs?: () => Promise<readonly string[]>;
      /** The path of its Connection, never sent a Notice about its limit. */
      readonly connectionPath?: () => Promise<string | undefined>;
    },
  ): void;
  /** Told each time a feature is turned on or off. */
  onSwitch(listener: (feature: PaidFeature, enabled: boolean) => void): void;
}

/** Uses are kept this long: longer than any month. */
const keptDays = 70;
/** A hair, so a sum of fractions reaches the limit it adds up to. */
const hair = 1e-9;

export function createPaidFeatures(options: PaidFeaturesOptions): PaidFeatures {
  const { store, events } = options;
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? (() => `use-${randomUUID()}`);
  const registered = new Map<
    PaidFeature,
    Parameters<PaidFeatures["register"]>[1]
  >();
  const listeners = new Set<(feature: PaidFeature, enabled: boolean) => void>();

  // Everything that reads a limit and then spends against it, or changes
  // one, happens one at a time.
  let previous: Promise<unknown> = Promise.resolve();
  const serial = <Result>(task: () => Promise<Result>): Promise<Result> => {
    const result = previous.then(task);
    previous = result.catch(() => undefined);
    return result;
  };

  const isOn = async (feature: PaidFeature): Promise<boolean> =>
    (await store.features()).some(
      (each) => each.feature === feature && each.enabled,
    );
  const limitOf = async (
    group: PaidFeatureGroup,
  ): Promise<PaidFeatureLimitRecord | undefined> =>
    (await store.limits()).find((each) => each.group === group);
  const month = async () => {
    const timeZone = await options.timeZone();
    return {
      timeZone,
      name: dayIn(now(), timeZone).slice(0, 7),
      ...spendPeriodBounds("monthly", now(), timeZone),
    };
  };

  /** The share of its limit used: 1 at the limit. */
  const shareOf = (
    limit: PaidFeatureLimitRecord,
    used: PaidFeatureTotals,
  ): number =>
    limit.tokens === null
      ? used.usd / (limit.usd ?? hair)
      : used.tokens / limit.tokens;

  const limitText = (limit: PaidFeatureLimitRecord): string =>
    limit.tokens === null
      ? moneyInBoth(limit.amount ?? 0, limit.currency ?? "USD", limit.usd ?? 0)
      : `${limit.tokens.toLocaleString("en-GB")} tokens`;

  /** Tells the Owner at 80% and at 100%, once each a month (FR-704). */
  const warn = async (group: PaidFeatureGroup): Promise<void> => {
    const limit = await limitOf(group);
    if (limit === undefined) {
      return;
    }
    const { from, to, name } = await month();
    const share = shareOf(
      limit,
      await store.used(paidFeaturesIn(group), from, to),
    );
    const percent = share + hair >= 1 ? 100 : share + hair >= 0.8 ? 80 : 0;
    const told = limit.warnedMonth === name ? limit.warnedPercent : 0;
    if (percent <= told) {
      return;
    }
    // Kept first: told once at most, even if AI Office stops here.
    await store.putLimit(
      { ...limit, warnedMonth: name, warnedPercent: percent },
      now(),
    );
    const whose = paidFeatureGroupName(group);
    const several = paidFeaturesIn(group).length > 1;
    const paths = await Promise.all(
      paidFeaturesIn(group).map(
        async (feature) => await registered.get(feature)?.connectionPath?.(),
      ),
    );
    const connection = paths.find((path) => path !== undefined);
    const at = (path: string) =>
      `${options.publicUrl.replace(/\/+$/, "")}${path}`;
    await options.notices.raise({
      kind: percent === 100 ? "action" : "info",
      title:
        percent === 100
          ? `${whose} ${several ? "have" : "has"} reached the monthly limit of ${limitText(limit)}, and ${several ? "stop" : "stops"} until next month or until you raise it`
          : `${whose} ${several ? "have" : "has"} used 80% of the monthly limit of ${limitText(limit)}`,
      links: [
        { label: "Open Paid Features", url: at(paidFeaturesPath) },
        // Which is how the Notice is never sent there.
        ...(connection === undefined
          ? []
          : [{ label: "Open the Connection", url: at(connection) }]),
      ],
    });
  };
  const warnQuietly = (group: PaidFeatureGroup): Promise<void> =>
    warn(group).catch((error: unknown) => {
      options.onError?.(error);
    });

  const refusal = async (
    feature: PaidFeature,
    more = 0,
  ): Promise<PaidFeatureRefusal | undefined> => {
    const name = paidFeatureNames[feature];
    if (!(await isOn(feature))) {
      return {
        reason: "off",
        message: `${name} is off. Turn it on in General Settings, under Paid Features.`,
      };
    }
    const group = paidFeatureGroupOf(feature);
    const limit = await limitOf(group);
    const { from, to } = await month();
    const used =
      limit === undefined
        ? undefined
        : await store.used(paidFeaturesIn(group), from, to);
    if (
      limit === undefined ||
      used === undefined ||
      shareOf(limit, used) + hair >= 1 ||
      (limit.usd !== null && used.usd + more > limit.usd + hair)
    ) {
      return {
        reason: "limit",
        message: `${paidFeatureGroupName(group)} would pass the monthly limit${limit === undefined ? "" : ` of ${limitText(limit)}`}. Raise it in General Settings, under Paid Features.`,
      };
    }
    return undefined;
  };

  const view = async (): Promise<PaidFeaturesView> => {
    const [features, limits, { from, to, timeZone }] = await Promise.all([
      store.features(),
      store.limits(),
      month(),
    ]);
    const shown = allFeatures.filter((feature) => registered.has(feature));
    return {
      timeZone,
      resetsAt: to.toISOString(),
      features: await Promise.all(
        shown.map(async (feature) => {
          const kept = features.find((each) => each.feature === feature);
          const group = paidFeatureGroupOf(feature);
          const limit = limits.find((each) => each.group === group);
          return {
            feature,
            enabled: kept?.enabled ?? false,
            importedOn: kept?.importedOn ?? false,
            limit:
              limit === undefined
                ? null
                : limit.tokens === null
                  ? {
                      unit: "money" as const,
                      amount: limit.amount ?? 0,
                      currency: limit.currency ?? "USD",
                      usd: limit.usd ?? 0,
                    }
                  : { unit: "tokens" as const, tokens: limit.tokens },
            used: await store.used([feature], from, to),
            usedOfLimit: await store.used(paidFeaturesIn(group), from, to),
            needs: [...((await registered.get(feature)?.needs?.()) ?? [])],
          };
        }),
      ),
    };
  };

  /** A limit as the Owner gave it, as it is kept; refused in another unit. */
  const limitRecord = async (
    group: PaidFeatureGroup,
    limit: PaidFeatureLimit,
    before: PaidFeatureLimitRecord | undefined,
  ): Promise<PaidFeatureLimitRecord> => {
    if (!paidFeatureUnitsOf(group).includes(limit.unit)) {
      throw new PaidFeatureError(
        `${paidFeatureGroupName(group)} ${paidFeaturesIn(group).length > 1 ? "are" : "is"} limited in ${limit.unit === "tokens" ? "money" : "tokens"}.`,
      );
    }
    // A limit raised is told of again as it is reached.
    const warned = { warnedMonth: null, warnedPercent: 0 };
    if (limit.unit === "tokens") {
      return before?.tokens === limit.tokens
        ? before
        : {
            group,
            tokens: limit.tokens,
            amount: null,
            currency: null,
            usd: null,
            ...warned,
          };
    }
    if (before?.amount === limit.amount && before.currency === limit.currency) {
      return before;
    }
    const rate = await options.usdPer(limit.currency);
    if (rate === undefined) {
      throw new PaidFeatureError(
        `There is no exchange rate for ${limit.currency} today. Give the limit in US dollars, or set a rate under Currency.`,
      );
    }
    return {
      group,
      tokens: null,
      amount: limit.amount,
      currency: limit.currency,
      usd: Math.round(limit.amount * rate * 1e8) / 1e8,
      ...warned,
    };
  };

  /** A limit as its `config.changed` event has it. */
  const shownLimit = (limit: PaidFeatureLimitRecord | undefined) =>
    limit === undefined ? null : limitText(limit);

  const switchTo = async (
    feature: PaidFeature,
    enabled: boolean,
  ): Promise<ReturnType<typeof settingChange>[]> => {
    const before = await isOn(feature);
    // Whatever the Owner does with it, what an import had on is answered.
    await store.putFeature({ feature, enabled, importedOn: false }, now());
    return before === enabled
      ? []
      : [settingChange(`paidFeatures.${feature}.enabled`, before, enabled)];
  };
  const tell = (feature: PaidFeature, enabled: boolean) => {
    for (const listener of listeners) {
      try {
        listener(feature, enabled);
      } catch (error) {
        options.onError?.(error);
      }
    }
  };

  return {
    view,

    async set(feature, request) {
      const changed = await serial(async () => {
        const registration = registered.get(feature);
        if (registration === undefined) {
          throw new PaidFeatureError(
            `${paidFeatureNames[feature]} is not available here.`,
          );
        }
        const group = paidFeatureGroupOf(feature);
        const before = await limitOf(group);
        const after =
          request.limit === undefined
            ? before
            : await limitRecord(group, request.limit, before);
        if (request.enabled) {
          if (after === undefined) {
            throw new PaidFeatureError(
              `Give ${paidFeatureGroupName(group)} a monthly limit first.`,
            );
          }
          const needs = (await isOn(feature))
            ? []
            : ((await registration.needs?.()) ?? []);
          if (needs.length > 0) {
            throw new PaidFeatureError(
              `${paidFeatureNames[feature]} cannot be turned on yet. ${needs.join(" ")}`,
            );
          }
        }
        if (after !== undefined && after !== before) {
          await store.putLimit(after, now());
        }
        const wasOn = await isOn(feature);
        const changes = [
          ...(await switchTo(feature, request.enabled)),
          ...(after === before
            ? []
            : [
                settingChange(
                  `paidFeatures.${group}.limit`,
                  shownLimit(before),
                  shownLimit(after),
                ),
              ]),
        ];
        if (changes.length > 0) {
          await events.publish(configChanged({ scope: "office" }, changes));
        }
        if (after !== before) {
          await warnQuietly(group);
        }
        return wasOn !== request.enabled;
      });
      if (changed) {
        tell(feature, request.enabled);
      }
      return view();
    },

    async turnAllOff() {
      const off = await serial(async () => {
        const on = (await store.features()).filter(({ enabled }) => enabled);
        const changes = [];
        for (const { feature } of on) {
          changes.push(...(await switchTo(feature, false)));
        }
        if (changes.length > 0) {
          await events.publish(configChanged({ scope: "office" }, changes));
        }
        return on.map(({ feature }) => feature);
      });
      for (const feature of off) {
        tell(feature, false);
      }
      return view();
    },

    refusal: (feature) => refusal(feature),
    isOn,

    reserve: (feature, usd) =>
      serial(async () => {
        const stopped = await refusal(feature, usd ?? 0);
        if (stopped !== undefined) {
          if (stopped.reason === "limit") {
            await warnQuietly(paidFeatureGroupOf(feature));
          }
          return { ok: false as const, refusal: stopped };
        }
        if (usd === undefined) {
          return {
            ok: false as const,
            refusal: {
              reason: "no_price" as const,
              message: `${paidFeatureNames[feature]} has no known price, so nothing was sent. Give its price first.`,
            },
          };
        }
        const id = newId();
        await store.addUse({
          id,
          feature,
          at: now(),
          tokens: 0,
          usd,
          estimated: true,
        });
        await warnQuietly(paidFeatureGroupOf(feature));
        return { ok: true as const, id };
      }),

    settle: (id, usd) =>
      serial(async () => {
        const feature = await store.settleUse(id, { usd });
        if (feature !== undefined) {
          await warnQuietly(paidFeatureGroupOf(feature));
        }
      }),

    release: (id) => serial(() => store.removeUse(id)),

    count: (feature, { at, tokens, usd }) =>
      serial(async () => {
        await store.addUse({
          id: newId(),
          feature,
          at,
          tokens,
          usd,
          estimated: false,
        });
        await warnQuietly(paidFeatureGroupOf(feature));
        await store.deleteUsesBefore(
          new Date(now().getTime() - keptDays * 24 * 60 * 60 * 1000),
        );
      }),

    countBetween: (feature, from, to) => store.count(feature, from, to),

    register(feature, of) {
      registered.set(feature, of);
    },

    onSwitch(listener) {
      listeners.add(listener);
    },
  };
}
