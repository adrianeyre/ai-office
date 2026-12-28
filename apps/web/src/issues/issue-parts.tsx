import {
  workStateNames,
  type IssueRow,
  type IssueSize,
  type WorkState,
} from "@ai-office/shared";
import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";

import { Badge, type BadgeTone } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/utils.ts";

import { AgentLink } from "../agent-link.tsx";
import { AppLink } from "../app-link.tsx";
import { AvatarBadge } from "../avatar-badge.tsx";
import { elapsedText } from "../overview-page.tsx";

// What a row, a card and the panel of the Issues page (its PRD, FR-794) show
// alike. Everything GitHub gave is shown as text: React writes it, and
// nothing here makes HTML of it (FR-798).

/** A fingertip's height by touch, on its own or among others. */
export const touchLink =
  "inline-flex items-center gap-1 underline-offset-4 hover:underline pointer-coarse:min-h-11 pointer-coarse:min-w-11";

const workStateTones: Readonly<Record<WorkState, BadgeTone>> = {
  working: "info",
  needs_you: "warning",
  waiting: "neutral",
  not_started: "outline",
  closed: "violet",
};

/** A Size, as the page names it. */
export const sizeNames: Readonly<Record<IssueSize, string>> = {
  small: "Small",
  medium: "Medium",
  large: "Large",
};

/** A Work State, in words as well as colour (FR-814). */
export function WorkStateBadge({ state }: { state: WorkState }) {
  return <Badge tone={workStateTones[state]}>{workStateNames[state]}</Badge>;
}

export function External({
  href,
  label,
  className,
  children,
}: {
  href: string;
  /** What it says to a screen reader, when its words are too few. */
  label?: string | undefined;
  className?: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      aria-label={label}
      className={cn(touchLink, className)}
    >
      {children}
      <ExternalLink aria-hidden className="size-3 shrink-0" />
    </a>
  );
}

/** Where a Floor's Request Inbox is, for another person's issue (FR-801). */
export const requestInboxPath = (floorId: string): string =>
  `/floor-settings/${encodeURIComponent(floorId)}#request-inbox`;

/** Everything there is to open about an issue, and nothing there is not. */
export function IssueLinks({
  row,
  className,
}: {
  row: IssueRow;
  className?: string;
}) {
  const { liveView, pullRequest, preview, branch, plan, notices } = row.links;
  const about = (
    <>
      {" "}
      <span className="sr-only">of issue #{String(row.issue)}</span>
    </>
  );
  const links: [string, ReactNode][] = [];
  if (pullRequest !== null) {
    links.push(
      [
        "pull-request",
        <External href={pullRequest.url}>PR #{pullRequest.number}</External>,
      ],
      [
        "checks",
        <External href={`${pullRequest.url}/checks`}>Checks{about}</External>,
      ],
    );
  }
  if (liveView !== null) {
    links.push([
      "live-view",
      <AppLink href={liveView} className={touchLink}>
        Live view{about}
      </AppLink>,
    ]);
  }
  if (preview !== null) {
    links.push([
      "preview",
      <AppLink href={preview} className={touchLink}>
        Preview{about}
      </AppLink>,
    ]);
  }
  if (branch !== null) {
    links.push([
      "branch",
      <External href={branch.url}>Branch{about}</External>,
    ]);
  }
  if (plan !== null) {
    links.push([
      "plan",
      <AppLink href={plan.path} className={touchLink}>
        Plan of Batch {plan.batchId}
      </AppLink>,
    ]);
  }
  for (const [index, { id, title }] of notices.entries()) {
    links.push([
      `notice-${id}`,
      <AppLink
        href={`/notices?notice=${encodeURIComponent(id)}`}
        className={touchLink}
      >
        Notice{notices.length > 1 ? ` ${String(index + 1)}` : ""}
        <span className="sr-only">: {title}</span>
      </AppLink>,
    ]);
  }
  return links.length === 0 ? null : (
    <ul
      aria-label={`Links of #${String(row.issue)}`}
      className={cn("flex flex-wrap gap-x-3 gap-y-1 text-sm", className)}
    >
      {links.map(([key, link]) => (
        <li key={key}>{link}</li>
      ))}
    </ul>
  );
}

/** Who is on it, or who it waits for, and for how long they have been. */
export function IssueAgents({ row, now }: { row: IssueRow; now: number }) {
  const { agents, assigned, since, reason, reviewRounds } = row;
  const chosen =
    assigned !== null && reason?.includes("(your choice)") !== true
      ? `Your choice: ${assigned.name}`
      : null;
  return (
    <div className="space-y-1 text-sm">
      {agents.map(({ id, name, avatar }) => (
        <p key={id} className="flex items-center gap-2">
          {avatar !== null && <AvatarBadge avatar={avatar} />}
          <span className="pointer-coarse:[&_a]:inline-flex pointer-coarse:[&_a]:min-h-11 pointer-coarse:[&_a]:min-w-11 pointer-coarse:[&_a]:items-center">
            <AgentLink floorId={row.floorId} agentId={id}>
              {() => name}
            </AgentLink>
          </span>
        </p>
      ))}
      {since !== null && (
        <p className="text-xs text-muted-foreground">
          On it for <time dateTime={since}>{elapsedText(since, now)}</time>
        </p>
      )}
      {chosen !== null && <p className="text-xs">{chosen}</p>}
      {reviewRounds > 0 && (
        <p className="text-xs text-muted-foreground">
          {reviewRounds === 1
            ? "1 round of review"
            : `${String(reviewRounds)} rounds of review`}
        </p>
      )}
    </div>
  );
}

/** Whether the Owner may choose who works on it (FR-803). */
export const mayChoose = (row: IssueRow): boolean =>
  row.state !== "closed" && !row.fromSomeoneElse;

/** The Agent picker's button, and the one that undoes a choice (FR-811). */
export function ChooseButtons({
  row,
  onPick,
  onLetManager,
  busy = false,
}: {
  row: IssueRow;
  onPick: () => void;
  onLetManager: () => void;
  busy?: boolean;
}) {
  if (!mayChoose(row)) {
    return null;
  }
  const about = (
    <>
      {" "}
      <span className="sr-only">for #{String(row.issue)}</span>
    </>
  );
  return (
    <div className="flex flex-wrap gap-1.5">
      <Button type="button" size="sm" variant="outline" onClick={onPick}>
        Choose the Agent{about}
      </Button>
      {row.assigned !== null && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          pending={busy}
          onClick={onLetManager}
        >
          Let the Manager choose{about}
        </Button>
      )}
    </div>
  );
}
