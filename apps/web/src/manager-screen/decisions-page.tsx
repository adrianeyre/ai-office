import { managerScreenPath, openDecisionPath } from "@ai-office/shared";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import type { MouseEvent } from "react";

import { Button } from "@/components/ui/button.tsx";
import { PageHeader } from "@/components/ui/page-header.tsx";

import { floorsQuery } from "../floors.ts";
import { openDecisionsQuery, useLiveScreen } from "./api.ts";

// **Decisions** (Phone PRD, FR-510): what waits for the Owner on every
// Floor in use, by the same rules as each Manager Screen's list, what stops
// other work first. Each opens alone on its Floor's Manager Screen.

export function DecisionsPage() {
  useLiveScreen();
  const router = useRouter();
  const { data, error, isPending } = useQuery(openDecisionsQuery);
  const { data: floors } = useQuery(floorsQuery);
  const link = (href: string) => ({
    href,
    onClick: (event: MouseEvent) => {
      if (!event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault();
        router.history.push(href);
      }
    },
  });
  const decisions = data?.decisions ?? [];
  const inUse = floors?.filter(({ archivedAt }) => archivedAt === null) ?? [];
  return (
    <section className="space-y-6">
      <PageHeader
        title="Decisions"
        description="What waits for you on every Floor. What stops other work comes first."
      />
      {isPending && <p className="text-muted-foreground">Reading them…</p>}
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          They could not be read: {error.message}
        </p>
      )}
      {data !== undefined && decisions.length === 0 && (
        <p role="status">Nothing waits for you.</p>
      )}
      {decisions.length > 0 && (
        <ul aria-label="Decisions" className="space-y-3">
          {decisions.map((decision) => (
            <li key={`${decision.floorId}/${decision.id}`}>
              <a
                {...link(openDecisionPath(decision.floorId, decision.id))}
                className="block min-h-11 rounded-xl border bg-card p-4 shadow-xs outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <span className="block text-xs opacity-80">
                  {decision.floorName}
                  {decision.blocking && " · Work waits for this"}
                </span>
                <span className="block font-medium break-words">
                  {decision.line}
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {inUse.length > 0 && (
        <nav aria-label="Managers" className="flex flex-wrap gap-2">
          {inUse.map((floor) => (
            <Button key={floor.id} asChild size="sm" variant="outline">
              <a {...link(managerScreenPath(floor.id))}>
                The Manager of {floor.name}
              </a>
            </Button>
          ))}
        </nav>
      )}
    </section>
  );
}
