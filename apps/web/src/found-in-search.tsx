import {
  foundConversationSchema,
  noticeSchema,
  type FoundChat,
} from "@ai-office/shared";
import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, type ReactNode } from "react";

import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { cn } from "@/lib/utils.ts";

import { ApiRequestError, getJson } from "./api.ts";

// What Office Search opens (Office search PRD, FR-359): a chat at the
// message found, though the conversation was cleared or moved on long ago;
// a Notice closed since; and a page at the setting or card its address
// names.

/** Takes the keyboard and the screen to what was found, once it is shown. */
const useFoundElement = <T extends HTMLElement>(shown: boolean) => {
  const element = useRef<T>(null);
  useEffect(() => {
    if (shown) {
      element.current?.scrollIntoView({ block: "center" });
      element.current?.focus({ preventScroll: true });
    }
  }, [shown]);
  return element;
};

const Problem = ({ error, what }: { error: Error; what: string }) => (
  <p role="alert" className="text-sm text-destructive">
    {error instanceof ApiRequestError && error.status === 404
      ? `That ${what} is not kept any more.`
      : `The ${what} could not be loaded.`}
  </p>
);

/** A chat's message with those around it, in place of the chat as it is now. */
export function FoundMessage({
  chat,
  id,
  name,
  floorId,
  onBack,
}: {
  readonly chat: FoundChat;
  readonly id: number;
  /** Who the Owner was talking with. */
  readonly name: string;
  /** The Floor whose chat it is to be in; null for the Terminal. */
  readonly floorId: string | null;
  readonly onBack: () => void;
}) {
  const { data, error } = useQuery({
    queryKey: ["office-search", "message", chat, id],
    queryFn: () =>
      getJson(
        `/api/search/messages/${chat}/${String(id)}`,
        foundConversationSchema,
      ),
    retry: false,
  });
  const elsewhere = data !== undefined && data.floorId !== floorId;
  const found = useFoundElement<HTMLLIElement>(data !== undefined);
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>The message you searched for</h2>
        </CardTitle>
        <CardDescription>With the messages around it.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Button variant="outline" size="sm" onClick={onBack}>
          Back to the chat
        </Button>
        {error !== null && <Problem error={error} what="message" />}
        {elsewhere && (
          <p role="alert" className="text-sm text-destructive">
            That message is not in this chat.
          </p>
        )}
        {data !== undefined && !elsewhere && (
          <ol aria-label="Messages" className="space-y-3">
            {data.messages.map((message) => (
              <li
                key={message.id}
                {...(message.id === id && {
                  ref: found,
                  tabIndex: -1,
                  "aria-current": "true" as const,
                })}
                className={cn(
                  "rounded-lg border p-3 text-sm outline-none",
                  message.byOwner && "bg-muted",
                  message.id === id && "ring-[3px] ring-ring/50",
                )}
              >
                <p className="text-xs text-muted-foreground">
                  {message.byOwner ? "You" : name} ·{" "}
                  <time dateTime={message.at}>
                    {new Date(message.at).toLocaleString("en-GB", {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </time>
                </p>
                <p className="mt-1 break-words whitespace-pre-wrap">
                  {message.text}
                </p>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}

/** A Notice that is not on the Notice Board now: closed, or gone. */
export function FoundNotice({ id }: { readonly id: string }) {
  const { data, error } = useQuery({
    queryKey: ["office-search", "notice", id],
    queryFn: () =>
      getJson(`/api/search/notices/${encodeURIComponent(id)}`, noticeSchema),
    retry: false,
  });
  const found = useFoundElement<HTMLElement>(data !== undefined);
  if (error !== null) {
    return <Problem error={error} what="Notice" />;
  }
  if (data === undefined) {
    return null;
  }
  const closedAt = data.dismissedAt ?? data.actedAt;
  return (
    <article
      ref={found}
      tabIndex={-1}
      aria-label="The Notice you searched for"
      className="space-y-2 rounded-xl border bg-card p-4 text-sm outline-none ring-[3px] ring-ring/50"
    >
      <h2 className="text-base font-medium">{data.title}</h2>
      <p className="text-xs text-muted-foreground">
        Raised {new Date(data.createdAt).toLocaleString("en-GB")}
        {closedAt !== null &&
          ` · ${data.dismissedAt === null ? "Acted on" : "Dismissed"} ${new Date(closedAt).toLocaleString("en-GB")}`}
      </p>
      {data.positions.map(({ label, text }) => (
        <p key={label} className="break-words whitespace-pre-wrap">
          <strong>{label}:</strong> {text}
        </p>
      ))}
      {data.details !== null && (
        <p className="break-words whitespace-pre-wrap">{data.details}</p>
      )}
      {data.issue !== null && (
        <a
          href={data.issue.url}
          target="_blank"
          rel="noreferrer"
          className="underline"
        >
          Issue #{data.issue.number}
        </a>
      )}
    </article>
  );
}

/** How long a page may take to show what its address names. */
const showWithinMs = 10_000;

/**
 * Brings what the address names with `#id` into view and gives it the
 * keyboard, once the page has loaded it: a setting, or a card.
 */
export function useAddressedElement(): void {
  const { hash, key } = useRouterState({
    select: ({ location }) => ({
      hash: location.hash,
      key: location.state.key ?? location.href,
    }),
    structuralSharing: true,
  });
  useEffect(() => {
    if (hash === "") {
      return;
    }
    const bring = (): boolean => {
      const target = document.getElementById(hash);
      if (target === null) {
        return false;
      }
      if (target.tabIndex < 0 && !target.hasAttribute("tabindex")) {
        target.tabIndex = -1;
      }
      target.scrollIntoView({ block: "center" });
      target.focus({ preventScroll: true });
      return true;
    };
    if (bring()) {
      return;
    }
    const observer = new MutationObserver(() => {
      if (bring()) {
        stop();
      }
    });
    const stop = () => {
      observer.disconnect();
      clearTimeout(timer);
      window.removeEventListener("pointerdown", goneOn);
      window.removeEventListener("keydown", goneOn);
    };
    // The Owner has gone on to something else: not the very key press that
    // opened this, which may still be on its way up to the window.
    const from = performance.now();
    const goneOn = (event: Event) => {
      if (event.timeStamp > from) {
        stop();
      }
    };
    const timer = setTimeout(stop, showWithinMs);
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("pointerdown", goneOn);
    window.addEventListener("keydown", goneOn);
    return stop;
  }, [hash, key]);
}

/** A card on a settings page, by the id its address names it with. */
export function SettingsPlace({
  id,
  children,
}: {
  readonly id: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      id={id}
      tabIndex={-1}
      className="scroll-mt-4 rounded-xl outline-none empty:hidden focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      {children}
    </div>
  );
}
