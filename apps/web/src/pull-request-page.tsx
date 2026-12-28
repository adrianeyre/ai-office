import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";

import { PageHeader } from "@/components/ui/page-header.tsx";

import { floorQuery } from "./floors.ts";
import { ReachedEnvironments, useLiveDeployments } from "./deployments.tsx";
import { OpenPreview } from "./preview.tsx";
import { PullRequestQualityView } from "./pull-request-quality.tsx";
import { evidenceQuery, VisualEvidenceView } from "./visual-evidence.tsx";

// AI Office's own page about a pull request (Seeing the change PRD,
// FR-255): where the App's comments link for its screenshots, behind the
// Owner's sign-in, where its Preview is, and what AI Office measured of it:
// its Risk Score, Test Strength, Regression Budgets and Exploratory QA.

export function PullRequestPage({
  floorId,
  pullRequest,
}: {
  floorId: string;
  pullRequest: number;
}) {
  const { data: floor } = useQuery(floorQuery(floorId));
  const { data } = useQuery(evidenceQuery(floorId, pullRequest));
  const known = data?.pullRequest;
  useLiveDeployments(floorId);
  return (
    <section className="space-y-6">
      <PageHeader
        title={`Pull request #${String(pullRequest)}`}
        description={
          <>
            {known?.title ?? floor?.name ?? ""}
            {known != null && (
              <>
                {" "}
                <a
                  href={known.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 underline-offset-4 hover:underline"
                >
                  On GitHub
                  <ExternalLink aria-hidden className="size-3" />
                </a>
              </>
            )}
          </>
        }
      />
      {data !== undefined && known?.open !== false && (
        <OpenPreview floorId={floorId} pullRequest={pullRequest} />
      )}
      <PullRequestQualityView floorId={floorId} pullRequest={pullRequest} />
      <ReachedEnvironments floorId={floorId} pullRequest={pullRequest} />
      <VisualEvidenceView
        floorId={floorId}
        pullRequest={pullRequest}
        whenNone="QA has taken no screenshots of this pull request, or they are past the days they are kept for."
      />
    </section>
  );
}
