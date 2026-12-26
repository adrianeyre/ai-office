import {
  maxPasskeys,
  passkeyInfoSchema,
  passkeyListSchema,
  passkeyNameSchema,
  passkeysUnavailableText,
  type PasskeyInfo,
  type PasskeyList,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fingerprint, Trash2 } from "lucide-react";
import { useState } from "react";

import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";

import { getJson, postJson, readApiError, sendJson } from "./api.ts";
import { Problems, problemsIn, problemsOf } from "./gateway-keys-card.tsx";
import { OwnerProofFields, useOwnerProof } from "./owner-proof.tsx";
import { ownerPasswordsQuery } from "./owner-passwords.tsx";
import { passkeyBrowser, passkeyProblem } from "./passkey-browser.ts";
import { sessionQuery } from "./session.ts";

// The Owner's Passkeys in API Key Management (FR-323 to FR-333), beside the
// passwords they sign in instead of. Adding or removing one needs a fresh
// proof of the Owner; renaming does not (FR-325). One made for another
// address is kept and says so (FR-332), and when this page cannot make one
// it says why (FR-331).

/** The Owner's Passkeys (`GET /api/passkeys`), never a key. */
export const passkeysQuery = queryOptions({
  queryKey: ["passkeys"],
  queryFn: () => getJson("/api/passkeys", passkeyListSchema),
});

/** Why this page cannot make a Passkey, if it cannot. */
function whyNotHere({ origin, unavailable }: PasskeyList): string | undefined {
  if (unavailable !== null) {
    return passkeysUnavailableText(unavailable, origin);
  }
  if (passkeyBrowser.origin() !== origin) {
    return `Passkeys are made for AI Office's address, ${origin}, and you opened it at ${passkeyBrowser.origin()}. Open it there to add one.`;
  }
  return passkeyBrowser.supported()
    ? undefined
    : "This browser cannot use passkeys.";
}

function RenamePasskey({ passkey }: { passkey: PasskeyInfo }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const [name, setName] = useState(passkey.name);
  const [problems, setProblems] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [sending, setSending] = useState(false);
  const id = `passkey-${passkey.id}-name`;

  const rename = async () => {
    setSaved(false);
    const parsed = passkeyNameSchema.safeParse(name);
    if (!parsed.success) {
      setProblems(parsed.error.issues.map(({ message }) => message));
      return;
    }
    setProblems([]);
    setSending(true);
    const response = await sendJson(
      "PUT",
      `/api/passkeys/${encodeURIComponent(passkey.id)}`,
      { name: parsed.data },
      session?.csrfToken,
    );
    setSending(false);
    if (!response.ok) {
      setProblems(await problemsOf(response, "The passkey was not renamed."));
      return;
    }
    setName(parsed.data);
    setSaved(true);
    await queryClient.invalidateQueries(passkeysQuery);
  };

  return (
    <form
      noValidate
      aria-label={`Rename ${passkey.name}`}
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        void rename();
      }}
    >
      <Label htmlFor={id}>Name</Label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={id}
          autoComplete="off"
          className="max-w-xs"
          value={name}
          onChange={(event) => {
            setSaved(false);
            setName(event.target.value);
          }}
        />
        <Button
          type="submit"
          variant="outline"
          pending={sending}
          disabled={
            sending || session === undefined || name.trim() === passkey.name
          }
        >
          {sending ? "Saving…" : "Save name"}
        </Button>
      </div>
      <Problems problems={problems} />
      {saved && (
        <p role="status" className="text-sm">
          Saved.
        </p>
      )}
    </form>
  );
}

