import type { ScreenLink } from "@ai-office/shared";
import { useRouter } from "@tanstack/react-router";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  type ReactNode,
} from "react";

import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/utils.ts";

import type { ManagerConversation } from "../manager-chat.tsx";
import {
  isStartingChoice,
  openSearch,
  takeFocus,
  useScreenView,
} from "./store.ts";

// What every part of the Manager Screen is built from (its PRD, FR-499,
// FR-503): the three layouts arrange the same parts, so a rule or a word
// changed here changes in all of them.

export interface ScreenContextValue {
  readonly floorId: string;
  /** Whether the screen is a phone's: one question at a time. */
  readonly phone: boolean;
  readonly conversation: ManagerConversation;
  /** Opens a path of AI Office: this screen's in place, others as pages. */
  readonly open: (href: string, options?: { readonly again?: boolean }) => void;
}

export const ScreenContext = createContext<ScreenContextValue | undefined>(
  undefined,
);

export function useScreenContext(): ScreenContextValue {
  const context = useContext(ScreenContext);
  if (context === undefined) {
    throw new Error("Only within the Manager Screen.");
  }
  return context;
}

/** Whether a link leaves AI Office. */
export const isExternal = (href: string): boolean => !href.startsWith("/");

/**
 * Opens a path of AI Office. One to this Floor's Manager Screen is opened
 * where it is, also in the 3D Office, so nothing the Owner wrote is lost.
 */
export function useOpenPath(floorId: string) {
  const router = useRouter();
  return (href: string, options: { readonly again?: boolean } = {}): void => {
    const url = new URL(href, "https://ai-office.invalid");
    const own = `/floors/${encodeURIComponent(floorId)}/manager`;
    if (url.pathname === own) {
      const start = url.searchParams.get("start");
      const session = Number(url.searchParams.get("session") ?? Number.NaN);
      const opened = openSearch(
        floorId,
        {
          decision: url.searchParams.get("decision") ?? undefined,
          start: isStartingChoice(start) ? start : undefined,
          issues: url.searchParams.get("issues") ?? undefined,
          session: Number.isSafeInteger(session) ? session : undefined,
        },
        options,
      );
      if (opened) {
        return;
      }
    }
    router.history.push(href);
  };
}

/** A link to a path of AI Office or a page elsewhere, drawn as a button. */
export function LinkButton({
  link,
  variant = "outline",
  again = false,
}: {
  link: ScreenLink | { readonly label: string; readonly href: string };
  variant?: "default" | "outline";
  again?: boolean;
}) {
  const { open } = useScreenContext();
  return (
    <Button asChild size="sm" variant={variant}>
      {isExternal(link.href) ? (
        <a href={link.href} target="_blank" rel="noreferrer">
          {link.label}
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      ) : (
        <a
          href={link.href}
          onClick={(event) => {
            if (!event.ctrlKey && !event.metaKey && !event.shiftKey) {
              event.preventDefault();
              open(link.href, { again });
            }
          }}
        >
          {link.label}
        </a>
      )}
    </Button>
  );
}

/** Takes the focus asked for by what the Owner just opened, if any was. */
export function useAskedFocus<T extends HTMLElement>(take = true) {
  const element = useRef<T>(null);
  // Every render: the same heading may be what the next question shows.
  useEffect(() => {
    if (take && element.current !== null && takeFocus()) {
      element.current.focus({ preventScroll: true });
      element.current.scrollIntoView({ block: "nearest" });
    }
  });
  return element;
}

/** The heading of what is open: focus moves to it as it is opened. */
export function FocusHeading({
  id,
  level = 2,
  take = true,
  className,
  children,
}: {
  id?: string;
  level?: 2 | 3;
  /** Whether it takes the focus, or a question's heading in it does. */
  take?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const ref = useAskedFocus<HTMLHeadingElement>(take);
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <Heading
      ref={ref}
      id={id}
      tabIndex={-1}
      className={cn(
        "rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
        level === 2 ? "text-lg font-semibold" : "font-medium",
        className,
      )}
    >
      {children}
    </Heading>
  );
}

/** What is open on the screen, with its heading and its way back. */
export function JobFrame({
  title,
  line,
  onClose,
  closeLabel = "Back to the start",
  takeHeadingFocus = true,
  children,
}: {
  title: ReactNode;
  line?: ReactNode;
  onClose?: (() => void) | undefined;
  closeLabel?: string;
  takeHeadingFocus?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      data-testid="screen-job"
      className="space-y-4 rounded-xl border bg-card p-4 shadow-sm"
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-0.5">
          <FocusHeading id={id} take={takeHeadingFocus}>
            {title}
          </FocusHeading>
          {line !== undefined && (
            <p className="text-sm text-muted-foreground">{line}</p>
          )}
        </div>
        {onClose !== undefined && (
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            {closeLabel}
          </Button>
        )}
      </header>
      {children}
    </section>
  );
}

export function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  );
}

/**
 * Why a button's message to the Manager was refused. The box says so where
 * it is under what sent it; side by side it is in another column.
 */
export function SendProblem() {
  const { conversation } = useScreenContext();
  const view = useScreenView((state) => state.view);
  const { problem } = conversation.sender;
  return problem === undefined || view !== "side" ? null : (
    <Problem>{problem}</Problem>
  );
}

export function Muted({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

/** One of a few answers, each with a line saying what it means. */
export function Options<Value extends string>({
  labelledBy,
  options,
  value,
  onChange,
}: {
  labelledBy: string;
  options: readonly {
    readonly value: Value;
    readonly title: string;
    readonly line?: string;
  }[];
  value: Value;
  onChange: (value: Value) => void;
}) {
  const name = useId();
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} className="grid gap-2">
      {options.map((option) => (
        <label
          key={option.value}
          className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm has-checked:border-primary has-checked:bg-accent has-checked:text-accent-foreground has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50"
        >
          <input
            type="radio"
            name={name}
            className="mt-0.5 size-4 shrink-0 outline-none"
            checked={value === option.value}
            onChange={() => {
              onChange(option.value);
            }}
          />
          <span className="min-w-0">
            <span className="block font-medium">{option.title}</span>
            {option.line !== undefined && (
              <span className="block opacity-80">{option.line}</span>
            )}
          </span>
        </label>
      ))}
    </div>
  );
}

export const textAreaClass =
  "block w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm";

/** An id of its own, also where the page is not served over HTTPS. */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0"));
  return [
    hex.slice(0, 4),
    hex.slice(4, 6),
    hex.slice(6, 8),
    hex.slice(8, 10),
    hex.slice(10),
  ]
    .map((part) => part.join(""))
    .join("-");
}
