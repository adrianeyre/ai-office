import type { PaidFeature } from "@ai-office/shared";

import type { AgentRecord } from "../agents/store.ts";
import type { ModelClient, ModelMessage } from "../models/client.ts";

// How each part of the weekly run asks the Manager's Model for its groups,
// within a Token Cap of its own (Learning from corrections PRD, FR-227;
// Skill Proposals PRD, FR-764): no call is made that would pass it.

/** The most tokens one answer of the Manager's may use. */
export const maxAnswerTokens = 8192;
/** How many times the Model is asked before the run fails. */
const maxAsks = 2;
/** Characters a token holds, at the least, to count a prompt before it is sent. */
export const charactersPerToken = 3;

/** A run that failed, and why, as a phrase. */
export class RunFailure extends Error {}

export const reasonOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error))
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, 500);

/** The Manager's groups, as `parse` reads them, within the run's Token Cap. */
export async function askManager<Group>(input: {
  readonly models: ModelClient;
  readonly manager: AgentRecord;
  readonly model: string;
  readonly prompt: { readonly system: string; readonly user: string };
  readonly cap: number;
  /** The tokens the run used so far. */
  readonly used: () => Promise<number>;
  readonly parse: (answer: string) => Group[] | undefined;
  /** The block it answers with, such as `<group>`. */
  readonly block: string;
  readonly paidFeature?: PaidFeature;
}): Promise<Group[]> {
  const { manager, model, prompt, cap, paidFeature } = input;
  let messages: ModelMessage[] = [{ role: "user", content: prompt.user }];
  for (let asked = 0; asked < maxAsks; asked += 1) {
    const characters = messages.reduce(
      (sum, { content }) => sum + content.length,
      prompt.system.length,
    );
    const left =
      cap - (await input.used()) - Math.ceil(characters / charactersPerToken);
    if (left <= 0) {
      throw new RunFailure(
        `it reached its Token Cap of ${cap.toLocaleString("en-GB")} tokens`,
      );
    }
    let text: string;
    try {
      ({ text } = await input.models.complete({
        agentId: manager.id,
        model,
        system: prompt.system,
        messages,
        maxTokens: Math.min(maxAnswerTokens, left),
        ...(paidFeature === undefined ? {} : { paidFeature }),
      }));
    } catch (error) {
      throw new RunFailure(
        `${manager.name} could not be asked: ${reasonOf(error)}`,
      );
    }
    const groups = input.parse(text);
    if (groups !== undefined) {
      return groups;
    }
    messages = [
      ...messages,
      { role: "assistant", content: text === "" ? "(nothing)" : text },
      {
        role: "user",
        content: `That could not be read. Answer with ${input.block} blocks as described, or <nothing-repeats/>, and nothing else.`,
      },
    ];
  }
  throw new RunFailure(`${manager.name} gave no answer that could be read`);
}
