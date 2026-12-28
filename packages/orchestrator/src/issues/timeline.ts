import type { StoredEvent, EventType } from "@ai-office/events";
import {
  agentPath,
  plainLine,
  type IssueMoment,
  type IssueMomentKind,
  type Stage,
} from "@ai-office/shared";

// What happened to one issue (Issues page PRD, FR-800): the events AI Office
// keeps of it, each as one plain sentence with who did it, when, and where to
// read more. It adds nothing to what the events hold, and quotes no text
// somebody else wrote.

/** The events a timeline is made of; the rest say nothing of its course. */
export const timelineEvents = [
  "issue.picked_up",
  "issue.triaged",
  "issue.flagged",
  "issue.routed",
  "issue.agent_chosen",
  "issue.agent_choice_removed",
  "issue.closed",
  "issue.reopened",
  "issue.label_changed",
  "manager.decision",
  "request.adopted",
  "sandbox.started",
  "sandbox.stopped",
  "push.refused_secret",
  "pull_request.opened",
  "pull_request.merged",
  "pull_request.held_back",
  "owner.comment",
  "review.posted",
  "qa.reported",
  "design.reported",
  "notice.raised",
] as const satisfies readonly EventType[];

/** Who an Agent is, as the timeline names them. */
export interface TimelineAgent {
  readonly name: string;
  readonly stage: Stage | null;
}

const you = "You";
const office = "AI Office";
const count = (many: number, one: string, more = `${one}s`): string =>
  `${String(many)} ${many === 1 ? one : more}`;

const workKind = (agent: TimelineAgent | undefined): IssueMomentKind =>
  agent?.stage === "qa" ? "qa" : agent?.stage === "docs" ? "docs" : "work";

const doing: Readonly<Record<string, string>> = {
  qa: "testing it",
  docs: "its documents",
  work: "it",
};

const ended = {
  finished: "finished",
  failed: "stopped: it did not work",
  cancelled: "was stopped",
  timed_out: "ran out of time",
  handed_over: "was stopped, and the work saved for someone else",
} as const;

const triggers = {
  stalled: "it had stalled",
  failing: "it kept failing",
  near_cap: "its review was going round in circles",
} as const;

