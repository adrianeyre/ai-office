import {
  configChanged,
  settingChange,
  type ConfigChange,
  type EventBus,
} from "@ai-office/events";
import {
  capPeriods,
  capWarningShare,
  defaultTimeZone,
  floorErrorCodes,
  moneyInBoth,
  moneyText,
  raisedSpendCap,
  spendCapActions,
  spendPeriodBounds,
  type CapPeriod,
  type FloorSpendCapsRequest,
  type NoticeAction,
  type OfficeSpendCapsRequest,
  type SpendAmount,
  type SpendCaps,
  type Spent,
} from "@ai-office/shared";

import { FloorError } from "../floors/errors.ts";
import type { FloorStore } from "../floors/store.ts";
import { NoticeOutdatedError, type Notices } from "../notices/notices.ts";
import type { NoticeRecord } from "../notices/store.ts";
import {
  createSpendLedger,
  spendLedgerDays,
  type Spending,
} from "./spend-ledger.ts";
import {
  inCapOrder,
  type SpendCapPause,
  type SpendCapRecord,
  type SpendCapStore,
} from "./spend-store.ts";
import type { CapSubject } from "./token-caps.ts";

// Spend Caps (Capacity and forecasts PRD, FR-244 to FR-249): limits in
// money, a day and a month, on what AI Accounts billed by use cost. The AI
// Gateway asks for the gate before it chooses each request's AI Account,
// and tells what each request cost as it finishes:
// - at 80% of a cap the Owner is warned, once per cap and period;
// - at 100% accounts billed by use serve no more: a subscription serves
//   where one can, and otherwise the request is refused. One action Notice
//   per cap and period offers to raise it, or to let the Agents paused at
//   it carry on once the day or month is over.
// An Agent whose call is refused is paused, as at a Token Cap: its agent
// tool stops there and no new work starts for it. Raising the cap, from the
// Notice or in settings, lets it carry on at once. A cap whose limit
// changes counts as a new one: the Owner may be told of it again.

/** The cap that stops accounts billed by use, for one Floor's work. */
export interface ReachedSpendCap {
  /** The Floor whose cap it is; null for the Office's. */
  readonly floorId: string | null;
  readonly period: CapPeriod;
  readonly limitUsd: number;
  readonly spentUsd: number;
  /** When its period is over. */
  readonly resetsAt: Date;
}

/** Why an AI Account billed by use may not serve (`SpendRefusal`). */
export interface SpendCapRefusal {
  readonly kind: "reached" | "unpriced" | "unread";
  readonly message: string;
}

/** Why Spend Caps were not set: what the Owner should put right. */
export class SpendCapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpendCapError";
  }
}

export interface SpendCapService {
  /**
   * Reads the caps, the pauses and what was spent so far, and starts
   * following changes and resume times. Until they are
   * read, `gate` refuses everything billed by use; read again every sweep
   * if that failed, as it then rejects.
   */
  start(): Promise<void>;
  stop(): void;
  /** Counts what a request billed by use cost, as it finishes. */
  record(spending: Spending): void;
  /**
   * The cap that stops AI Accounts billed by use from serving a Floor's
   * work now, its own or the Office's (with null, only the Office's);
   * undefined while they may. It only looks: nothing is paused or raised.
   */
  reached(floorId: string | null): ReachedSpendCap | undefined;
  /**
   * Asked with the Model an AI Account billed by use would be sent, why it
   * may not be; undefined while no Spend Cap applies to `floorId`'s work.
   */
  gate(
    floorId: string | null,
  ): ((model: string | null) => SpendCapRefusal | undefined) | undefined;
  /** An Agent's call was refused at a Spend Cap: pauses the Agent. */
  refused(subject: CapSubject): Promise<void>;
  /** Whether the Agent is paused at a Spend Cap. */
  isPaused(agentId: string): boolean;
  /** Every Agent paused at a Spend Cap. */
  pausedAgents(): readonly string[];
  /** Every cap, with what was spent against it so far (FR-249). */
  view(): Promise<SpendCaps>;
  /** Sets the Office's caps. Throws a `SpendCapError`. */
  setOffice(request: OfficeSpendCapsRequest): Promise<SpendCaps>;
  /** Sets a Floor's own caps. Throws a `SpendCapError` or `FloorError`. */
  setFloor(floorId: string, request: FloorSpendCapsRequest): Promise<SpendCaps>;
}

