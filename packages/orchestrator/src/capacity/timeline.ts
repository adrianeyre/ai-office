import {
  forecastDays,
  periodBounds,
  type CapPeriod,
  type ForecastDelay,
} from "@ai-office/shared";

// How long a set of issues takes (Capacity and forecasts PRD, FR-241),
// played out in plain code: each issue is worked by one Agent from its
// first Stage left to its last, once the issues it depends on are done and
// a sandbox is free. Several issues with one Agent follow each other; with
// two free Agents they run at once. Outside Work Hours no Stage starts, as
// the queue has it, and one that runs finishes. An Agent whose Token Cap is
// used up stops until the cap resets. The Owner is taken to answer at once.

/** One Stage's work on an issue. */
export interface StageLeft {
  readonly ms: number;
  /** The tokens each Agent there uses; `worker` is the issue's own Agent. */
  readonly tokens: readonly {
    readonly agentId: string;
    readonly tokens: number;
  }[];
}

export interface IssueLeft {
  readonly issue: number;
  /** The issues to finish first; those not in the list are done. */
  readonly dependsOn: readonly number[];
  /** The Agents that may work it, the Plan's first. */
  readonly agents: readonly string[];
  /** The Stages still to run, in order; none for a finished issue. */
  readonly stages: readonly StageLeft[];
  /** Its work has begun: it keeps its Agent and its sandbox. */
  readonly underWay: boolean;
  /** A piece of its work runs now, which Work Hours do not stop. */
  readonly running: boolean;
  /** The Owner started it anyway: Work Hours hold none of it (FR-238). */
  readonly anyway: boolean;
}

/** What is left of one Token Cap in its period. */
export interface CapLeft {
  readonly period: CapPeriod;
  readonly cap: number;
  readonly used: number;
}

export interface TimelineSetting {
  readonly at: Date;
  /** How many sandboxes may run at once. */
  readonly sandboxes: number;
  /** When work next starts from a time; undefined when it may then. */
  readonly opening: (at: Date) => Date | undefined;
  /** The Token Caps, by a name each. */
  readonly caps: ReadonlyMap<string, CapLeft>;
  /** The names of the caps an Agent's work on an issue counts against. */
  readonly capsOf: (issue: number, agentId: string) => readonly string[];
}

export interface Timeline {
  readonly ms: number;
  readonly delays: readonly ForecastDelay[];
}

const dayMs = 24 * 60 * 60 * 1000;
/** Less than this is nothing: a millisecond, or a token. */
const nothing = 1e-3;
/** An issue without an Agent to work it takes turns at this one. */
const noAgent = "";

/** An issue as it is played out. */
interface Playing extends IssueLeft {
  worker: string | undefined;
  stage: number;
  /** How much of the Stage is left, from 1 to 0. */
  left: number;
  started: boolean;
}

/**
 * How long until every issue is done; undefined when that is more than
 * `forecastDays`, or never.
 */
