import {
  callKindNames,
  callKinds,
  phoneInfoSchema,
  suggestedCallKinds,
  type CallKind,
  type Connection,
  type PhoneInfo,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState, type SyntheticEvent } from "react";

import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { LoadingMessage } from "@/components/ui/spinner.tsx";

import { getJson, readApiError, sendDelete, sendJson } from "./api.ts";
import { usePaidFeatureOn } from "./paid-features-card.tsx";
import { sessionQuery } from "./session.ts";

// The Owner's number, their Phone PIN and when AI Office may ring (Texts and
// calls PRD, FR-720 to FR-727, FR-736), on the Twilio Connection. A number
// counts only once the code sent to it is entered here, and is shown by its
// last three digits. The PIN is never shown again.

const phoneUrl = (connectionId: string): string =>
  `/api/connections/${encodeURIComponent(connectionId)}/phone`;

export const phoneQuery = (connectionId: string) =>
  queryOptions({
    queryKey: ["connections", connectionId, "phone"],
    queryFn: () => getJson(phoneUrl(connectionId), phoneInfoSchema),
  });

type Run = (
  request: () => Promise<Response>,
  fallback: string,
) => Promise<boolean>;

interface PartProps {
  readonly url: string;
  readonly info: PhoneInfo;
  readonly csrfToken: string | undefined;
  readonly disabled: boolean;
  readonly run: Run;
}

/** The number, and the code that confirms it (FR-721). */
function NumberPart({ url, info, csrfToken, disabled, run }: PartProps) {
  const id = useId();
  const [number, setNumber] = useState("");
  const [code, setCode] = useState("");
  const [changing, setChanging] = useState(false);
  const { number: kept, codeExpiresAt } = info;
  const waiting = kept?.confirmed === false && codeExpiresAt !== null;
  return (
    <div className="space-y-2">
      {kept !== null && (
        <p>
          The number ending <strong>{kept.hint}</strong>{" "}
          {kept.confirmed
            ? "is confirmed. AI Office texts and rings only this number."
            : "is not confirmed yet, so nothing is sent to it."}
        </p>
      )}
      {waiting && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event: SyntheticEvent) => {
            event.preventDefault();
            void run(
              () => sendJson("POST", `${url}/confirm`, { code }, csrfToken),
              "The number was not confirmed.",
            ).then((done) => {
              if (done) {
                setCode("");
              }
            });
          }}
        >
          <div className="space-y-1">
            <Label htmlFor={`${id}-code`}>The code we texted you</Label>
            <Input
              id={`${id}-code`}
              className="w-32"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              value={code}
              onChange={(event) => {
                setCode(event.currentTarget.value);
              }}
            />
          </div>
          <Button type="submit" size="sm" disabled={disabled}>
            Confirm the number
          </Button>
        </form>
      )}
      {kept === null || changing || !kept.confirmed ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event: SyntheticEvent) => {
            event.preventDefault();
            void run(
              () => sendJson("PUT", `${url}/number`, { number }, csrfToken),
              "No code was sent.",
            ).then((done) => {
              if (done) {
                setNumber("");
                setChanging(false);
              }
            });
          }}
        >
          <div className="space-y-1">
            <Label htmlFor={`${id}-number`}>
              {kept === null ? "Your mobile number" : "Another number"}
            </Label>
            <Input
              id={`${id}-number`}
              type="tel"
              autoComplete="tel"
              placeholder="+447700900123"
              required
              value={number}
              onChange={(event) => {
                setNumber(event.currentTarget.value);
              }}
            />
          </div>
          <Button type="submit" size="sm" variant="outline" disabled={disabled}>
            Text me a code
          </Button>
          <p className="w-full text-muted-foreground">
            With its country, such as +44. The code is one text on your Twilio
            account, even while Texts is off.
          </p>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setChanging(true);
            }}
          >
            Change the number
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() =>
              void run(
                () => sendDelete(`${url}/number`, csrfToken),
                "The number was not removed.",
              )
            }
          >
            Remove it
          </Button>
        </div>
      )}
    </div>
  );
}

/** The Phone PIN (FR-722). */
function PinPart({ url, info, csrfToken, disabled, run }: PartProps) {
  const id = useId();
  const [pin, setPin] = useState("");
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event: SyntheticEvent) => {
        event.preventDefault();
        void run(
          () => sendJson("PUT", `${url}/pin`, { pin }, csrfToken),
          "The PIN was not set.",
        ).then((done) => {
          if (done) {
            setPin("");
          }
        });
      }}
    >
      <div className="space-y-1">
        <Label htmlFor={`${id}-pin`}>
          {info.pinSet ? "A new Phone PIN" : "Phone PIN"}
        </Label>
        <Input
          id={`${id}-pin`}
          className="w-32"
          type="password"
          inputMode="numeric"
          autoComplete="off"
          maxLength={6}
          required
          value={pin}
          onChange={(event) => {
            setPin(event.currentTarget.value);
          }}
        />
      </div>
      <Button type="submit" size="sm" variant="outline" disabled={disabled}>
        {info.pinSet ? "Change the PIN" : "Set the PIN"}
      </Button>
      <p className="w-full text-muted-foreground">
        6 digits, asked for before a call says anything about your work. Use it
        for nothing else: Twilio handles it.
      </p>
    </form>
  );
}

