import { cn } from "@/lib/utils.ts";

import { lineDiff } from "./line-diff.ts";

/** `after` against `before`, line by line. */
export function LineDifference({
  label,
  before,
  after,
}: {
  label: string;
  before: string;
  after: string;
}) {
  const lines = lineDiff(before, after);
  return (
    // Long lines scroll, so the keyboard has to reach it (WCAG 2.1.1).
    <pre
      role="region"
      tabIndex={0}
      aria-label={label}
      className="max-h-96 overflow-auto rounded bg-muted p-3 font-mono text-xs whitespace-pre"
    >
      {lines.map(({ kind, text }, index) => {
        const Line =
          kind === "added" ? "ins" : kind === "removed" ? "del" : "span";
        return (
          <Line
            key={index}
            className={cn(
              "block no-underline",
              kind === "added" &&
                "bg-tone-success text-tone-success-foreground",
              kind === "removed" &&
                "bg-tone-danger text-tone-danger-foreground",
            )}
          >
            {kind === "added" ? "+ " : kind === "removed" ? "- " : "  "}
            {text}
          </Line>
        );
      })}
    </pre>
  );
}
