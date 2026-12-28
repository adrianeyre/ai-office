import {
  floors as floorTable,
  gatewayRequestBodies,
  gatewayRequests,
  scorecardRecords,
  type Database,
} from "@ai-office/db";
import { bodyContext } from "@ai-office/gateway";
import type { Encryptor } from "@ai-office/shared/crypto";
import { and, eq, exists, inArray, isNotNull, sql } from "drizzle-orm";

// How much of what coders are sent is what commands printed (Brief Output
// PRD, FR-776): from the requests AI Office already keeps, in a transaction
// that can write nothing. It gives figures alone: no output, no name of a
// Floor and no issue.

/** Enough to decide on: this many finished issues, on this many Floors. */
export const enoughIssues = 20;
export const enoughFloors = 2;
/** Brief Output is worth building from this share of coders' input (§3). */
export const worthwhileShare = 0.1;

/** One output of a command in a request, by its call. */
export interface CommandOutput {
  readonly call: string;
  readonly command: string;
  readonly characters: number;
}

export interface RequestContents {
  /** All the text a Model is sent: system, tools and messages. */
  readonly characters: number;
  readonly outputs: readonly CommandOutput[];
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string =>
  typeof value === "string" ? value : "";

/** The characters in every string of `value`, but for a picture's bytes. */
function characters(value: unknown): number {
  if (typeof value === "string") {
    return value.startsWith("data:") ? 0 : value.length;
  }
  if (Array.isArray(value)) {
    return value.reduce<number>((sum, each) => sum + characters(each), 0);
  }
  if (!isObject(value) || value["type"] === "base64") {
    return 0;
  }
  return Object.values(value).reduce<number>(
    (sum, each) => sum + characters(each),
    0,
  );
}

/** The command a tool call runs; undefined when it is not a shell's. */
function commandIn(input: unknown): string | undefined {
  let given = input;
  if (typeof input === "string") {
    try {
      given = JSON.parse(input);
    } catch {
      return undefined;
    }
  }
  if (!isObject(given)) {
    return undefined;
  }
  const command = given["command"] ?? given["cmd"];
  return typeof command === "string"
    ? command
    : Array.isArray(command)
      ? command.map(text).join(" ")
      : undefined;
}

/**
 * What a kept request sent, in the format of whichever endpoint it came to
 * (Claude's Messages, OpenAI's Responses or Chat Completions); undefined
 * when it cannot be read, as when it was too long to keep whole.
 */
export function contentsOf(body: string): RequestContents | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (!isObject(parsed)) {
    return undefined;
  }
  const items = parsed["messages"] ?? parsed["input"];
  if (!Array.isArray(items)) {
    return undefined;
  }
  const commands = new Map<string, string>();
  const outputs: CommandOutput[] = [];
  const called = (id: unknown, input: unknown) => {
    const command = commandIn(input);
    if (command !== undefined) {
      commands.set(text(id), command);
    }
  };
  const answered = (id: unknown, output: unknown) => {
    const call = text(id);
    const command = commands.get(call);
    if (command !== undefined) {
      outputs.push({ call, command, characters: characters(output) });
    }
  };
  for (const item of items as unknown[]) {
    if (!isObject(item)) {
      continue;
    }
    // OpenAI's Responses: calls and outputs are items of their own.
    if (item["type"] === "function_call") {
      called(item["call_id"], item["arguments"]);
    } else if (item["type"] === "local_shell_call") {
      called(item["call_id"], item["action"]);
    } else if (
      item["type"] === "function_call_output" ||
      item["type"] === "local_shell_call_output"
    ) {
      answered(item["call_id"], item["output"]);
    }
    // Chat Completions: calls are the assistant's, outputs a `tool` turn.
    if (Array.isArray(item["tool_calls"])) {
      for (const call of item["tool_calls"] as unknown[]) {
        if (isObject(call) && isObject(call["function"])) {
          called(call["id"], call["function"]["arguments"]);
        }
      }
    }
    if (item["role"] === "tool") {
      answered(item["tool_call_id"], item["content"]);
    }
    // Claude's Messages: both are blocks.
    if (Array.isArray(item["content"])) {
      for (const block of item["content"] as unknown[]) {
        if (!isObject(block)) {
          continue;
        }
        if (block["type"] === "tool_use") {
          called(block["id"], block["input"]);
        } else if (block["type"] === "tool_result") {
          answered(block["tool_use_id"], block["content"]);
        }
      }
    }
  }
  return {
    characters: characters([
      parsed["system"],
      parsed["instructions"],
      parsed["tools"],
      items,
    ]),
    outputs,
  };
}

/**
 * Whether `command` runs one of the Floor's own: its setup or test command,
 * or a part of either, such as `pnpm lint` of `pnpm lint && pnpm test`.
 */
