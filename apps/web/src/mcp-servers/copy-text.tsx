import { Check, Copy } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button.tsx";

/** Something to paste elsewhere, with a button that copies it. */
export function CopyText({ text, what }: { text: string; what: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-start gap-2 rounded-md bg-muted p-2">
      <code className="min-w-0 flex-1 self-center text-xs break-words whitespace-pre-line">
        {text}
      </code>
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-label={`Copy ${what}`}
        onClick={() => {
          void navigator.clipboard.writeText(text).then(
            () => {
              setCopied(true);
            },
            () => {
              setCopied(false);
            },
          );
        }}
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
      </Button>
    </div>
  );
}
