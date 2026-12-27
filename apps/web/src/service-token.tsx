import { serviceTokenSchema, type FloorService } from "@ai-office/shared";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";

import { useOwnerAction } from "./owner-action.ts";

/**
 * A service's token: given once, kept sealed and never shown again
 * (Production Watch PRD, FR-449; Staged Rollouts PRD, FR-506).
 */
export function ServiceTokenForm({
  floorId,
  service,
  hasToken,
  hint,
  onChanged,
}: {
  floorId: string;
  service: FloorService;
  hasToken: boolean;
  /** What the token must be allowed to do. */
  hint: string;
  onChanged: () => Promise<void>;
}) {
  const id = useId();
  const [token, setToken] = useState("");
  const { busy, problem, ready, run, send } = useOwnerAction();
  const url = `/api/floors/${encodeURIComponent(floorId)}/service-tokens/${service}`;
  const parsed = serviceTokenSchema.safeParse(token);
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        void run("save", async () => {
          await send("PUT", url, { token });
          setToken("");
          await onChanged();
        });
      }}
    >
      <Label htmlFor={id}>{hasToken ? "Replace the token" : "Token"}</Label>
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">
        {hasToken ? "A token is kept, sealed. " : ""}
        {hint} It is never shown again, and no Agent is given it.
      </p>
      <div className="flex max-w-xl flex-wrap gap-2">
        <Input
          id={id}
          type="password"
          autoComplete="off"
          aria-describedby={`${id}-hint`}
          className="min-w-0 flex-1 basis-60"
          value={token}
          onChange={(event) => {
            setToken(event.target.value);
          }}
        />
        <Button
          type="submit"
          disabled={!parsed.success || !ready || busy !== undefined}
        >
          {busy === "save" ? "Saving…" : "Save token"}
        </Button>
        {hasToken && (
          <Button
            type="button"
            variant="outline"
            disabled={!ready || busy !== undefined}
            onClick={() =>
              void run("remove", async () => {
                await send("DELETE", url);
                await onChanged();
              })
            }
          >
            Remove token
          </Button>
        )}
      </div>
      {token !== "" && !parsed.success && (
        <p className="text-sm text-destructive">
          {parsed.error.issues.map(({ message }) => message).join(" ")}
        </p>
      )}
      {problem !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
    </form>
  );
}
