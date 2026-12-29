import {
  issuesPath,
  mcpAccessActions,
  mergeActions,
  openDecisionPath,
  type Floor,
  type Notice,
  type NoticeAction,
} from "@ai-office/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import { Label } from "@/components/ui/label.tsx";
import { PageHeader } from "@/components/ui/page-header.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Select } from "@/components/ui/select.tsx";
import { cn } from "@/lib/utils.ts";

import { FoundNotice } from "./found-in-search.tsx";
import { postJson, readApiError } from "./api.ts";
import { AgentLink } from "./agent-link.tsx";
import { AppLink } from "./app-link.tsx";
import { floorQuery, floorsQuery } from "./floors.ts";
import { OpenPreview, PreviewApprovalWarning } from "./preview.tsx";
import { usePhoneView } from "./phone-view.ts";
import { noticesKey, noticesQuery, useLiveNotices } from "./notices.ts";
import { SendBackToCoder, useAtNeedsHuman } from "./send-back-to-coder.tsx";
import { OwnerProofFields, useOwnerProof } from "./owner-proof.tsx";
import { RiskScoreView } from "./pull-request-quality.tsx";
import { sessionQuery } from "./session.ts";
import { VisualEvidenceView } from "./visual-evidence.tsx";
import { brokenBranch, wallBoardQuery } from "./wall-board.ts";

// The 2D Notice Board (PRD FR-48, FR-50): every Floor's open Notices, or
// one Floor's, kept live by the event stream. Each can be dismissed, and
// an action Notice's actions taken, in one click. An action taken on a
// page of AI Office (its `href`), such as signing in to an AI Account
// again, links there instead. One that gives an Agent more than it has asks
// for a fresh proof of the Owner first (A1-3). A conflict between Roles (FR-30) shows its
// two positions side by side, wherever the Notice has the room. The action
// Notice for a pull request at `needs-human` also offers "Send back to the
// coder", with a note (Steering work in flight PRD, FR-189), and shows the
// screens the pull request changes, before and after (Seeing the change PRD,
// FR-255), with Open preview, and a warning beside Approve and merge when
// the Owner previewed an older commit (FR-265). While the Floor's default
// branch is broken, "Approve and merge" says so beside it, and still merges
// (Merge Watch PRD, FR-208).

function ExternalAnchor({ href, label }: { href: string; label: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 hover:underline"
    >
      {label}
      <ExternalLink aria-hidden className="size-3" />
    </a>
  );
}

