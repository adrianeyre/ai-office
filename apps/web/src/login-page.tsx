import {
  apiErrorCodes,
  apiKeyLoginRequestSchema,
  loginRequestSchema,
  loginResponseSchema,
  safeReturnPath,
  type PasskeyAssertion,
} from "@ai-office/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import { Fingerprint } from "lucide-react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import type { z } from "zod";

import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";

import { browser, postJson, readApiError } from "./api.ts";
import { CodeForm } from "./code-form.tsx";
import { passkeyBrowser, passkeyProblem } from "./passkey-browser.ts";
import { sessionLength } from "./session-length.ts";
import { fetchSession } from "./session.ts";
import { SignedOutFrame } from "./signed-out-frame.tsx";
import {
  forgetStillSignIn,
  readStillSignIn,
  type StillSignIn,
} from "./still-sign-in.ts";

type FormValues = z.infer<typeof loginRequestSchema>;

/**
 * The login page (PRD FR-2): the password, then, when TOTP is on (FR-3),
 * a code from the authenticator app or a recovery code. Or a Passkey, where
 * the browser has them, which needs neither (FR-398). Or an API key whose
 * access is the AI proxy and UI, made in API Key Management. Just
 * signed out everywhere, it says once what still signs in (A1-3).
 */
export function LoginPage({
  next: wanted,
}: {
  /** The page opened while signed out, to land on (Phone PRD, FR-527). */
  next?: string | undefined;
} = {}) {
  const next = safeReturnPath(wanted);
  // A link from another site, such as a notification in Slack, brings no
  // session cookie, so an Owner who is signed in lands here all the same:
  // asking from here says so, and they go straight on.
  useEffect(() => {
    if (next !== "/") {
      fetchSession().then(
        () => {
          browser.load(next);
        },
        () => {
          // Signed out: this is where they sign in.
        },
      );
    }
  }, [next]);
  const [step, setStep] = useState<"password" | "code" | "api-key">("password");
  const [notice, setNotice] = useState<string>();
  const [stillSignIn] = useState(readStillSignIn);
  useEffect(() => {
    forgetStillSignIn();
  }, []);

  if (step === "code") {
    const submitCode = async (code: string) => {
      const response = await postJson("/api/login/totp", { code });
      if (response.ok) {
        browser.load(next);
        return undefined;
      }
      const error = await readApiError(response);
      if (error.error === apiErrorCodes.signInExpired) {
        setNotice("That took too long. Enter the password again.");
        setStep("password");
        return undefined;
      }
      return error.message ?? "Signing in failed.";
    };
    return (
      <SignedOutFrame
        title="Sign in"
        description="Enter the code from your authenticator app."
      >
        <CodeForm
          id="code"
          label="Code"
          hint="Six digits from the app, or one of your recovery codes."
          submitLabel="Sign in"
          submittingLabel="Signing in…"
          acceptsRecoveryCode
          autoFocus
          onSubmit={submitCode}
        />
      </SignedOutFrame>
    );
  }
  if (step === "api-key") {
    return (
      <ApiKeyStep
        next={next}
        onPassword={() => {
          setStep("password");
        }}
      />
    );
  }
  return (
    <PasswordStep
      next={next}
      notice={notice}
      stillSignIn={stillSignIn}
      onSecondFactor={() => {
        setNotice(undefined);
        setStep("code");
      }}
      onApiKey={() => {
        setNotice(undefined);
        setStep("api-key");
      }}
    />
  );
}