export function playOut(
  issues: readonly IssueLeft[],
  setting: TimelineSetting,
): Timeline | undefined {
  const begin = setting.at.getTime();
  const end = begin + forecastDays * dayMs;
  const caps = new Map(
    [...setting.caps].map(([name, cap]) => [name, { ...cap }]),
  );
  const delays = new Set<ForecastDelay>();
  const playing: Playing[] = issues
    .map((issue) => ({
      ...issue,
      stages: issue.stages.filter(({ ms }) => ms > nothing),
      worker: undefined,
      stage: 0,
      left: 1,
      started: issue.running,
    }))
    .filter(({ stages }) => stages.length > 0);
  let waiting = playing.filter(({ underWay }) => !underWay);
  let active: Playing[] = playing.filter(({ underWay }) => underWay);
  for (const issue of active) {
    issue.worker = issue.agents[0] ?? noAgent;
  }

  const begins = (issue: Playing, worker: string): void => {
    issue.worker = worker;
    active.push(issue);
    waiting = waiting.filter((other) => other !== issue);
  };
  const spending = (
    issue: Playing,
  ): { readonly cap: string; readonly perMs: number }[] => {
    const stage = issue.stages[issue.stage];
    return stage === undefined
      ? []
      : stage.tokens.flatMap(({ agentId, tokens }) =>
          tokens <= 0
            ? []
            : setting
                .capsOf(
                  issue.issue,
                  agentId === "worker" ? (issue.worker ?? noAgent) : agentId,
                )
                .map((cap) => ({ cap, perMs: tokens / stage.ms })),
        );
  };
  const usedUp = (name: string): boolean => {
    const cap = caps.get(name);
    return cap !== undefined && cap.cap - cap.used <= nothing;
  };

  let at = begin;
  while (waiting.length > 0 || active.length > 0) {
    if (at >= end) {
      return undefined;
    }
    const opens = setting.opening(new Date(at));
    let held = false as boolean;
    const mayStart = ({ anyway }: Playing): boolean => {
      if (opens === undefined || anyway) {
        return true;
      }
      held = true;
      return false;
    };

    // What may begin: with the Agent the Plan gives it first, then with
    // any free Agent that may work it, as the queue moves waiting work.
    for (const own of [true, false]) {
      for (const issue of [...waiting]) {
        if (
          active.length >= setting.sandboxes ||
          issue.dependsOn.some((other) =>
            playing.some(
              (each) =>
                each.issue === other &&
                (waiting.includes(each) || active.includes(each)),
            ),
          )
        ) {
          continue;
        }
        const agents = issue.agents.length === 0 ? [noAgent] : issue.agents;
        const free = (own ? agents.slice(0, 1) : agents.slice(1)).find(
          (agentId) => !active.some(({ worker }) => worker === agentId),
        );
        if (free !== undefined && mayStart(issue)) {
          begins(issue, free);
        }
      }
    }
    for (const issue of active) {
      if (!issue.started && mayStart(issue)) {
        issue.started = true;
      }
    }

    // What runs, and what a used-up cap stops.
    const running = active.flatMap((issue) => {
      if (!issue.started) {
        return [];
      }
      const spends = spending(issue);
      if (spends.some(({ cap }) => usedUp(cap))) {
        delays.add("token_cap");
        return [];
      }
      return [{ issue, spends, stage: issue.stages[issue.stage] }];
    });
    const rates = new Map<string, number>();
    for (const { cap, perMs } of running.flatMap(({ spends }) => spends)) {
      rates.set(cap, (rates.get(cap) ?? 0) + perMs);
    }
    if (held) {
      delays.add("work_hours");
    }

    // Until the next thing changes: a Stage ends, a cap is used up or
    // resets, or Work Hours open.
    const tomorrow = periodBounds("daily", new Date(at)).to.getTime();
    const next = Math.min(
      caps.size === 0 ? Infinity : tomorrow,
      held && opens !== undefined ? opens.getTime() : Infinity,
      ...running.map(({ issue, stage }) => at + issue.left * (stage?.ms ?? 0)),
      ...[...rates].map(([name, perMs]) => {
        const cap = caps.get(name);
        return cap === undefined ? Infinity : at + (cap.cap - cap.used) / perMs;
      }),
    );
    if (next === Infinity) {
      // Issues that wait for each other: no Plan has them.
      return undefined;
    }
    for (const [name, perMs] of rates) {
      const cap = caps.get(name);
      if (cap !== undefined) {
        cap.used += perMs * (next - at);
      }
    }
    for (const { issue, stage } of running) {
      const ms = stage?.ms ?? 0;
      issue.left -= (next - at) / ms;
      if (issue.left * ms <= nothing) {
        issue.stage += 1;
        issue.left = 1;
        issue.started = false;
      }
    }
    active = active.filter(({ stage, stages }) => stage < stages.length);
    if (next >= tomorrow) {
      const month = periodBounds("monthly", new Date(at)).to.getTime();
      for (const cap of caps.values()) {
        if (cap.period === "daily" || next >= month) {
          cap.used = 0;
        }
      }
    }
    at = next;
  }
  return { ms: Math.round(at - begin), delays: [...delays] };
}
