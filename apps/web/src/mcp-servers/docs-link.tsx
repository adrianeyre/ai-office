import type { McpCatalogueEntry } from "@ai-office/shared";
import { ExternalLink } from "lucide-react";

import { cn } from "@/lib/utils.ts";

/** A service's own documentation of its MCP server, in a new tab (FR-339). */
export function DocsLink({
  entry,
  className,
}: {
  entry: Pick<McpCatalogueEntry, "name" | "docs">;
  className?: string;
}) {
  return (
    <a
      href={entry.docs}
      target="_blank"
      rel="noreferrer"
      aria-label={`Docs for ${entry.name}, in a new tab`}
      className={cn(
        "inline-flex items-center gap-1 underline underline-offset-4",
        className,
      )}
    >
      Docs
      <ExternalLink aria-hidden className="size-3" />
    </a>
  );
}
