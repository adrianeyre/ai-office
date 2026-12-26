import { visibleText } from "@ai-office/shared";
import { useId } from "react";

import { Label } from "@/components/ui/label.tsx";

// Where a sign-in goes (MCP Servers PRD, FR-280): the host a token or an
// app's secret is sent to, beside the field it is typed in, and an agreement
// first where the server would send the Owner to another service to sign in.

/** The host of an address as typed so far; undefined until it has one. */
export const hostOf = (url: string): string | undefined => {
  try {
    const { host } = new URL(url.trim());
    return host === "" ? undefined : host;
  } catch {
    return undefined;
  }
};

/** Whether the Owner agrees to sign in at `host`, which is not the server's. */
export function SignInAt({
  host,
  agreed,
  onAgree,
}: {
  host: string;
  agreed: boolean;
  onAgree: (agreed: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2 rounded-lg bg-tone-warning p-3 text-sm text-tone-warning-foreground">
      <input
        id={id}
        type="checkbox"
        className="mt-0.5 size-4 shrink-0"
        checked={agreed}
        onChange={(event) => {
          onAgree(event.target.checked);
        }}
      />
      <Label htmlFor={id} className="block leading-5 break-words">
        I know this server signs in at {visibleText(host)}
      </Label>
    </div>
  );
}