/** What may ring and when, how often, and what each costs. */
function SettingsPart({ url, info, csrfToken, disabled, run }: PartProps) {
  const id = useId();
  const [kinds, setKinds] = useState<readonly CallKind[]>(info.callKinds);
  const [values, setValues] = useState({
    waitMinutes: String(info.waitMinutes),
    callsPerDay: String(info.callsPerDay),
    textsPerDay: String(info.textsPerDay),
    textPriceUsd: info.textPriceUsd === null ? "" : String(info.textPriceUsd),
    callMinutePriceUsd:
      info.callMinutePriceUsd === null ? "" : String(info.callMinutePriceUsd),
  });
  const field = (
    name: keyof typeof values,
    label: string,
    most: number,
    price = false,
  ) => (
    <div className="space-y-1">
      <Label htmlFor={`${id}-${name}`}>{label}</Label>
      <Input
        id={`${id}-${name}`}
        type="number"
        min={0}
        max={most}
        step={price ? "any" : 1}
        required={!price}
        value={values[name]}
        onChange={(event) => {
          const { value } = event.currentTarget;
          setValues((before) => ({ ...before, [name]: value }));
        }}
      />
    </div>
  );
  const priceOf = (text: string): number | null =>
    text.trim() === "" ? null : Number(text);
  return (
    <form
      className="space-y-3"
      onSubmit={(event: SyntheticEvent) => {
        event.preventDefault();
        void run(
          () =>
            sendJson(
              "PATCH",
              url,
              {
                callKinds: kinds,
                waitMinutes: Number(values.waitMinutes),
                callsPerDay: Number(values.callsPerDay),
                textsPerDay: Number(values.textsPerDay),
                textPriceUsd: priceOf(values.textPriceUsd),
                callMinutePriceUsd: priceOf(values.callMinutePriceUsd),
              },
              csrfToken,
            ),
          "The settings were not saved.",
        );
      }}
    >
      <fieldset className="space-y-2">
        <legend className="font-medium">Ring me for</legend>
        {callKinds.map((kind) => (
          <div key={kind} className="flex items-center gap-2">
            <input
              id={`${id}-${kind}`}
              type="checkbox"
              className="size-4"
              checked={kinds.includes(kind)}
              onChange={(event) => {
                const { checked } = event.currentTarget;
                setKinds((before) =>
                  checked
                    ? [...before, kind]
                    : before.filter((each) => each !== kind),
                );
              }}
            />
            <Label htmlFor={`${id}-${kind}`}>
              {callKindNames[kind]}
              {suggestedCallKinds.includes(kind) && (
                <span className="font-normal text-muted-foreground">
                  suggested
                </span>
              )}
            </Label>
          </div>
        ))}
        <p className="text-muted-foreground">
          Only for the Floors above, and never in the quiet hours above.
        </p>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-3">
        {field("waitMinutes", "Ring after, in minutes", 240)}
        {field("callsPerDay", "Calls a day, at most", 50)}
        {field("textsPerDay", "Texts a day, at most", 200)}
        {field("textPriceUsd", "Price of a text, US$", 10, true)}
        {field("callMinutePriceUsd", "Price of a minute's call, US$", 10, true)}
      </div>
      <p className="text-muted-foreground">
        The prices are on Twilio&apos;s price list for your country. They are
        only an estimate: what Twilio charges replaces them. A call lasts at
        most 5 minutes.
      </p>
      <Button type="submit" size="sm" disabled={disabled}>
        Save when to ring
      </Button>
    </form>
  );
}

/** Everything about the Owner's phone, on the Twilio Connection. */
export function PhonePanel({ connection }: { connection: Connection }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const phone = useQuery(phoneQuery(connection.id));
  const textsOn = usePaidFeatureOn("texts");
  const callsOn = usePaidFeatureOn("calls");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [said, setSaid] = useState<string>();
  const url = phoneUrl(connection.id);
  const csrfToken = session?.csrfToken;
  const disabled = busy || csrfToken === undefined;

  const run: Run = async (request, fallback) => {
    setBusy(true);
    setProblem(undefined);
    setSaid(undefined);
    try {
      const response = await request();
      if (!response.ok) {
        const { problems, message } = await readApiError(response);
        setProblem(problems?.join(" ") ?? message ?? fallback);
        return false;
      }
      queryClient.setQueryData(
        phoneQuery(connection.id).queryKey,
        phoneInfoSchema.parse(await response.json()),
      );
      setSaid("Done.");
      await queryClient.invalidateQueries({ queryKey: ["paid-features"] });
      return true;
    } catch {
      setProblem(fallback);
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (phone.isError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        Your number and when to ring could not be loaded.
      </p>
    );
  }
  if (phone.data === undefined) {
    return <LoadingMessage className="text-sm">Loading…</LoadingMessage>;
  }
  const part = { url, info: phone.data, csrfToken, disabled, run };
  const off = [...(textsOn ? [] : ["Texts"]), ...(callsOn ? [] : ["Calls"])];
  return (
    <section
      aria-label="Your phone"
      className="space-y-4 rounded-md border p-3 text-sm"
    >
      <h3 className="font-medium">Your phone</h3>
      {off.length > 0 && (
        <p>
          {off.join(" and ")} {off.length === 1 ? "is" : "are"} turned off. Turn{" "}
          {off.length === 1 ? "it" : "them"} on under{" "}
          <Link
            to="/general-settings"
            className="font-medium underline underline-offset-4"
          >
            Paid Features
          </Link>
          .
        </p>
      )}
      <NumberPart {...part} />
      <PinPart {...part} />
      <p>
        {phone.data.onlyTells ??
          "Calls can ask you a question and take your answer, once you enter your PIN."}
      </p>
      <SettingsPart {...part} />
      {phone.data.number?.confirmed === true && callsOn && (
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() =>
            void run(
              () => sendJson("POST", `${url}/test-call`, {}, csrfToken),
              "The test call was not placed.",
            )
          }
        >
          Place a test call
        </Button>
      )}
      {said !== undefined && <p role="status">{said}</p>}
      {problem !== undefined && (
        <p role="alert" className="text-destructive">
          {problem}
        </p>
      )}
    </section>
  );
}
