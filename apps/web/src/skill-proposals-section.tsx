import {
  openedSkillProposalSchema,
  skillProposalErrorCodes,
  skillProposalListSchema,
  type Floor,
  type SkillProposal,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";

import { getJson, readApiError, sendJson } from "./api.ts";
import { LineDifference } from "./line-difference.tsx";
import { sessionQuery } from "./session.ts";

// The Skills the Manager's weekly run proposed, in a Floor's Skills card
// (Skill Proposals PRD, FR-762, FR-763; ADR 0014): each with the merged
// issues it came from, linked, and what it would add or change. The Owner
// opens one as a pull request or rejects it. With none waiting, and none
// just opened, there is nothing here.

/** `GET /api/floors/:floorId/skill-proposals`. */
const skillProposalsQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "skill-proposals"],
    queryFn: () =>
      getJson(
        `/api/floors/${encodeURIComponent(floorId)}/skill-proposals`,
        skillProposalListSchema,
      ),
  });

function ProposedSkill({
  proposal,
  disabled,
  busy,
  onAnswer,
}: {
  proposal: SkillProposal;
  disabled: boolean;
  /** What is being sent, such as `open:3`; null when nothing. */
  busy: string | null;
  onAnswer: (action: "open" | "reject", proposal: SkillProposal) => void;
}) {
  const { id, name, issues, before } = proposal;
  return (
    <li
      aria-label={`Proposed Skill ${name}`}
      className="item-row space-y-2 rounded-md border p-3"
    >
      <p className="flex flex-wrap items-center gap-2">
        <span className="font-mono font-medium break-all">{name}</span>
        {before === null ? (
          <Badge tone="info">New Skill</Badge>
        ) : (
          <Badge tone="warning">Change</Badge>
        )}
      </p>
      <p className="break-words">{proposal.description}</p>
      <div className="space-y-1 text-sm">
        <p>
          Agents took the same steps on these {String(issues.length)} merged
          issues:
        </p>
        <ul
          aria-label={`Issues behind ${name}`}
          className="flex flex-wrap gap-x-3 gap-y-1"
        >
          {issues.map(({ number, url }) => (
            <li key={number}>
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                className="font-medium underline underline-offset-4"
              >
                #{number}
              </a>
            </li>
          ))}
        </ul>
      </div>
      <p className="text-sm text-muted-foreground">
        For <code className="font-mono break-all">{proposal.path}</code>
        {before === null ? ":" : ", against the version Agents get:"}
      </p>
      <LineDifference
        label={`Proposed ${name}`}
        before={before ?? ""}
        after={proposal.content}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={disabled || busy !== null}
          pending={busy === `open:${String(id)}`}
          onClick={() => {
            onAnswer("open", proposal);
          }}
        >
          Open {name} as pull request
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || busy !== null}
          pending={busy === `reject:${String(id)}`}
          onClick={() => {
            onAnswer("reject", proposal);
          }}
        >
          Reject {name}
        </Button>
      </div>
    </li>
  );
}

export function SkillProposalsSection({ floor }: { floor: Floor }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const { queryKey, ...query } = skillProposalsQuery(floor.id);
  const { data: list, error } = useQuery({ queryKey, ...query });
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [opened, setOpened] = useState<{
    readonly name: string;
    readonly number: number;
    readonly url: string;
  } | null>(null);
  const proposals = list?.proposals ?? [];

  const answer = async (action: "open" | "reject", proposal: SkillProposal) => {
    setBusy(`${action}:${String(proposal.id)}`);
    setProblem(null);
    setOpened(null);
    const response = await sendJson(
      "POST",
      `/api/floors/${encodeURIComponent(floor.id)}/skill-proposals/${String(proposal.id)}/${action}`,
      {},
      session?.csrfToken,
    );
    setBusy(null);
    if (!response.ok) {
      const refused = await readApiError(response);
      setProblem(
        refused.message ??
          `The proposed ${proposal.name} was not ${action === "open" ? "opened as a pull request" : "rejected"}.`,
      );
      // Settled or gone meanwhile: show those still waiting.
      if (
        refused.error === skillProposalErrorCodes.settled ||
        refused.error === skillProposalErrorCodes.notFound
      ) {
        await queryClient.invalidateQueries({ queryKey });
      }
      return;
    }
    const body: unknown = await response.json();
    if (action === "open") {
      const answered = openedSkillProposalSchema.parse(body);
      setOpened({ name: proposal.name, ...answered.pullRequest });
    }
    queryClient.setQueryData(queryKey, skillProposalListSchema.parse(body));
  };

  return (
    <>
      {error !== null && (
        <p role="alert" className="text-destructive">
          The proposed Skills could not be read: {error.message}
        </p>
      )}
      {proposals.length > 0 && (
        <section aria-label="Skills the Manager proposed">
          <h3 className="font-medium">Proposed Skills</h3>
          <p className="text-sm text-muted-foreground">
            The Manager found Agents working these out again and again. No Agent
            gets one until you open it as a pull request, merge it, and then
            review it here.
          </p>
          <ul className="mt-2 space-y-2">
            {proposals.map((proposal) => (
              <ProposedSkill
                key={proposal.id}
                proposal={proposal}
                disabled={floor.archivedAt !== null}
                busy={busy}
                onAnswer={(action, chosen) => void answer(action, chosen)}
              />
            ))}
          </ul>
        </section>
      )}
      {opened !== null && (
        <p role="status" className="text-sm">
          Opened {opened.name} as{" "}
          <a
            href={opened.url}
            target="_blank"
            rel="noreferrer"
            className="font-medium underline underline-offset-4"
          >
            PR #{opened.number}
          </a>
          . Merging it is yours to do.
        </p>
      )}
      {problem !== null && (
        <p role="alert" className="text-destructive">
          {problem}
        </p>
      )}
    </>
  );
}