export interface SpendCapsOptions {
  readonly store: SpendCapStore;
  readonly floors: Pick<FloorStore, "get">;
  readonly notices: Notices;
  readonly events: EventBus;
  /** What requests billed by use, started since then, cost. */
  readonly spending: (since: Date) => Promise<readonly Spending[]>;
  /** Whether a Model has a known price (FR-247). */
  readonly hasPrice: (model: string | null) => boolean;
  /** The Office's time zone, whose days and months caps count over. */
  readonly timeZone: () => Promise<string>;
  /**
   * The Office's currency, and what one US dollar is worth in it today;
   * undefined while that is not known.
   */
  readonly currency: () => Promise<{
    readonly currency: string;
    readonly rate: number | undefined;
  }>;
  readonly now?: () => Date;
  /** How often to resume Agents whose resume time has come; a minute. */
  readonly sweepMs?: number;
  /** Told when an Agent resumes, so its work can start. */
  readonly onResume?: (agentId: string) => void;
  /** Told of what went wrong outside a request. */
  readonly onError?: (error: unknown) => void;
}

/** Sums of costs can fall short of what they add up to by a hair. */
const hairUsd = 1e-9;

/** A Notice's title, no longer than one may be. */
const titled = (text: string): string =>
  text.length <= 200 ? text : `${text.slice(0, 199)}…`;

const capKey = (floorId: string | null, period: CapPeriod): string =>
  JSON.stringify([floorId, period]);

/** A cap as `config.changed` shows it: in both currencies. */
const shown = (cap: SpendCapRecord | undefined): string | null =>
  cap === undefined
    ? null
    : moneyInBoth(cap.amount, cap.currency, cap.limitUsd);

/** The change of one Spend Cap, as its `config.changed` event has it. */
export const spendCapChange = (
  period: CapPeriod,
  before: SpendCapRecord | undefined,
  after: SpendCapRecord | undefined,
): ConfigChange =>
  settingChange(`spendCaps.${period}`, shown(before), shown(after));

const resumeActions: Record<CapPeriod, NoticeAction> = {
  daily: { id: spendCapActions.resumeTomorrow, label: "Resume tomorrow" },
  monthly: { id: spendCapActions.resumeNextMonth, label: "Resume next month" },
};
const resumeActionIds = [
  spendCapActions.resumeTomorrow,
  spendCapActions.resumeNextMonth,
] as const;