/** Removes a Passkey, once the Owner proves who they are (FR-325). */
function RemovePasskey({
  passkey,
  last,
  onRemoved,
}: {
  passkey: PasskeyInfo;
  /** Whether it is the only one, so sign-in goes back to the password. */
  last: boolean;
  onRemoved: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const proof = useOwnerProof();
  const [open, setOpen] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [sending, setSending] = useState(false);

  const remove = async () => {
    setProblems([]);
    if (!proof.ready()) {
      return;
    }
    setSending(true);
    const response = await postJson(
      `/api/passkeys/${encodeURIComponent(passkey.id)}/remove`,
      proof.proof,
      session?.csrfToken,
    );
    setSending(false);
    if (!response.ok) {
      const error = await readApiError(response);
      if (!proof.refused(error)) {
        setProblems(problemsIn(error, "The passkey was not removed."));
      }
      return;
    }
    onRemoved(
      `Removed ${passkey.name}. ${
        last
          ? "It was your last passkey, so you sign in with your password again. "
          : ""
      }Your device may still offer it: delete it there too.`,
    );
    await queryClient.invalidateQueries(passkeysQuery);
    // Removing the Passkey this session signed in with ends it.
    await queryClient.invalidateQueries(sessionQuery);
  };

  if (!open) {
    return (
      <Button
        size="sm"
        variant="outline"
        aria-label={`Remove ${passkey.name}`}
        onClick={() => {
          setOpen(true);
        }}
      >
        <Trash2 aria-hidden />
        Remove
      </Button>
    );
  }
  return (
    <form
      noValidate
      aria-label={`Remove ${passkey.name}`}
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void remove();
      }}
    >
      <p className="text-sm">
        It stops signing in, and every session it began is signed out
        {session?.passkeyId === passkey.id ? ", this one too" : ""}.
        {last &&
          " It is your last passkey: sign-in goes back to your password, which always works."}
      </p>
      <OwnerProofFields
        id={`passkey-${passkey.id}-remove`}
        reason="Removing a passkey changes how you sign in, so confirm it with the password you sign in with."
        state={proof}
      />
      <Problems problems={problems} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="sm"
          variant="destructive"
          pending={sending}
          disabled={sending || session === undefined || !proof.canProve}
        >
          {sending ? "Removing…" : "Remove passkey"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => {
            proof.reset();
            setProblems([]);
            setOpen(false);
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

function PasskeyCard({
  passkey,
  last,
  onRemoved,
}: {
  passkey: PasskeyInfo;
  last: boolean;
  onRemoved: (message: string) => void;
}) {
  const { data: session } = useQuery(sessionQuery);
  const { data: passwords } = useQuery(ownerPasswordsQuery);
  // Whose it is matters only when more than one person signs in.
  const person =
    passwords !== undefined && passwords.length > 1
      ? passwords.find(({ id, first }) =>
          passkey.passwordId === null ? first : id === passkey.passwordId,
        )?.name
      : undefined;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <h3>{passkey.name}</h3>
          <Badge tone={passkey.madeForThisAddress ? "neutral" : "warning"}>
            made for {passkey.madeFor}
          </Badge>
          {session?.passkeyId === passkey.id && (
            <Badge tone="outline">You are signed in with it</Badge>
          )}
        </CardTitle>
        <CardDescription>
          {person !== undefined && `Signs in as ${person} · `}
          Added {new Date(passkey.createdAt).toLocaleDateString()} ·{" "}
          {passkey.lastUsedAt === null
            ? "Never used"
            : `Last used ${new Date(passkey.lastUsedAt).toLocaleString()}`}
          {!passkey.madeForThisAddress &&
            " · It cannot sign in here, and works again if AI Office returns to that address."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <RenamePasskey passkey={passkey} />
        <RemovePasskey passkey={passkey} last={last} onRemoved={onRemoved} />
      </CardContent>
    </Card>
  );
}

/** Adds a Passkey: a proof, then the browser asks the authenticator. */
function AddPasskeyForm() {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const proof = useOwnerProof();
  const [name, setName] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [added, setAdded] = useState<string>();
  const [adding, setAdding] = useState(false);

  /** Adds it; resolves with what went wrong by the form, if anything did. */
  const add = async (called: string): Promise<string[]> => {
    const asked = await postJson(
      "/api/passkeys/options",
      proof.proof,
      session?.csrfToken,
    );
    if (!asked.ok) {
      const error = await readApiError(asked);
      return proof.refused(error)
        ? []
        : problemsIn(error, "The passkey was not added.");
    }
    // A code proves the Owner once, so another try asks again.
    proof.reset();
    let made: Awaited<ReturnType<typeof passkeyBrowser.create>>;
    try {
      made = await passkeyBrowser.create(await asked.json());
    } catch (error) {
      return [passkeyProblem(error, "adding")];
    }
    const response = await postJson(
      "/api/passkeys",
      { name: called, response: made },
      session?.csrfToken,
    );
    if (!response.ok) {
      return problemsOf(response, "The passkey was not added.");
    }
    const passkey = passkeyInfoSchema.parse(await response.json());
    setName("");
    setAdded(
      `Added ${passkey.name}. Choose “Sign in with a passkey” on the sign-in page to use it.`,
    );
    await queryClient.invalidateQueries(passkeysQuery);
    return [];
  };

  const submit = async () => {
    setAdded(undefined);
    const parsed = passkeyNameSchema.safeParse(name);
    if (!parsed.success) {
      setProblems(parsed.error.issues.map(({ message }) => message));
      return;
    }
    setProblems([]);
    if (!proof.ready()) {
      return;
    }
    setAdding(true);
    try {
      setProblems(await add(parsed.data));
    } finally {
      setAdding(false);
    }
  };

  return (
    <form
      noValidate
      aria-label="Add a passkey"
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="space-y-2">
        <Label htmlFor="new-passkey-name">Name</Label>
        <Input
          id="new-passkey-name"
          autoComplete="off"
          placeholder="Where it is kept, such as My phone"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </div>
      <OwnerProofFields
        id="new-passkey-proof"
        reason="A passkey is a new way to sign in, so confirm it with the password you sign in with."
        state={proof}
      />
      <Problems problems={problems} />
      {added !== undefined && (
        <p role="status" className="text-sm">
          {added}
        </p>
      )}
      <Button
        type="submit"
        pending={adding}
        disabled={adding || session === undefined || !proof.canProve}
      >
        <Fingerprint aria-hidden />
        {adding ? "Follow your browser…" : "Add passkey"}
      </Button>
    </form>
  );
}

/** Every Passkey, and a form to add one, or why this page cannot. */
export function Passkeys() {
  const { data: list, isError } = useQuery(passkeysQuery);
  const [removed, setRemoved] = useState<string>();
  const why = list === undefined ? undefined : whyNotHere(list);
  return (
    <section aria-labelledby="passkeys" className="space-y-4">
      <div className="space-y-1">
        <h2 id="passkeys" className="text-lg font-semibold">
          Passkeys
        </h2>
        <p className="text-sm text-muted-foreground">
          Sign in with a fingerprint, a face or a security key instead of a
          password and a code. A passkey works only at the address it was made
          for, so a look-alike page cannot use it. Your password always works
          too.
        </p>
      </div>
      {isError && (
        <p role="alert" className="text-sm text-destructive">
          The passkeys could not be loaded.
        </p>
      )}
      {removed !== undefined && (
        <p role="status" className="text-sm">
          {removed}
        </p>
      )}
      {list?.passkeys.map((passkey) => (
        <PasskeyCard
          key={passkey.id}
          passkey={passkey}
          last={list.passkeys.length === 1}
          onRemoved={setRemoved}
        />
      ))}
      {list !== undefined && (
        <Card>
          <CardHeader>
            <CardTitle>
              <h3>Add a passkey</h3>
            </CardTitle>
            <CardDescription>
              Kept on this device, on your phone or on a security key. You can
              have up to {maxPasskeys}.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {why !== undefined ? (
              <p role="note" className="text-sm">
                {why}
              </p>
            ) : list.passkeys.length >= maxPasskeys ? (
              <p role="note" className="text-sm">
                You have {maxPasskeys} passkeys, the most there may be. Remove
                one to add another.
              </p>
            ) : (
              <AddPasskeyForm />
            )}
          </CardContent>
        </Card>
      )}
    </section>
  );
}
