import {
  telegramCodeSchema,
  telegramLinkSchema,
  type Connection,
  type TelegramCode,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import { LoadingMessage } from "@/components/ui/spinner.tsx";

import { getJson, readApiError, sendDelete, sendJson } from "./api.ts";
import { usePaidFeatureOn } from "./paid-features-card.tsx";
import { sessionQuery } from "./session.ts";

// Linking the Owner's Telegram account to their bot (Telegram PRD, FR-706
// to FR-708), on its Connection: make a code, send it to the bot, then
// confirm the account that sent it. Only then is a word of it read. The
// code is shown once, here, and what is linked can be unlinked at once.

const linkUrl = (connectionId: string): string =>
  `/api/connections/${encodeURIComponent(connectionId)}/telegram`;

export const telegramLinkQuery = (connectionId: string) =>
  queryOptions({
    queryKey: ["connections", connectionId, "telegram"],
    queryFn: () => getJson(linkUrl(connectionId), telegramLinkSchema),
    // While a code waits to be sent, so the account shows as it comes.
    refetchInterval: ({ state }) =>
      state.data?.linked === null && state.data.codeExpiresAt !== null
        ? 3000
        : false,
  });

const time = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** Who the bot is linked to, and how to change that. */
export function TelegramLinkPanel({ connection }: { connection: Connection }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const link = useQuery(telegramLinkQuery(connection.id));
  const on = usePaidFeatureOn("telegram");
  const [code, setCode] = useState<TelegramCode>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const url = linkUrl(connection.id);
  const csrfToken = session?.csrfToken;
  const disabled = busy || csrfToken === undefined;

  const run = async (
    request: () => Promise<Response>,
    fallback: string,
    then?: (response: Response) => Promise<void>,
  ): Promise<void> => {
    setBusy(true);
    setProblem(undefined);
    try {
      const response = await request();
      if (!response.ok) {
        const { problems, message } = await readApiError(response);
        setProblem(problems?.join(" ") ?? message ?? fallback);
        return;
      }
      setCode(undefined);
      setConfirming(false);
      await then?.(response);
      await queryClient.invalidateQueries({ queryKey: ["connections"] });
      await queryClient.invalidateQueries({ queryKey: ["paid-features"] });
    } catch {
      setProblem(fallback);
    } finally {
      setBusy(false);
    }
  };

  if (link.isError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        Who this bot is linked to could not be loaded.
      </p>
    );
  }
  if (link.data === undefined) {
    return <LoadingMessage className="text-sm">Loading…</LoadingMessage>;
  }
  const { linked, offered, codeExpiresAt, ignored } = link.data;
  return (
    <section
      aria-label="Your Telegram account"
      className="space-y-3 rounded-md border p-3 text-sm"
    >
      <h3 className="font-medium">Your Telegram account</h3>
      {linked !== null ? (
        <>
          <p>
            Linked to <strong>{linked.name}</strong> since{" "}
            {new Date(linked.since).toLocaleDateString()}. Only that account, in
            its private chat with the bot, is read.
          </p>
          {!on && (
            <p>
              Telegram is turned off, so nothing is read or sent. Turn it on
              under{" "}
              <Link
                to="/general-settings"
                className="font-medium underline underline-offset-4"
              >
                Paid Features
              </Link>
              .
            </p>
          )}
          {confirming ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="w-full font-medium">
                Unlink {linked.name}? Its next message does nothing, and what
                waits to be sent there is dropped.
              </p>
              <Button
                size="sm"
                variant="destructive"
                disabled={disabled}
                onClick={() =>
                  void run(
                    () => sendDelete(url, csrfToken),
                    "The account was not unlinked.",
                  )
                }
              >
                Yes, unlink it
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setConfirming(false);
                }}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setConfirming(true);
              }}
            >
              Unlink
            </Button>
          )}
        </>
      ) : offered !== null ? (
        <div className="space-y-2">
          <p role="status">
            <strong>{offered.name}</strong> (Telegram number {offered.userId})
            sent the code. Is that you? Once linked, it can ask your Managers
            for work and answer their questions.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={disabled}
              onClick={() =>
                void run(
                  () =>
                    sendJson(
                      "POST",
                      `${url}/confirm`,
                      { userId: offered.userId },
                      csrfToken,
                    ),
                  "The account was not linked.",
                )
              }
            >
              Yes, link this account
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() =>
                void run(
                  () => sendJson("POST", `${url}/refuse`, {}, csrfToken),
                  "The account was not refused.",
                )
              }
            >
              No, that is not me
            </Button>
          </div>
        </div>
      ) : (
        <>
          {code !== undefined && codeExpiresAt !== null ? (
            <div role="status" className="space-y-1">
              <p>
                Send this to <strong>@{code.bot}</strong> in Telegram, in a
                private chat, by {time(code.expiresAt)}. It works once.
              </p>
              <p className="font-mono text-lg tracking-widest">{code.code}</p>
              <p className="text-muted-foreground">
                The account that sends it shows here, for you to confirm.
              </p>
            </div>
          ) : (
            <p>
              No account is linked, so nobody&apos;s messages are read. Make a
              code, and send it to the bot from your own account.
            </p>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() =>
              void run(
                () => sendJson("POST", `${url}/code`, {}, csrfToken),
                "No code was made.",
                async (response) => {
                  setCode(telegramCodeSchema.parse(await response.json()));
                },
              )
            }
          >
            {code === undefined ? "Make a code" : "Make another code"}
          </Button>
        </>
      )}
      {link.data.problem !== null && (
        <p className="text-destructive">{link.data.problem}</p>
      )}
      {ignored > 0 && (
        <p className="text-muted-foreground">
          {ignored === 1
            ? "1 message from anyone else was dropped, unread and unanswered."
            : `${String(ignored)} messages from anyone else were dropped, unread and unanswered.`}
        </p>
      )}
      {problem !== undefined && (
        <p role="alert" className="text-destructive">
          {problem}
        </p>
      )}
    </section>
  );
}