/** The proof an action asks for before it is taken, such as Accept. */
function ProveAction({
  notice,
  action,
  onDone,
  onCancel,
}: {
  notice: Notice;
  action: NoticeAction;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const id = useId();
  const { data: session } = useQuery(sessionQuery);
  const proof = useOwnerProof();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const take = async () => {
    setProblem(undefined);
    if (!proof.ready()) {
      return;
    }
    setBusy(true);
    try {
      const response = await postJson(
        `/api/notices/${encodeURIComponent(notice.id)}/act`,
        { action: action.id, ...proof.proof },
        session?.csrfToken,
      );
      if (!response.ok) {
        const error = await readApiError(response);
        if (!proof.refused(error)) {
          setProblem(error.message ?? "That did not work.");
        }
      }
      await onDone();
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      noValidate
      aria-label={`${action.label}: ${notice.title}`}
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void take();
      }}
    >
      <OwnerProofFields
        id={`${id}-proof`}
        reason={
          action.id === mcpAccessActions.accept
            ? "It may then use every tool of the server that is on, as you, so confirm it with the password you sign in with."
            : "Confirm it with the password you sign in with."
        }
        state={proof}
      />
      {problem !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="sm"
          pending={busy}
          disabled={session === undefined || !proof.canProve}
        >
          Confirm
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** One Notice, with its links, its actions and Dismiss. */
export function NoticeItem({
  notice,
  floorName,
  highlighted,
  withoutAction,
  onDone,
}: {
  notice: Notice;
  floorName: string;
  highlighted: boolean;
  /**
   * An action not offered here, and why, such as a risky merge on a phone
   * (Phone PRD, FR-530); null on the decision's own page when it offers all.
   * Left out elsewhere: a phone then merges on that page, which says whether
   * a larger screen is needed.
   */
  withoutAction?: { readonly id: string; readonly why: string } | null;
  /** Told once it was acted on or dismissed. */
  onDone?: () => void;
}) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const phone = usePhoneView();
  const { data: session } = useQuery(sessionQuery);
  // What is being sent (an action's id, or "dismiss"), so its button shows it.
  const [busy, setBusy] = useState<string | false>(false);
  const [problem, setProblem] = useState<string>();
  /** The action waiting for the Owner's proof. */
  const [proving, setProving] = useState<NoticeAction>();
  const item = useRef<HTMLLIElement>(null);
  const titleId = `${notice.id}-title`;
  // Its issue's stage, from the Floor's wall board.
  const atNeedsHuman = useAtNeedsHuman(
    notice.kind === "action" && notice.pullRequest !== null
      ? notice.floorId
      : null,
    notice.issue?.number,
  );

  const preview =
    notice.kind === "action" &&
    notice.floorId !== null &&
    notice.pullRequest !== null
      ? { floorId: notice.floorId, pullRequest: notice.pullRequest.number }
      : null;
  const approve = notice.actions.find(
    ({ id }) => id === mergeActions.approveAndMerge,
  );
  const { data: board } = useQuery({
    ...wallBoardQuery(notice.floorId ?? ""),
    enabled: approve !== undefined && notice.floorId !== null,
  });
  const broken = approve === undefined ? undefined : brokenBranch(board);

  useEffect(() => {
    if (highlighted) {
      item.current?.scrollIntoView({ block: "center" });
      item.current?.focus();
    }
  }, [highlighted]);

  const send = async (path: "dismiss" | "act", body: object) => {
    setBusy(
      path === "act" ? String((body as { action?: string }).action) : path,
    );
    setProblem(undefined);
    const response = await postJson(
      `/api/notices/${encodeURIComponent(notice.id)}/${path}`,
      body,
      session?.csrfToken,
    );
    if (!response.ok) {
      const error = await readApiError(response);
      setProblem(error.message ?? "That did not work.");
      setBusy(false);
    }
    // On success the Notice leaves the board, so this item goes too.
    await queryClient.invalidateQueries({ queryKey: noticesKey });
    if (response.ok) {
      onDone?.();
    }
  };
  const mergesOnItsPage = phone && withoutAction === undefined;
  const withheld = notice.actions.some(({ id }) => id === withoutAction?.id);

  return (
    <li
      ref={item}
      id={notice.id}
      tabIndex={-1}
      aria-labelledby={titleId}
      aria-current={highlighted ? "true" : undefined}
      className={cn(
        "item-row space-y-3 rounded-xl border bg-card p-4 shadow-sm outline-none",
        notice.kind === "action" &&
          "border-l-4 border-l-tone-warning-foreground",
        highlighted && "ring-[3px] ring-ring/50",
      )}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge tone={notice.kind === "action" ? "warning" : "neutral"}>
          {notice.kind === "action" ? "Action" : "Info"}
        </Badge>
        <span>{floorName}</span>
        <time dateTime={notice.createdAt}>
          {new Date(notice.createdAt).toLocaleString()}
        </time>
      </div>
      <h2 id={titleId} className="font-medium">
        {notice.title}
      </h2>
      <ul aria-label="Links" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {notice.issue !== null && (
          <li>
            <ExternalAnchor
              href={notice.issue.url}
              label={`Issue #${String(notice.issue.number)}`}
            />
          </li>
        )}
        {notice.pullRequest !== null && (
          <li>
            <ExternalAnchor
              href={notice.pullRequest.url}
              label={`PR #${String(notice.pullRequest.number)}`}
            />
          </li>
        )}
        {notice.ciRunUrl !== null && (
          <li>
            <ExternalAnchor href={notice.ciRunUrl} label="CI run" />
          </li>
        )}
        {notice.links.map(({ label, url }) => (
          <li key={url}>
            <ExternalAnchor href={url} label={label} />
          </li>
        ))}
        {notice.agentId !== null && notice.floorId !== null && (
          <li>
            <AgentLink floorId={notice.floorId} agentId={notice.agentId}>
              {(name) => (name === undefined ? "Agent" : `Agent: ${name}`)}
            </AgentLink>
          </li>
        )}
      </ul>
      {notice.positions.length > 0 && (
        <div className="@container">
          <ul aria-label="Positions" className="grid gap-3 @md:grid-cols-2">
            {notice.positions.map(({ label, text, url }) => (
              <li
                key={label}
                className="space-y-1 rounded-lg border bg-muted/40 p-3 text-sm"
              >
                <h3 className="font-medium">
                  {url === undefined ? (
                    label
                  ) : (
                    <ExternalAnchor href={url} label={label} />
                  )}
                </h3>
                <p className="whitespace-pre-line break-words text-muted-foreground">
                  {text}
                </p>
              </li>
            ))}
          </ul>
        </div>
      )}
      {/* Its Risk Score and why, on every Floor (Risk Score PRD, FR-434). */}
      {preview !== null && approve !== undefined && (
        <RiskScoreView {...preview} />
      )}
      {/* What it changes, before and after, beside what it asks. */}
      {notice.kind === "action" &&
        notice.floorId !== null &&
        notice.pullRequest !== null && (
          <VisualEvidenceView
            floorId={notice.floorId}
            pullRequest={notice.pullRequest.number}
            most={3}
          />
        )}
      {/* Its own branch, running (Seeing the change PRD, FR-258). */}
      {preview !== null && <OpenPreview {...preview} />}
      {preview !== null && approve !== undefined && (
        <PreviewApprovalWarning {...preview} sha={approve.sha} />
      )}
      {notice.details !== null && (
        <pre
          tabIndex={0}
          aria-label={
            notice.actions.some(({ id }) => id === mcpAccessActions.accept)
              ? "Why it asks"
              : "Exact inputs"
          }
          className="max-h-96 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs break-words whitespace-pre-wrap outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {notice.details}
        </pre>
      )}
      {broken !== undefined && (
        <p
          id={`${notice.id}-broken`}
          className="text-sm font-medium text-tone-warning-foreground"
        >
          {broken} Merging now adds to it, unless this fixes it.
        </p>
      )}
      {withheld && (
        <p role="note" className="text-sm font-medium">
          {withoutAction?.why}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {notice.actions.map(({ id, label, href: page, needsProof }, at) => {
          const own = id === mergeActions.approveAndMerge && mergesOnItsPage;
          const href =
            own && notice.floorId !== null
              ? openDecisionPath(notice.floorId, `notice:${notice.id}`)
              : page;
          return id === withoutAction?.id ? null : href === undefined ? (
            <Button
              key={id}
              size="sm"
              variant={id === mcpAccessActions.decline ? "outline" : "default"}
              aria-expanded={
                needsProof === true ? proving?.id === id : undefined
              }
              disabled={busy !== false || session === undefined}
              aria-describedby={
                broken !== undefined && id === mergeActions.approveAndMerge
                  ? `${notice.id}-broken`
                  : undefined
              }
              pending={busy === id}
              onClick={() => {
                if (needsProof === true) {
                  setProving(notice.actions[at]);
                } else {
                  void send("act", { action: id });
                }
              }}
            >
              {label}
            </Button>
          ) : (
            <Button key={id} size="sm" asChild>
              <a
                href={href}
                onClick={(event) => {
                  event.preventDefault();
                  router.history.push(href);
                }}
              >
                {own ? "Read and merge" : label}
              </a>
            </Button>
          );
        })}
        <Button
          size="sm"
          variant="outline"
          disabled={busy !== false || session === undefined}
          pending={busy === "dismiss"}
          onClick={() => void send("dismiss", {})}
        >
          Dismiss
        </Button>
        {atNeedsHuman && notice.floorId !== null && notice.issue !== null && (
          <SendBackToCoder
            floorId={notice.floorId}
            issue={notice.issue.number}
          />
        )}
      </div>
      {proving !== undefined && (
        <ProveAction
          notice={notice}
          action={proving}
          onDone={() => queryClient.invalidateQueries({ queryKey: noticesKey })}
          onCancel={() => {
            setProving(undefined);
          }}
        />
      )}
      {problem !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
    </li>
  );
}

/** The name of a Notice's Floor; "Office" for the whole Office. */
export const floorNameOf = (
  floors: readonly Floor[] | undefined,
  notice: Notice,
) =>
  notice.floorId === null
    ? "Office"
    : (floors?.find(({ id }) => id === notice.floorId)?.name ?? notice.floorId);

export interface NoticeBoardPageProps {
  /** Only this Floor's Notices; every Floor's when absent. */
  readonly floorId?: string | undefined;
  /** A Notice to bring into view, such as one a notification named. */
  readonly highlight?: string | undefined;
  readonly onFloorChange: (floorId: string | undefined) => void;
}

/** The lobby Notice Board, in 2D: every Floor's Notices (FR-50). */
export function NoticeBoardPage({
  floorId,
  highlight,
  onFloorChange,
}: NoticeBoardPageProps) {
  useLiveNotices();
  const { data: floors } = useQuery(floorsQuery);
  const { data: notices, isError } = useQuery(noticesQuery(floorId));
  // The highlighted Notice was on the board: once the Owner closes it here,
  // it only leaves. One closed before is shown as Office Search found it.
  const [boarded, setBoarded] = useState<string>();
  if (
    highlight !== boarded &&
    notices?.some(({ id }) => id === highlight) === true
  ) {
    setBoarded(highlight);
  }
  // A Floor no longer in use, such as an archived one, is named too.
  const unlisted =
    floorId !== undefined &&
    floors !== undefined &&
    !floors.some(({ id }) => id === floorId);
  const { data: unlistedFloor } = useQuery({
    ...floorQuery(floorId ?? ""),
    enabled: unlisted,
  });

  return (
    <section className="space-y-6">
      <PageHeader
        title="Notice Board"
        description={
          <>
            What needs your attention, from every Floor. Each Notice stays until
            you dismiss it or take its action.
          </>
        }
      />
      <div className="space-y-2 sm:max-w-xs">
        <Label htmlFor="notice-board-floor">Floor</Label>
        <Select
          id="notice-board-floor"
          value={floorId ?? ""}
          onChange={(event) => {
            onFloorChange(
              event.target.value === "" ? undefined : event.target.value,
            );
          }}
        >
          <option value="">All Floors</option>
          {floors?.map((floor) => (
            <option key={floor.id} value={floor.id}>
              {floor.name}
            </option>
          ))}
          {unlisted && (
            <option value={floorId}>{unlistedFloor?.name ?? floorId}</option>
          )}
        </Select>
        {floorId !== undefined && !unlisted && (
          <AppLink
            href={issuesPath({ floorId })}
            className="text-sm pointer-coarse:min-h-11"
          >
            Issues of this Floor
          </AppLink>
        )}
      </div>
      {isError && (
        <p role="alert" className="text-sm text-destructive">
          The Notices could not be loaded.
        </p>
      )}
      {highlight !== undefined &&
        notices !== undefined &&
        boarded !== highlight && <FoundNotice key={highlight} id={highlight} />}
      {notices?.length === 0 && (
        <p className="text-muted-foreground">
          No Notices. Nothing needs you right now.
        </p>
      )}
      {notices !== undefined && notices.length > 0 && (
        <ul aria-label="Notices" className="space-y-3">
          {notices.map((notice) => (
            <NoticeItem
              key={notice.id}
              notice={notice}
              floorName={floorNameOf(floors, notice)}
              highlighted={notice.id === highlight}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