/** Signing in with an API key that has UI access. */
function ApiKeyStep({
  next,
  onPassword,
}: {
  next: string;
  onPassword: () => void;
}) {
  const [problem, setProblem] = useState<string>();
  const {
    register,
    handleSubmit,
    resetField,
    setFocus,
    formState: { errors, isSubmitting },
  } = useForm<{ key: string }>({
    resolver: zodResolver(apiKeyLoginRequestSchema),
    defaultValues: { key: "" },
  });

  const onSubmit = async (values: { key: string }) => {
    setProblem(undefined);
    const response = await postJson("/api/login/api-key", values);
    if (response.ok) {
      browser.load(next);
      return;
    }
    const error = await readApiError(response);
    if (error.error === "setup_required") {
      browser.load("/setup");
      return;
    }
    setProblem(error.message ?? "Signing in failed.");
    resetField("key");
    setFocus("key");
  };

  return (
    <SignedOutFrame
      title="Sign in"
      description="Enter an API key with AI proxy and UI access."
    >
      <form
        noValidate
        aria-label="Sign in with an API key"
        className="space-y-4"
        onSubmit={(event) => void handleSubmit(onSubmit)(event)}
      >
        <div className="space-y-2">
          <Label htmlFor="api-key">API key</Label>
          <Input
            id="api-key"
            type="password"
            autoComplete="off"
            autoFocus
            aria-invalid={errors.key || problem ? true : undefined}
            {...register("key")}
          />
          {errors.key && (
            <p role="alert" className="text-sm text-destructive">
              Enter the API key.
            </p>
          )}
        </div>
        {problem !== undefined && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        <Button
          pending={isSubmitting}
          type="submit"
          className="w-full"
          disabled={isSubmitting}
        >
          {isSubmitting ? "Signing in…" : "Sign in"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="w-full"
          onClick={onPassword}
        >
          Use the password instead
        </Button>
      </form>
    </SignedOutFrame>
  );
}

/** What still signs in after signing out everywhere, by name. */
function StillSignInNotice({ stillSignIn }: { stillSignIn: StillSignIn }) {
  // Passkeys are named only where there are any; the others always are.
  const groups = [
    ["still-sign-in-passwords", "Owner passwords", stillSignIn.passwords],
    ...(stillSignIn.passkeys.length === 0
      ? []
      : ([
          ["still-sign-in-passkeys", "Passkeys", stillSignIn.passkeys],
        ] as const)),
    ["still-sign-in-api-keys", "API keys with UI access", stillSignIn.apiKeys],
  ] as const;
  return (
    <div role="status" className="mb-4 space-y-2 rounded-md border p-3 text-sm">
      <p className="font-medium">You are signed out everywhere.</p>
      <p>
        Signing out removes no password, passkey or API key. These still sign
        in:
      </p>
      {groups.map(([id, title, names]) => (
        <div key={id}>
          <p id={id} className="font-medium">
            {title}
          </p>
          {names.length === 0 ? (
            <p className="text-muted-foreground">None.</p>
          ) : (
            <ul aria-labelledby={id} className="list-disc pl-5">
              {names.map((name, index) => (
                <li key={`${String(index)}-${name}`}>{name}</li>
              ))}
            </ul>
          )}
        </div>
      ))}
      <p>Sign in and remove any you do not recognise in API Key Management.</p>
    </div>
  );
}

function PasswordStep({
  next,
  notice,
  stillSignIn,
  onSecondFactor,
  onApiKey,
}: {
  /** Where signing in leads. */
  next: string;
  notice: string | undefined;
  stillSignIn: StillSignIn | undefined;
  onSecondFactor: () => void;
  onApiKey: () => void;
}) {
  const [problem, setProblem] = useState<string | undefined>(notice);
  const [usingPasskey, setUsingPasskey] = useState(false);
  const {
    register,
    handleSubmit,
    resetField,
    setFocus,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(loginRequestSchema),
    defaultValues: { password: "" },
  });

  const onSubmit = async (values: FormValues) => {
    setProblem(undefined);
    const response = await postJson("/api/login", values);
    if (response.ok) {
      const body = loginResponseSchema.parse(await response.json());
      if ("secondFactor" in body) {
        onSecondFactor();
        return;
      }
      browser.load(next);
      return;
    }
    const error = await readApiError(response);
    if (error.error === "setup_required") {
      browser.load("/setup");
      return;
    }
    setProblem(error.message ?? "Signing in failed.");
    resetField("password");
    setFocus("password");
  };

  /** Signs in with a Passkey; resolves with what went wrong, if it did. */
  const signInWithPasskey = async (): Promise<string | undefined> => {
    const failed = "Signing in failed.";
    const asked = await postJson("/api/login/passkey/options", {});
    if (!asked.ok) {
      return (await readApiError(asked)).message ?? failed;
    }
    let answer: PasskeyAssertion;
    try {
      answer = await passkeyBrowser.get(await asked.json());
    } catch (error) {
      return passkeyProblem(error, "signing in");
    }
    const response = await postJson("/api/login/passkey", { response: answer });
    if (!response.ok) {
      return (await readApiError(response)).message ?? failed;
    }
    browser.load(next);
    return undefined;
  };
  const signInByPasskey = async () => {
    setProblem(undefined);
    setUsingPasskey(true);
    try {
      setProblem(await signInWithPasskey());
    } finally {
      setUsingPasskey(false);
    }
  };

  return (
    <SignedOutFrame title="Sign in" description="Enter the AI Office password.">
      {stillSignIn !== undefined && (
        <StillSignInNotice stillSignIn={stillSignIn} />
      )}
      <form
        noValidate
        className="space-y-4"
        onSubmit={(event) => void handleSubmit(onSubmit)(event)}
      >
        <div className="space-y-2">
          <Label htmlFor="password">Password</Label>
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            autoFocus
            aria-invalid={errors.password || problem ? true : undefined}
            {...register("password")}
          />
          {errors.password && (
            <p role="alert" className="text-sm text-destructive">
              Enter the password.
            </p>
          )}
        </div>
        {problem !== undefined && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        <Button
          pending={isSubmitting}
          type="submit"
          className="w-full"
          disabled={isSubmitting}
        >
          {isSubmitting ? "Signing in…" : "Sign in"}
        </Button>
        {passkeyBrowser.supported() && (
          <Button
            type="button"
            variant="outline"
            className="w-full"
            pending={usingPasskey}
            disabled={isSubmitting || usingPasskey}
            onClick={() => void signInByPasskey()}
          >
            <Fingerprint aria-hidden />
            {usingPasskey ? "Follow your browser…" : "Sign in with a passkey"}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          className="w-full"
          onClick={onApiKey}
        >
          Use an API key instead
        </Button>
        <p className="text-center text-xs text-muted-foreground">
          You stay signed in for {sessionLength}.
        </p>
      </form>
    </SignedOutFrame>
  );
}