export function isFloorCommand(
  command: string,
  own: { readonly setupCommand: string; readonly testCommand: string },
): boolean {
  return [own.setupCommand, own.testCommand]
    .flatMap((each) => each.split(/&&|\|\||[;\n]/))
    .map((part) => part.trim())
    .filter((part) => part !== "" && !/^(?:cd|set|export)\b/.test(part))
    .some((part) => {
      const at = command.indexOf(part);
      return (
        at !== -1 &&
        !/[\w./-]/.test(command[at - 1] ?? " ") &&
        !/[\w:./-]/.test(command[at + part.length] ?? " ")
      );
    });
}

export interface Measured {
  /** Finished issues with coders' requests, and those that were measured. */
  readonly issues: number;
  readonly measuredIssues: number;
  /** How many of them each Floor has, most first. */
  readonly byFloor: readonly number[];
  /** Coders' requests on them, and those whose contents could be read. */
  readonly requests: number;
  readonly measuredRequests: number;
  /** Of the rest: too long to have been kept whole, or not kept at all. */
  readonly cutRequests: number;
  readonly unkeptRequests: number;
  /** Input tokens, those read from the prompt cache among them. */
  readonly inputTokens: number;
  readonly measuredTokens: number;
  readonly cachedTokens: number;
  /** About how many of the measured were commands' output, and the Floor's. */
  readonly outputTokens: number;
  readonly floorOutputTokens: number;
  /** Outputs, and how often they were sent in all. */
  readonly outputs: number;
  readonly outputSends: number;
  readonly floorOutputs: number;
  readonly floorOutputSends: number;
}

