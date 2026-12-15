import { CalendarClock } from "lucide-react";

import { Badge } from "@/components/ui/badge.tsx";

// Scheduled work's mark (Steering work in flight PRD, FR-175 to FR-177):
// a Recurring Goal's Batch's work, which queues behind the Owner's, on the
// wall board and the Overview page; with, while it does, the words saying
// so.

/** The mark on scheduled work, and whether it waits behind the Owner's. */
export function ScheduledMark({
  waitingBehindOwner,
}: {
  waitingBehindOwner: boolean;
}) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <Badge
        tone="indigo"
        title="A Recurring Goal's work: the Owner's work starts before it."
      >
        <CalendarClock aria-hidden />
        Scheduled
      </Badge>
      {waitingBehindOwner && (
        <span className="text-xs text-muted-foreground">
          waiting behind your work
        </span>
      )}
    </span>
  );
}