/** The timeline of an issue, oldest first. */
export function timelineOf(
  events: readonly StoredEvent[],
  agents: ReadonlyMap<string, TimelineAgent>,
): IssueMoment[] {
  const moments: IssueMoment[] = [];
  const nameOf = (id: string): string => agents.get(id)?.name ?? "An Agent";
  for (const { id, occurredAt, event } of [...events].sort(
    (a, b) => a.id - b.id,
  )) {
    const add = (
      kind: IssueMomentKind,
      who: string,
      text: string,
      href: string | null = null,
    ): void => {
      moments.push({
        key: String(id),
        kind,
        at: occurredAt.toISOString(),
        who: plainLine(who, 100),
        text: plainLine(text, 400),
        href,
      });
    };
    switch (event.type) {
      case "issue.picked_up":
        add("picked_up", office, "Picked it up.", event.url);
        break;
      case "request.adopted":
        add("picked_up", you, "Adopted it from the Request Inbox.");
        break;
      case "issue.triaged":
        add(
          "triaged",
          event.judgedBy === "owner" ? you : nameOf(event.agentId),
          event.outcome === "clear"
            ? `Found it clear to work, at ${event.priority} priority${event.size === undefined ? "" : `, Size ${event.size}`}.`
            : "Found it unclear, and asked you about it.",
        );
        break;
      case "issue.flagged":
        add(
          "triaged",
          nameOf(event.agentId),
          event.kind === "issue"
            ? "Thought that it repeats another issue."
            : "Thought that it is already fixed.",
          event.url,
        );
        break;
      case "issue.routed":
        add(
          "triaged",
          event.routedBy === "owner" ? you : nameOf(event.agentId),
          `Gave it to the ${event.roleName}.`,
        );
        break;
      case "issue.agent_chosen":
        add(
          "choice",
          you,
          `Chose ${nameOf(event.agentId)} for it${event.fromAgentId === undefined ? "" : `, instead of ${nameOf(event.fromAgentId)}`}${event.handedOver ? ". The work done so far was handed over" : ""}.`,
          agentPath(event.floorId, event.agentId),
        );
        break;
      case "issue.agent_choice_removed":
        add("choice", you, "Let the Manager choose its Agent.");
        break;
      case "sandbox.started": {
        const kind = workKind(agents.get(event.agentId));
        add(
          kind,
          nameOf(event.agentId),
          `Started work on ${doing[kind] ?? "it"}.`,
          agentPath(event.floorId, event.agentId),
        );
        break;
      }
      case "sandbox.stopped":
        // A Fresh Start goes on with the same work.
        if (event.outcome !== "fresh_start") {
          add(
            workKind(agents.get(event.agentId)),
            nameOf(event.agentId),
            `Its work ${ended[event.outcome]}.`,
            agentPath(event.floorId, event.agentId),
          );
        }
        break;
      case "push.refused_secret":
        add(
          "work",
          nameOf(event.agentId),
          "Its work held one of this Floor's Secrets, so it was not pushed.",
        );
        break;
      case "pull_request.opened":
        add(
          "pull_request",
          nameOf(event.agentId),
          `Opened pull request #${String(event.pullRequest)}.`,
          event.url,
        );
        break;
      case "pull_request.held_back":
        add(
          "pull_request",
          office,
          `Held pull request #${String(event.pullRequest)} for you to merge, by this Floor's rules.`,
          event.url,
        );
        break;
      case "review.posted":
        add(
          "review",
          nameOf(event.agentId),
          `Review round ${String(event.round)}: ${
            event.verdict === "approve"
              ? "approved it"
              : `asked for changes, ${String(event.blocking)} to fix`
          }${event.nits === 0 ? "" : ` and ${count(event.nits, "nit")}`}.`,
          event.url,
        );
        break;
      case "qa.reported":
        add(
          "qa",
          nameOf(event.agentId),
          `QA round ${String(event.round)}: ${event.result === "pass" ? "it passed" : "it failed"}.`,
          event.url,
        );
        break;
      case "design.reported":
        add(
          "qa",
          nameOf(event.agentId),
          `Design review round ${String(event.round)}: ${event.result === "pass" ? "it passed" : "it needs changes"}.`,
          event.url,
        );
        break;
      case "owner.comment":
        add(
          event.action === "sent_back" ? "send_back" : "notice",
          you,
          {
            recorded: "Wrote a comment for AI Office.",
            answered_triage: "Answered its questions.",
            sent_back: "Sent it back to its coder with a comment.",
            nothing_to_send_back:
              "Wrote a comment for AI Office, with nothing to send back.",
            failed: "Wrote a comment that AI Office could not act on.",
          }[event.action],
          event.url,
        );
        break;
      case "issue.label_changed": {
        const who =
          event.agentId === undefined ? office : nameOf(event.agentId);
        if (event.to === "needs-human") {
          add("notice", who, "Handed it to you.");
        } else if (event.from === "needs-human" && event.to !== null) {
          add("send_back", you, `Sent it back, to ${event.to}.`);
        } else if (event.to === "needs-work" && event.from !== null) {
          add(
            "send_back",
            who,
            `Sent it back to its coder, from ${event.from}.`,
          );
        } else if (event.from === "needs-docs") {
          add("docs", who, "Its documents are done.");
        } else if (event.to === "ready-to-merge") {
          add("pull_request", who, "It is ready to merge.");
        }
        break;
      }
      case "manager.decision": {
        const why = triggers[event.trigger];
        const to =
          event.toAgentId === undefined ? null : nameOf(event.toAgentId);
        add(
          "work",
          nameOf(event.agentId),
          {
            retry: `Had it tried again, as ${why}.`,
            reassign: `Gave it to ${to ?? "another Agent"}, as ${why}.`,
            relabel: `Moved it${event.to === undefined ? "" : ` to ${event.to}`}, as ${why}.`,
            pause: `Paused ${event.fromAgentId === undefined ? "its Agent" : nameOf(event.fromAgentId)}, as ${why}.`,
            escalate: `Handed it to you, as ${why}.`,
          }[event.action],
        );
        break;
      }
      case "notice.raised":
        add(
          "notice",
          event.agentId === undefined ? office : nameOf(event.agentId),
          `${event.kind === "action" ? "Asked you" : "Told you"}: ${event.title}`,
          `/notices?notice=${encodeURIComponent(event.noticeId)}`,
        );
        break;
      case "pull_request.merged":
        add(
          "merged",
          event.by === "owner" ? you : office,
          `Merged pull request #${String(event.pullRequest)}.`,
          event.url,
        );
        break;
      case "issue.closed":
        add("closed", "GitHub", "It was closed.", event.url);
        break;
      case "issue.reopened":
        add("closed", "GitHub", "It was opened again.", event.url);
        break;
      default:
        break;
    }
  }
  return moments;
}
