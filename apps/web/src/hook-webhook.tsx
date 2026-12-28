import {
  defaultHookWebhookHeader,
  hookWebhookInputSchema,
  maxHookWebhookBytes,
  savedHookWebhookSchema,
  type Hook,
  type HookList,
} from "@ai-office/shared";
import { useQuery } from "@tanstack/react-query";
import { useState, type SyntheticEvent } from "react";

import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";

import { readApiError, sendJson } from "./api.ts";
import { CopyText } from "./mcp-servers/copy-text.tsx";
import { usePaidFeatureOn } from "./paid-features-card.tsx";
import { sessionQuery } from "./session.ts";

// A Hook that a webhook starts, in the Hooks card (Webhook Hooks PRD,
// FR-748 to FR-750 and FR-756; ADR 0044): its address, how to sign, when
// the last one came and why the last refused one was. A secret AI Office
// made is shown once, as it is made. Nothing a webhook said is shown here:
// the card is not told it.

type From = "kept" | "made" | "owner";

const time = (at: string): string => new Date(at).toLocaleString();

function SecretForm({
  hook,
  url,
  onSaved,
  onCancel,
}: {
  hook: Hook;
  url: string;
  onSaved: (list: HookList, secret: string | null) => void;
  /** Absent while it has no secret: there is nothing to go back to. */
  onCancel?: () => void;
}) {
  const { data: session } = useQuery(sessionQuery);
  const has = hook.webhook !== null;
  const [header, setHeader] = useState(
    hook.webhook?.header ?? defaultHookWebhookHeader,
  );
  const [from, setFrom] = useState<From>(has ? "kept" : "made");
  const [value, setValue] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const id = (field: string) => `hook-${String(hook.id)}-webhook-${field}`;

  const save = async (event: SyntheticEvent) => {
    event.preventDefault();
    const parsed = hookWebhookInputSchema.safeParse({
      header,
      secret: from === "owner" ? { from, value } : { from },
    });
    if (!parsed.success) {
      setProblems(parsed.error.issues.map(({ message }) => message));
      return;
    }
    setBusy(true);
    setProblems([]);
    const response = await sendJson(
      "PUT",
      `${url}/webhook`,
      parsed.data,
      session?.csrfToken,
    );
    setBusy(false);
    if (!response.ok) {
      const refused = await readApiError(response);
      setProblems(
        refused.problems ?? [refused.message ?? "The webhook was not saved."],
      );
      return;
    }
    const saved = savedHookWebhookSchema.parse(await response.json());
    onSaved(saved.hooks, saved.secret);
  };

  const choices: readonly { from: From; label: string }[] = [
    ...(has ? [{ from: "kept" as const, label: "Keep the one it has" }] : []),
    { from: "made", label: "Have AI Office make one" },
    { from: "owner", label: "Enter the one the service gives" },
  ];

  return (
    <form
      noValidate
      aria-label={`Webhook of ${hook.name}`}
      className="grid gap-3 rounded-lg border p-3"
      onSubmit={(event) => void save(event)}
    >
      <div className="grid gap-1">
        <Label htmlFor={id("header")}>Header the signature comes in</Label>
        <Input
          id={id("header")}
          value={header}
          maxLength={100}
          spellCheck={false}
          autoComplete="off"
          aria-describedby={id("header-hint")}
          onChange={(event) => {
            setHeader(event.target.value);
          }}
        />
        <p id={id("header-hint")} className="text-xs text-muted-foreground">
          The service&apos;s own documentation names it.
        </p>
      </div>
      <fieldset className="grid gap-2">
        <legend className="text-sm font-medium">Secret it signs with</legend>
        {choices.map((choice) => (
          <label
            key={choice.from}
            className="flex items-center gap-2 text-sm pointer-coarse:min-h-11"
          >
            <input
              type="radio"
              name={id("from")}
              checked={from === choice.from}
              onChange={() => {
                setFrom(choice.from);
              }}
            />
            {choice.label}
          </label>
        ))}
      </fieldset>
      {from === "owner" && (
        <div className="grid gap-1">
          <Label htmlFor={id("secret")}>Secret</Label>
          <Input
            id={id("secret")}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={value}
            aria-describedby={id("secret-hint")}
            onChange={(event) => {
              setValue(event.target.value);
            }}
          />
          <p id={id("secret-hint")} className="text-xs text-muted-foreground">
            Stored encrypted. It is never shown again, here or anywhere.
          </p>
        </div>
      )}
      {problems.length > 0 && (
        <ul role="alert" className="list-disc pl-5 text-sm text-destructive">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={busy || session === undefined}
        >
          Save webhook
        </Button>
        {onCancel !== undefined && (
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

/** How to sign, with a command that tries it. */
function HowToSign({ url, header }: { url: string; header: string }) {
  const command = [
    `SECRET='the secret'`,
    `BODY='{"job":"nightly","result":"failed"}'`,
    `SIGNATURE=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.*= *//')`,
    `curl -X POST '${url}' -H 'Content-Type: application/json' -H "${header}: sha256=$SIGNATURE" -d "$BODY"`,
  ].join("\n");
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground pointer-coarse:min-h-11">
        How to sign
      </summary>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-2 pt-2">
        <p>
          The service posts JSON or text, at most{" "}
          {String(maxHookWebhookBytes / 1024)} KB. In the {header} header it
          sends the HMAC-SHA256 of the body, exactly as sent, made with the
          secret: in hex or base64, with or without a prefix such as sha256=.
          The same signature twice within 24 hours starts one run. A right one
          is answered 202, whatever comes of it.
        </p>
        <pre
          aria-label="A command that sends one"
          tabIndex={0}
          className="max-h-64 overflow-auto rounded bg-muted p-2 text-xs"
        >
          {command}
        </pre>
      </div>
    </details>
  );
}

export function HookWebhookPanel({
  hook,
  url,
  archived,
  onChanged,
}: {
  hook: Hook;
  /** The Hook's own route. */
  url: string;
  archived: boolean;
  onChanged: (list: HookList) => void;
}) {
  const on = usePaidFeatureOn("webhook_hooks");
  const [editing, setEditing] = useState(false);
  const [made, setMade] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const { webhook } = hook;

  const saved = (list: HookList, secret: string | null) => {
    setEditing(false);
    setMade(secret);
    setSaid("The webhook is saved.");
    onChanged(list);
  };

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
      {!on && (
        <p className="text-sm">
          Webhook Hooks are off, so every webhook is refused. Turn them on in{" "}
          <a className="underline" href="/general-settings#paid-features">
            Paid Features
          </a>
          .
        </p>
      )}
      {webhook === null ? (
        <p className="text-sm">
          No webhook can start it yet. Give it a secret to sign with, and it
          gets its address.
        </p>
      ) : (
        <>
          <dl className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-x-3 gap-y-1 text-sm sm:grid-cols-[auto_minmax(0,1fr)]">
            <dt className="text-muted-foreground">Address</dt>
            <dd className="min-w-0">
              <CopyText
                text={webhook.url}
                what={`the address of ${hook.name}`}
              />
            </dd>
            <dt className="text-muted-foreground">Signature in</dt>
            <dd className="break-all">{webhook.header}</dd>
            <dt className="text-muted-foreground">Last delivery</dt>
            <dd>
              {webhook.lastDeliveryAt === null
                ? "None yet"
                : time(webhook.lastDeliveryAt)}
            </dd>
            <dt className="text-muted-foreground">Last refused</dt>
            <dd>
              {webhook.lastRefusedAt === null
                ? "None"
                : `${time(webhook.lastRefusedAt)}: ${webhook.lastRefusedReason ?? ""}`}
            </dd>
          </dl>
          <HowToSign url={webhook.url} header={webhook.header} />
        </>
      )}
      <p role="status" className="text-sm empty:hidden">
        {said}
      </p>
      {made !== null && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2 rounded-lg border p-3 text-sm">
          <p className="font-medium">
            Copy its secret now, and give it to the service. It is not shown
            again.
          </p>
          <CopyText text={made} what={`the secret of ${hook.name}`} />
          <div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setMade(null);
                setSaid("");
              }}
            >
              I have copied it
            </Button>
          </div>
        </div>
      )}
      {!archived &&
        (webhook === null || editing ? (
          <SecretForm
            hook={hook}
            url={url}
            onSaved={saved}
            {...(webhook === null
              ? {}
              : {
                  onCancel: () => {
                    setEditing(false);
                  },
                })}
          />
        ) : (
          <div>
            <Button
              size="sm"
              variant="outline"
              aria-label={`Change secret or header of ${hook.name}`}
              onClick={() => {
                setSaid("");
                setEditing(true);
              }}
            >
              Change secret or header
            </Button>
          </div>
        ))}
    </div>
  );
}