export function createSpendCaps(options: SpendCapsOptions): SpendCapService {
  const { store, floors, notices, events, hasPrice } = options;
  const now = options.now ?? (() => new Date());
  const report = (error: unknown): void => {
    options.onError?.(error);
  };

  const ledger = createSpendLedger();
  const caps = new Map<string, SpendCapRecord>();
  /** Every pause, by Agent: work asks it before it starts. */
  const paused = new Map<string, SpendCapPause>();
  /** Notices whose "Resume …" the Owner took: Agents paused later follow. */
  const resuming = new Set<string>();
  let unpricedModels = false;
  let timeZone: string = defaultTimeZone;

  // Everything that changes a cap or a pause, or tells the Owner, happens
  // one at a time, so nobody is told or paused twice.
  let previous: Promise<unknown> = Promise.resolve();
  const serial = <Result>(task: () => Promise<Result>): Promise<Result> => {
    const result = previous.then(task);
    previous = result.catch(() => undefined);
    return result;
  };

  const readCaps = async (): Promise<void> => {
    const [stored, allowed, zone] = await Promise.all([
      store.caps(),
      store.unpricedModels(),
      options.timeZone(),
    ]);
    caps.clear();
    for (const cap of stored) {
      caps.set(capKey(cap.floorId, cap.period), cap);
    }
    unpricedModels = allowed;
    timeZone = zone;
  };

  let loading: Promise<void> | undefined;
  /** Whether they have been read, so requests can be checked. */
  let loaded = false;
  /** Reads everything once; again next time if that failed. */
  const ready = (): Promise<void> =>
    (loading ??= (async () => {
      const since = new Date(now().getTime() - spendLedgerDays * 86_400_000);
      const [spending, pauses] = await Promise.all([
        options.spending(since),
        store.pauses(),
        readCaps(),
      ]);
      spending.forEach((each) => {
        ledger.add(each);
      });
      for (const pause of pauses) {
        paused.set(pause.agentId, pause);
      }
      loaded = true;
    })().catch((error: unknown) => {
      loading = undefined;
      throw error;
    }));

  // The current day and month, worked out again only once they are over.
  const current = new Map<CapPeriod, { zone: string; from: Date; to: Date }>();
  const boundsOf = (period: CapPeriod): { from: Date; to: Date } => {
    const at = now();
    const known = current.get(period);
    if (known?.zone === timeZone && at >= known.from && at < known.to) {
      return known;
    }
    const bounds = {
      zone: timeZone,
      ...spendPeriodBounds(period, at, timeZone),
    };
    current.set(period, bounds);
    return bounds;
  };

  const spentIn = (period: CapPeriod, floorId: string | null): Spent => {
    const { from, to } = boundsOf(period);
    return ledger.spent(from, to, floorId);
  };
  const spentAt = (cap: SpendCapRecord): Spent =>
    spentIn(cap.period, cap.floorId);
  const isReached = (cap: SpendCapRecord): boolean =>
    spentAt(cap).usd + hairUsd >= cap.limitUsd;

  /** The caps on a Floor's work: its own and the Office's (FR-244). */
  const applying = (floorId: string | null): SpendCapRecord[] =>
    [...caps.values()].filter(
      (cap) => cap.floorId === null || cap.floorId === floorId,
    );

  /**
   * The cap reached that lasts the longest, so resuming once it is over is
   * not into another; the Office's before the Floor's.
   */
  const reachedCap = (floorId: string | null): SpendCapRecord | undefined =>
    applying(floorId)
      .filter(isReached)
      .sort(
        (a, b) =>
          boundsOf(b.period).to.getTime() - boundsOf(a.period).to.getTime() ||
          // The last day of the month: the month's.
          b.period.localeCompare(a.period) ||
          Number(a.floorId !== null) - Number(b.floorId !== null),
      )[0];

  /** Whose cap it is, as the Owner is told: "The Office's daily". */
  const nameOf = async (cap: SpendCapRecord): Promise<string> =>
    `${
      cap.floorId === null
        ? "The Office"
        : ((await floors.get(cap.floorId))?.name ?? cap.floorId)
    }'s ${cap.period}`;

  /** What was spent of a cap, in its own currency at its own rate. */
  const useText = (cap: SpendCapRecord): string =>
    `${moneyText((spentAt(cap).usd * cap.amount) / cap.limitUsd, cap.currency)} of ${moneyText(cap.amount, cap.currency)}`;

  const saveCap = async (cap: SpendCapRecord): Promise<void> => {
    await store.putCap(cap);
    caps.set(capKey(cap.floorId, cap.period), cap);
  };

  const savePause = async (pause: SpendCapPause): Promise<void> => {
    await store.putPause(pause);
    paused.set(pause.agentId, pause);
  };

  /** Takes a cap's old Notice off the board, if it is still there. */
  const closeNotice = async (cap: SpendCapRecord): Promise<void> => {
    if (cap.noticeId !== null) {
      resuming.delete(cap.noticeId);
      // One already closed, or being acted on, is as it should be.
      await notices.dismiss(cap.noticeId).catch(() => undefined);
    }
  };

  /** What the Owner is still to be told of a cap in the current period. */
  const dueFor = (cap: SpendCapRecord): "warning" | "reached" | undefined => {
    const { from } = boundsOf(cap.period);
    const told = (at: Date | null) => at !== null && at >= from;
    if (isReached(cap)) {
      return told(cap.reachedPeriod) ? undefined : "reached";
    }
    return spentAt(cap).usd + hairUsd >= cap.limitUsd * capWarningShare &&
      !told(cap.warnedPeriod) &&
      !told(cap.reachedPeriod)
      ? "warning"
      : undefined;
  };

  /** Tells the Owner of a cap near or reached, once per cap and period. */
  const tell = async (cap: SpendCapRecord): Promise<void> => {
    const due = dueFor(cap);
    if (due === undefined) {
      return;
    }
    const { from } = boundsOf(cap.period);
    const about = cap.floorId === null ? {} : { floorId: cap.floorId };
    if (due === "warning") {
      const share = Math.floor((spentAt(cap).usd / cap.limitUsd) * 100 + 1e-6);
      await notices.raise({
        kind: "action",
        title: titled(
          `Spend Cap warning: ${String(share)}% of ${await nameOf(cap)} Spend Cap is spent (about ${useText(cap)})`,
        ),
        ...about,
      });
      await saveCap({ ...cap, warnedPeriod: from });
      return;
    }
    await closeNotice(cap);
    const notice = await notices.raise({
      kind: "action",
      title: titled(
        `Spend Cap reached: ${await nameOf(cap)} Spend Cap is spent (about ${useText(cap)}). Only subscriptions serve now`,
      ),
      ...about,
      actions: [
        { id: spendCapActions.raiseCap, label: "Raise cap" },
        resumeActions[cap.period],
      ],
    });
    await saveCap({ ...cap, reachedPeriod: from, noticeId: notice.id });
  };

  const isDue = (cap: SpendCapRecord): boolean => dueFor(cap) !== undefined;
  const tellAll = async (): Promise<void> => {
    for (const cap of [...caps.values()].filter(isDue)) {
      await tell(cap);
    }
  };

  /** The cap as it is now, once the Owner has been told it is reached. */
  const told = async (cap: SpendCapRecord): Promise<SpendCapRecord> => {
    await tell(cap);
    return caps.get(capKey(cap.floorId, cap.period)) ?? cap;
  };

  /** When Agents paused at `cap` resume, if the Owner has chosen to. */
  const resumeAtFor = async (cap: SpendCapRecord): Promise<Date | null> => {
    if (cap.noticeId === null || cap.reachedPeriod === null) {
      return null;
    }
    // Taken in this process, or, after a restart, as its Notice says.
    const taken = resuming.has(cap.noticeId)
      ? undefined
      : (await notices.get(cap.noticeId).catch(() => undefined))?.actedOn;
    const chosen =
      resuming.has(cap.noticeId) || resumeActionIds.some((id) => id === taken);
    return chosen
      ? spendPeriodBounds(cap.period, cap.reachedPeriod, timeZone).to
      : null;
  };

  /** Says an Agent is paused at `cap`. */
  const sayPaused = async (
    pause: SpendCapPause,
    cap: SpendCapRecord,
  ): Promise<void> => {
    await events.publish({
      type: "agent.status_changed",
      version: 1,
      floorId: pause.floorId,
      agentId: pause.agentId,
      status: "capped",
      ...(pause.issue === null ? {} : { issue: pause.issue }),
      reason: `Paused at ${cap.floorId === null ? "the Office's" : "the Floor's"} ${cap.period} Spend Cap`,
    });
  };

  /** Holds an Agent at `cap`: one paused now, or moved from another cap. */
  const hold = async (
    subject: Pick<SpendCapPause, "agentId" | "floorId" | "issue" | "pausedAt">,
    reached: SpendCapRecord,
  ): Promise<void> => {
    const pause: SpendCapPause = {
      agentId: subject.agentId,
      floorId: subject.floorId,
      issue: subject.issue,
      pausedAt: subject.pausedAt,
      capFloorId: reached.floorId,
      period: reached.period,
      resumeAt: null,
    };
    // Paused first: from here on no work starts for it.
    await savePause(pause);
    await sayPaused(pause, reached);
    const resumeAt = await resumeAtFor(await told(reached));
    if (resumeAt !== null) {
      await savePause({ ...pause, resumeAt });
    }
  };

  /** Lets a paused Agent carry on, unless another cap stops it. */
  const letGo = async (pause: SpendCapPause): Promise<void> => {
    const other = reachedCap(pause.floorId);
    if (other !== undefined) {
      await hold(pause, other);
      return;
    }
    await store.removePause(pause.agentId);
    paused.delete(pause.agentId);
    await events.publish({
      type: "agent.status_changed",
      version: 1,
      floorId: pause.floorId,
      agentId: pause.agentId,
      status: "idle",
    });
    options.onResume?.(pause.agentId);
  };

  const capOf = (pause: SpendCapPause): SpendCapRecord | undefined =>
    caps.get(capKey(pause.capFloorId, pause.period));

  /** After caps changed: lets go the Agents whose cap is not reached now. */
  const recheck = async (): Promise<void> => {
    for (const pause of [...paused.values()]) {
      const cap = capOf(pause);
      if (cap === undefined || !isReached(cap)) {
        await letGo(pause);
      }
    }
    await tellAll();
  };

  /**
   * Resumes the Agents whose resume time has come; and, once the period is
   * over, those whose Notice the Owner dismissed, as nothing would then ask
   * about them again.
   */
  const sweep = async (): Promise<void> => {
    const at = now();
    for (const pause of [...paused.values()]) {
      if (pause.resumeAt !== null) {
        if (pause.resumeAt <= at) {
          await letGo(pause);
        }
        continue;
      }
      const cap = capOf(pause);
      if (cap === undefined) {
        await letGo(pause);
      } else if (!isReached(cap)) {
        const notice =
          cap.noticeId === null
            ? undefined
            : await notices.get(cap.noticeId).catch(() => undefined);
        if (notice?.dismissedAt !== null) {
          await letGo(pause);
        }
      }
    }
  };

  /** The cap a "Spend Cap reached" Notice is about, as it was then. */
  const capOfNotice = (notice: NoticeRecord): SpendCapRecord => {
    const cap = [...caps.values()].find(
      ({ noticeId }) => noticeId === notice.id,
    );
    if (cap === undefined) {
      throw new NoticeOutdatedError(
        "That Spend Cap has been changed or removed since.",
      );
    }
    return cap;
  };

  const publishChanges = async (
    floorId: string | null,
    changes: readonly ConfigChange[],
  ): Promise<void> => {
    if (changes.length > 0) {
      await events.publish(
        configChanged(
          floorId === null ? { scope: "office" } : { scope: "floor", floorId },
          changes,
        ),
      );
    }
  };

  const unregister = [
    notices.registerAction(spendCapActions.raiseCap, (notice) =>
      serial(async () => {
        const cap = capOfNotice(notice);
        const raised: SpendCapRecord = {
          ...cap,
          ...raisedSpendCap(cap, spentAt(cap).usd),
          warnedPeriod: null,
          reachedPeriod: null,
          noticeId: null,
        };
        await saveCap(raised);
        await publishChanges(cap.floorId, [
          spendCapChange(cap.period, cap, raised),
        ]);
        await recheck();
      }),
    ),
    ...resumeActionIds.map((action) =>
      notices.registerAction(action, (notice) =>
        serial(async () => {
          const cap = capOfNotice(notice);
          resuming.add(notice.id);
          const resumeAt = await resumeAtFor(cap);
          for (const pause of [...paused.values()]) {
            if (
              pause.capFloorId === cap.floorId &&
              pause.period === cap.period
            ) {
              await savePause({ ...pause, resumeAt });
            }
          }
          await sweep();
        }),
      ),
    ),
  ];

  /** What `wanted` is worth in US dollars at today's rate (FR-248). */
  const inUsd = async ({ amount, currency }: SpendAmount): Promise<number> => {
    if (currency === "USD") {
      return amount;
    }
    const office = await options.currency();
    if (office.currency !== currency) {
      throw new SpendCapError(
        `Give the Spend Cap in the Office's currency (${office.currency}).`,
      );
    }
    if (office.rate === undefined) {
      throw new SpendCapError(
        `Today's exchange rate for ${currency} is not known, so the Spend Cap was not set. Give a rate of your own in General Settings, or try again later.`,
      );
    }
    return amount / office.rate;
  };

  const setCaps = async (
    floorId: string | null,
    request: FloorSpendCapsRequest,
    unpriced?: boolean,
  ): Promise<void> => {
    // Worked out in full first, so all of it is set or none is.
    const at = now();
    const next: {
      period: CapPeriod;
      before: SpendCapRecord | undefined;
      after: SpendCapRecord | undefined;
    }[] = [];
    for (const period of capPeriods) {
      const before = caps.get(capKey(floorId, period));
      const wanted = request[period];
      if (
        // Given back as it was: a later rate does not move its limit.
        wanted === null
          ? before === undefined
          : before?.amount === wanted.amount &&
            before.currency === wanted.currency
      ) {
        continue;
      }
      next.push({
        period,
        before,
        after:
          wanted === null
            ? undefined
            : {
                floorId,
                period,
                limitUsd: await inUsd(wanted),
                amount: wanted.amount,
                currency: wanted.currency,
                setAt: at,
                warnedPeriod: null,
                reachedPeriod: null,
                noticeId: null,
              },
      });
    }
    for (const { period, before, after } of next) {
      if (after === undefined) {
        await store.removeCap(floorId, period);
        caps.delete(capKey(floorId, period));
      } else {
        await saveCap(after);
      }
      if (before !== undefined) {
        await closeNotice(before);
      }
    }
    const changes = next.map(({ period, before, after }) =>
      spendCapChange(period, before, after),
    );
    if (unpriced !== undefined && unpriced !== unpricedModels) {
      changes.push(
        settingChange("spendCaps.unpricedModels", unpricedModels, unpriced),
      );
      await store.setUnpricedModels(unpriced, at);
      unpricedModels = unpriced;
    }
    await publishChanges(floorId, changes);
    if (changes.length > 0) {
      await recheck();
    }
  };

  const view = (): SpendCaps => {
    const holding = [...paused.values()];
    return {
      caps: [...caps.values()].sort(inCapOrder).map((cap) => ({
        floorId: cap.floorId,
        period: cap.period,
        amount: cap.amount,
        currency: cap.currency,
        limitUsd: cap.limitUsd,
        setAt: cap.setAt.toISOString(),
        spent: spentAt(cap),
        resetsAt: boundsOf(cap.period).to.toISOString(),
        pausedAgents: holding.filter(
          ({ capFloorId, period }) =>
            capFloorId === cap.floorId && period === cap.period,
        ).length,
      })),
      spent: {
        daily: spentIn("daily", null),
        monthly: spentIn("monthly", null),
      },
      unpricedModels,
      timeZone,
    };
  };

  let timer: NodeJS.Timeout | undefined;
  let unsubscribe: (() => void) | undefined;

  return {
    async start() {
      unsubscribe = events.subscribe(
        ({ event }) => {
          if (event.type === "agent.removed") {
            paused.delete(event.agentId);
          } else if (
            event.type === "config.changed" &&
            event.keys.some(
              (key) =>
                key.startsWith("spendCaps.") || key === "ownerProfile.timeZone",
            )
          ) {
            // Changed elsewhere (a configuration import), or their days are.
            void serial(async () => {
              await ready();
              await readCaps();
              await recheck();
            }).catch(report);
          }
        },
        { types: ["config.changed", "agent.removed"] },
      );
      clearInterval(timer);
      timer = setInterval(() => {
        // Read now, if they could not be at the start.
        void serial(async () => {
          await ready();
          await sweep();
          await tellAll();
        }).catch(report);
      }, options.sweepMs ?? 60_000);
      timer.unref();
      await ready();
      await serial(async () => {
        await sweep();
        await tellAll();
      }).catch(report);
    },

    stop() {
      clearInterval(timer);
      unsubscribe?.();
      for (const off of unregister) {
        off();
      }
    },

    record(spending) {
      ledger.add(spending);
      if ([...caps.values()].some(isDue)) {
        void serial(tellAll).catch(report);
      }
    },

    reached(floorId) {
      const cap = reachedCap(floorId);
      return cap === undefined
        ? undefined
        : {
            floorId: cap.floorId,
            period: cap.period,
            limitUsd: cap.limitUsd,
            spentUsd: spentAt(cap).usd,
            resetsAt: boundsOf(cap.period).to,
          };
    },

    gate(floorId) {
      if (!loaded) {
        // A Spend Cap that cannot be read must not be passed.
        void ready().catch(report);
        return () => ({
          kind: "unread",
          message:
            "The AI Gateway could not check Spend Caps, so it serves nothing billed by use.",
        });
      }
      if (applying(floorId).length === 0) {
        return undefined;
      }
      return (model) => {
        const cap = reachedCap(floorId);
        if (cap !== undefined) {
          return {
            kind: "reached",
            message: `${cap.floorId === null ? "The Office" : "This Floor"} reached its ${cap.period} Spend Cap (${moneyText(cap.amount, cap.currency)}), and no subscription can serve this request now. AI Office refuses requests billed by use until the ${cap.period === "daily" ? "day" : "month"} is over, or the Owner raises the cap.`,
          };
        }
        return unpricedModels || hasPrice(model)
          ? undefined
          : {
              kind: "unpriced",
              message: `${model ?? "This Model"} has no known price, so AI Office cannot count it against the Spend Cap, and refuses it. Add its price under Model prices in AI Settings, or allow Models with no price under Spend Caps.`,
            };
      };
    },

    refused: (subject) =>
      serial(async () => {
        const cap = reachedCap(subject.floorId);
        // Raised meanwhile, or paused by an earlier call.
        if (cap === undefined || paused.has(subject.agentId)) {
          return;
        }
        await hold(
          {
            agentId: subject.agentId,
            floorId: subject.floorId,
            issue: subject.issue ?? null,
            pausedAt: now(),
          },
          cap,
        );
      }),

    isPaused: (agentId) => paused.has(agentId),

    pausedAgents: () => [...paused.keys()],

    async view() {
      await ready();
      return view();
    },

    async setOffice({ unpricedModels: allowed, ...request }) {
      await ready();
      await serial(() => setCaps(null, request, allowed));
      return view();
    },

    async setFloor(floorId, request) {
      await ready();
      if ((await floors.get(floorId)) === undefined) {
        throw new FloorError(
          floorErrorCodes.floorNotFound,
          `There is no Floor "${floorId}".`,
        );
      }
      await serial(() => setCaps(floorId, request));
      return view();
    },
  };
}
