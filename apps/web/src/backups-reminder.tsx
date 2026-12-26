import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button.tsx";

import { postJson } from "./api.ts";
import { backupReminderQuery, backupsCardId } from "./backups-card.tsx";
import { sessionQuery } from "./session.ts";

/**
 * On the Overview page while no Backups are set up (Backups PRD, FR-275),
 * until the Owner dismisses it.
 */
export function BackupsReminder() {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const { data: reminder } = useQuery(backupReminderQuery);
  const [dismissing, setDismissing] = useState(false);
  if (reminder?.show !== true) {
    return null;
  }

  const dismiss = async () => {
    setDismissing(true);
    try {
      await postJson(
        "/api/office/backups/reminder/dismiss",
        {},
        session?.csrfToken,
      );
      await queryClient.invalidateQueries(backupReminderQuery);
    } finally {
      setDismissing(false);
    }
  };

  return (
    <div
      role="note"
      aria-label="Backups"
      className="flex items-start justify-between gap-3 rounded-lg border border-tone-warning-foreground/30 bg-tone-warning px-3 py-2 text-sm text-tone-warning-foreground"
    >
      <p>
        No Backups are set up, so everything in this Office is lost if this
        machine is.{" "}
        <Link
          to="/general-settings"
          hash={backupsCardId}
          className="underline underline-offset-4"
        >
          Set up Backups
        </Link>
      </p>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-label="Dismiss the Backups reminder"
        disabled={dismissing || session === undefined}
        onClick={() => void dismiss()}
      >
        <X aria-hidden />
      </Button>
    </div>
  );
}
