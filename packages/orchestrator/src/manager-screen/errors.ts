import type { ManagerScreenErrorCode, StartSummary } from "@ai-office/shared";

/** Why the Manager Screen did nothing; `code` is one of `managerScreenErrorCodes`. */
export class ManagerScreenError extends Error {
  readonly code: ManagerScreenErrorCode;
  /** The summary as it is now, when that is what changed. */
  readonly summary: StartSummary | undefined;

  constructor(
    code: ManagerScreenErrorCode,
    message: string,
    summary?: StartSummary,
  ) {
    super(message);
    this.name = "ManagerScreenError";
    this.code = code;
    this.summary = summary;
  }
}
