// What the Doctor's checks find, and how it is shown (Doctor PRD, FR-689,
// FR-694, FR-695).

export type CheckStatus = "ok" | "warning" | "problem" | "skipped";

export interface CheckResult {
  /** The same for the same check in every run, for scripts. */
  readonly id: string;
  readonly group: string;
  readonly name: string;
  readonly status: CheckStatus;
  readonly message: string;
  /** What to do: with every Warning and Problem, and no other. */
  readonly fix?: string;
  /** What a Skipped check was waiting for. */
  readonly waitingFor?: string;
}

/** Makes one check's results. */
export const checkOf = (group: string, id: string, name: string) => ({
  ok: (message: string): CheckResult => ({
    id,
    group,
    name,
    status: "ok",
    message,
  }),
  warning: (message: string, fix: string): CheckResult => ({
    id,
    group,
    name,
    status: "warning",
    message,
    fix,
  }),
  problem: (message: string, fix: string): CheckResult => ({
    id,
    group,
    name,
    status: "problem",
    message,
    fix,
  }),
  skipped: (waitingFor: string): CheckResult => ({
    id,
    group,
    name,
    status: "skipped",
    message: `Not checked: waiting for ${waitingFor}.`,
    waitingFor,
  }),
});
export type Check = ReturnType<typeof checkOf>;

/** A name someone chose, such as an AI Account's: one line, no terminal codes. */
export const plain = (text: string): string =>
  text
    .replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .trim()
    .slice(0, 100);

const labels: Readonly<Record<CheckStatus, string>> = {
  ok: "OK",
  warning: "Warning",
  problem: "Problem",
  skipped: "Skipped",
};

const count = (results: readonly CheckResult[], status: CheckStatus): number =>
  results.filter((result) => result.status === status).length;

const numbered = (value: number, one: string, many: string): string =>
  `${String(value)} ${value === 1 ? one : many}`;

export function asText(results: readonly CheckResult[]): string {
  const lines: string[] = [];
  let group = "";
  for (const result of results) {
    if (result.group !== group) {
      group = result.group;
      lines.push(...(lines.length === 0 ? [] : [""]), group);
    }
    lines.push(
      `  ${labels[result.status].padEnd(8)} ${result.name}: ${result.message}`,
      ...(result.fix === undefined ? [] : [`           ${result.fix}`]),
    );
  }
  lines.push(
    "",
    [
      numbered(count(results, "problem"), "Problem", "Problems"),
      numbered(count(results, "warning"), "Warning", "Warnings"),
      `${String(count(results, "skipped"))} Skipped`,
      `${String(count(results, "ok"))} OK`,
    ].join(", "),
  );
  return lines.join("\n");
}

export const asJson = (results: readonly CheckResult[]): string =>
  JSON.stringify({ ok: exitCodeOf(results) === 0, checks: results }, null, 2);

/** 1 when there is a Problem, and 0 otherwise. */
export const exitCodeOf = (results: readonly CheckResult[]): 0 | 1 =>
  results.some(({ status }) => status === "problem") ? 1 : 0;
