import {
  mcpErrorKinds,
  mcpErrorWords,
  mcpGalleryEntry,
  mcpRefusalNames,
  mcpServerStateNames,
  type McpAccess,
  type McpCall,
  type McpCaller,
  type McpErrorKind,
  type McpServer,
  type McpServerState,
} from "@ai-office/shared";
import {
  Bot,
  CalendarDays,
  CircleCheck,
  CirclePause,
  CircleX,
  FolderOpen,
  GitPullRequest,
  KeyRound,
  ListTodo,
  LoaderCircle,
  LogIn,
  Mail,
  MessagesSquare,
  NotebookText,
  Plug,
  SquareKanban,
  Timer,
  UserRoundCog,
  type LucideIcon,
} from "lucide-react";

import { Badge, type BadgeTone } from "@/components/ui/badge.tsx";
import { cn } from "@/lib/utils.ts";

// How servers, callers and states look on the MCP Servers page: each state
// has its own colour, icon and words (FR-299), so none is told by its
// colour alone. The services' icons are plain ones, not their logos.

export interface StateLook {
  readonly icon: LucideIcon;
  readonly tone: BadgeTone;
  /** The state's colour as ink on a card. */
  readonly ink: string;
}

export const stateLooks: Readonly<Record<McpServerState, StateLook>> = {
  working: { icon: CircleCheck, tone: "success", ink: "text-mcp-working" },
  slow: { icon: Timer, tone: "warning", ink: "text-mcp-slow" },
  sign_in_needed: { icon: LogIn, tone: "violet", ink: "text-mcp-sign-in" },
  not_working: { icon: CircleX, tone: "danger", ink: "text-mcp-broken" },
  paused: { icon: CirclePause, tone: "neutral", ink: "text-muted-foreground" },
  checking: { icon: LoaderCircle, tone: "info", ink: "text-mcp-checking" },
};

export function StateBadge({ state }: { state: McpServerState }) {
  const { icon: Icon, tone } = stateLooks[state];
  return (
    <Badge tone={tone} data-state={state}>
      <Icon
        aria-hidden
        className={cn(state === "checking" && "animate-spin")}
      />
      {mcpServerStateNames[state]}
    </Badge>
  );
}

const serviceIcons: Readonly<Partial<Record<string, LucideIcon>>> = {
  slack: MessagesSquare,
  gmail: Mail,
  "google-drive": FolderOpen,
  "google-calendar": CalendarDays,
  github: GitPullRequest,
  notion: NotebookText,
  linear: ListTodo,
  atlassian: SquareKanban,
};

export function ServiceIcon({
  service,
  className,
}: {
  service: string | null;
  className?: string;
}) {
  const known = mcpGalleryEntry(service)?.id;
  const Icon = (known === undefined ? undefined : serviceIcons[known]) ?? Plug;
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-secondary-foreground",
        className,
      )}
    >
      <Icon className="size-4" />
    </span>
  );
}

/** A Manager, another Agent, or an API key. */
export function CallerIcon({
  caller,
  className,
}: {
  caller: Pick<McpCaller, "kind" | "role">;
  className?: string;
}) {
  const Icon =
    caller.kind === "key"
      ? KeyRound
      : caller.role === "Manager"
        ? UserRoundCog
        : Bot;
  return <Icon aria-hidden className={cn("size-4 shrink-0", className)} />;
}

/** What a caller is, in a few words: "Coder on Web shop", "API key". */
export const callerAbout = (caller: McpCaller): string =>
  caller.kind === "key"
    ? "API key"
    : `${caller.contractor ? "Contractor, " : ""}${caller.role ?? "Agent"} on ${
        caller.floorName ?? "a Floor"
      }`;

export const signedIn = (server: McpServer): boolean =>
  server.auth === "none" || server.signedIn;

const outcomeWords: Readonly<Record<McpCall["outcome"], string>> = {
  waiting: "Waiting for you",
  ok: "Worked",
  tool_error: "The tool said it failed",
  failed: "Went wrong",
  refused: "Refused",
  not_answered: "Not answered in time",
};

/** How a call went, in a few words, for its server's name. */
export function outcomeText(
  call: Pick<McpCall, "outcome" | "refusal" | "errorKind">,
  serverName: string,
): string {
  if (call.refusal !== null) {
    return mcpRefusalNames[call.refusal];
  }
  if (call.outcome === "failed" && call.errorKind !== null) {
    return mcpErrorWords(call.errorKind, serverName).what;
  }
  return outcomeWords[call.outcome];
}

/** Where a call broke, for people (FR-304). */
export const placeWords = {
  caller: "It stopped at the caller",
  ai_office: "It stopped at AI Office",
  server: "It stopped at the server",
} as const;

/** What broke a line, as a sentence. */
export function faultText(
  fault: NonNullable<McpAccess["fault"]>,
  serverName: string,
): string {
  if (fault.refusal !== null) {
    return `${mcpRefusalNames[fault.refusal]}.`;
  }
  return mcpErrorWords(fault.errorKind ?? "internal", serverName).what;
}

/** The words a sentence about the server's error starts with. */
export const errorWordsOf = (kind: McpErrorKind, name: string) =>
  mcpErrorWords(mcpErrorKinds.includes(kind) ? kind : "internal", name);

const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
});
const day = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/** A moment: its time today, or its day and time. */
export function whenText(iso: string, now = new Date()): string {
  const at = new Date(iso);
  return at.toDateString() === now.toDateString()
    ? clock.format(at)
    : day.format(at);
}

/** How long an answer took: "320 ms", "6.2 s". */
export const tookText = (ms: number): string =>
  ms < 1000 ? `${String(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${String(count)} ${count === 1 ? one : many}`;

/** "Ada", "Ada and Grace", "Ada, Grace and 3 more". */
export function namesText(names: readonly string[], most = 4): string {
  if (names.length <= 1) {
    return names[0] ?? "nobody";
  }
  const shown =
    names.length > most ? names.slice(0, most - 1) : names.slice(0, -1);
  const rest = names.length - shown.length;
  return `${shown.join(", ")} and ${rest === 1 ? (names.at(-1) ?? "") : `${String(rest)} more`}`;
}