/** Measures every finished issue whose coders' requests are still kept. */
export async function measureCommandOutput(
  db: Database,
  encryptor: Pick<Encryptor, "decrypt">,
): Promise<Measured> {
  return db.transaction(
    async (tx) => {
      const own = new Map(
        (
          await tx
            .select({
              id: floorTable.id,
              setupCommand: floorTable.setupCommand,
              testCommand: floorTable.testCommand,
            })
            .from(floorTable)
        ).map((floor) => [floor.id, floor]),
      );
      const requests = await tx
        .select({
          id: gatewayRequests.id,
          floorId: gatewayRequests.floorId,
          issue: gatewayRequests.issue,
          session: gatewayRequests.session,
          tokens: sql<number>`(coalesce(${gatewayRequests.inputTokens}, 0)::bigint + coalesce(${gatewayRequests.cacheReadInputTokens}, 0) + coalesce(${gatewayRequests.cacheCreationInputTokens}, 0))::float8`,
          cached: sql<number>`coalesce(${gatewayRequests.cacheReadInputTokens}, 0)::float8`,
          truncated: gatewayRequestBodies.truncated,
        })
        .from(gatewayRequests)
        .leftJoin(
          gatewayRequestBodies,
          eq(gatewayRequestBodies.requestId, gatewayRequests.id),
        )
        .where(
          and(
            // Not a join: a coder has a row for each Model that served it.
            exists(
              tx
                .select({ one: sql`1` })
                .from(scorecardRecords)
                .where(
                  and(
                    eq(scorecardRecords.floorId, gatewayRequests.floorId),
                    eq(scorecardRecords.issue, gatewayRequests.issue),
                    eq(scorecardRecords.agentId, gatewayRequests.agentId),
                    eq(scorecardRecords.role, "coder"),
                    eq(scorecardRecords.outcome, "merged"),
                  ),
                ),
            ),
            eq(gatewayRequests.keepAlive, false),
            inArray(gatewayRequests.endpoint, [
              "messages",
              "responses",
              "chat_completions",
            ]),
            isNotNull(gatewayRequests.inputTokens),
          ),
        )
        .orderBy(gatewayRequests.id);

      const issues = new Set<string>();
      const measuredIssues = new Map<string, string>();
      const sends = new Map<string, { count: number; floor: boolean }>();
      const sum = {
        requests: 0,
        measuredRequests: 0,
        cutRequests: 0,
        unkeptRequests: 0,
        inputTokens: 0,
        measuredTokens: 0,
        cachedTokens: 0,
        outputTokens: 0,
        floorOutputTokens: 0,
      };
      for (const request of requests) {
        const floorId = request.floorId ?? "";
        const issue = `${floorId}#${String(request.issue)}`;
        issues.add(issue);
        sum.requests += 1;
        sum.inputTokens += request.tokens;
        if (request.truncated === null) {
          sum.unkeptRequests += 1;
          continue;
        }
        // One at a time: each may be a megabyte.
        const [body] = await tx
          .select({ sealed: gatewayRequestBodies.requestBody })
          .from(gatewayRequestBodies)
          .where(eq(gatewayRequestBodies.requestId, request.id));
        const contents =
          body === undefined
            ? undefined
            : contentsOf(
                encryptor.decrypt(
                  body.sealed,
                  bodyContext(request.id, "request"),
                ),
              );
        if (contents === undefined || contents.characters === 0) {
          sum.cutRequests += 1;
          continue;
        }
        measuredIssues.set(issue, floorId);
        sum.measuredRequests += 1;
        sum.measuredTokens += request.tokens;
        sum.cachedTokens += request.cached;
        const perCharacter = request.tokens / contents.characters;
        for (const output of contents.outputs) {
          const commands = own.get(floorId);
          const floor =
            commands !== undefined && isFloorCommand(output.command, commands);
          const tokens = output.characters * perCharacter;
          sum.outputTokens += tokens;
          sum.floorOutputTokens += floor ? tokens : 0;
          const call = `${issue}\n${request.session ?? ""}\n${output.call}`;
          const sent = sends.get(call) ?? { count: 0, floor };
          sent.count += 1;
          sends.set(call, sent);
        }
      }
      const all = [...sends.values()];
      const ofFloor = all.filter(({ floor }) => floor);
      const total = (each: readonly { readonly count: number }[]) =>
        each.reduce((so, { count }) => so + count, 0);
      const byFloor = new Map<string, number>();
      for (const floorId of measuredIssues.values()) {
        byFloor.set(floorId, (byFloor.get(floorId) ?? 0) + 1);
      }
      return {
        ...sum,
        issues: issues.size,
        measuredIssues: measuredIssues.size,
        byFloor: [...byFloor.values()].sort((a, b) => b - a),
        outputs: all.length,
        outputSends: total(all),
        floorOutputs: ofFloor.length,
        floorOutputSends: total(ofFloor),
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

const number = (value: number): string =>
  Math.round(value).toLocaleString("en-GB");
const counted = (count: number, one: string, more = `${one}s`): string =>
  `${number(count)} ${count === 1 ? one : more}`;
const share = (part: number, whole: number): string =>
  whole === 0 ? "none" : `${((part / whole) * 100).toFixed(1)}%`;
/** How often each was sent after the first time, on average. */
const again = (sends: number, outputs: number): string =>
  outputs === 0
    ? "none was sent"
    : `each was sent again ${((sends - outputs) / outputs).toFixed(1)} times on average (${counted(outputs, "output")})`;

/** The figures in words, fit to post: they name no Floor, issue or output. */
export function report(measured: Measured): string {
  const {
    issues,
    measuredIssues,
    byFloor,
    requests,
    measuredRequests,
    measuredTokens,
    inputTokens,
  } = measured;
  const enough =
    measuredIssues >= enoughIssues && byFloor.length >= enoughFloors;
  const unmeasured = [
    ...(measured.unkeptRequests === 0
      ? []
      : [
          `- ${counted(measured.unkeptRequests, "request")} whose contents were not kept: request body storage was off, or they were deleted since.`,
        ]),
    ...(measured.cutRequests === 0
      ? []
      : [
          `- ${counted(measured.cutRequests, "request")} whose contents could not be read, as when they are over 1 MB and so not kept whole. These are the longest, so the shares above may be too low.`,
        ]),
    ...(issues === measuredIssues
      ? []
      : [
          `- ${counted(issues - measuredIssues, "finished issue")} with no request that could be read.`,
        ]),
    "- Finished issues whose requests' records have all been deleted: AI Office cannot count them.",
    "- Tokens for each part of a request: AI Providers give one figure for the whole, which is shared out here by characters.",
    "- A Floor's commands as they were at the time: those it has now are looked for.",
  ];
  if (measuredRequests === 0) {
    return [
      "Nothing could be measured.",
      "",
      requests === 0
        ? "No finished issue has a coder's request that is still kept."
        : `${counted(issues, "finished issue")} ${issues === 1 ? "has" : "have"} ${counted(requests, "request")} by coders, and the contents of none can be read.`,
      "Turn on request body storage in AI Settings, let coders finish some issues, and run this again.",
    ].join("\n");
  }
  const floorShare = measured.floorOutputTokens / measuredTokens;
  return [
    `Covers ${counted(measuredIssues, "finished issue")} on ${counted(byFloor.length, "Floor")} (${byFloor.map(number).join(", ")}): ${
      enough
        ? `at least ${String(enoughIssues)} on at least ${String(enoughFloors)}`
        : `fewer than ${String(enoughIssues)} on ${String(enoughFloors)}, but all there are`
    }.`,
    `Read ${number(measuredRequests)} of coders' ${counted(requests, "request")} on them, with ${share(measuredTokens, inputTokens)} of their ${number(inputTokens)} input tokens.`,
    "",
    `Of the ${number(measuredTokens)} input tokens read (${share(measured.cachedTokens, measuredTokens)} from the prompt cache, which costs less):`,
    `- Command output: ${share(measured.outputTokens, measuredTokens)}, and ${again(measured.outputSends, measured.outputs)}.`,
    `- The Floors' own commands: ${share(measured.floorOutputTokens, measuredTokens)}, which is ${share(measured.floorOutputTokens, measured.outputTokens)} of all command output, and ${again(measured.floorOutputSends, measured.floorOutputs)}.`,
    "",
    `The Floors' own commands are ${floorShare >= worthwhileShare ? "at least" : "less than"} a tenth of coders' input tokens, which the PRD asks for.`,
    "",
    "Not measured:",
    ...unmeasured,
  ].join("\n");
}
