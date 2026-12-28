import {
  csrfHeader,
  dictatedSchema,
  dictationSchema,
  maxDictationSeconds,
} from "@ai-office/shared";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { Mic, RotateCcw, Square, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/utils.ts";

import { getJson, readApiError } from "../api.ts";
import { sessionQuery } from "../session.ts";
import { withSaid } from "./insert.ts";
import {
  microphone,
  MicrophoneError,
  microphoneProblem,
  type Recording,
} from "./recorder.ts";

// The microphone beside a box the Owner writes in (Dictation PRD, FR-739 to
// FR-741, FR-745, FR-746). Pressed, it records, and says so; pressed again,
// or at 5 minutes, it stops, and the words arrive at the cursor. They are
// the Owner's to read and send: nothing here sends them, or reads a command
// in them. The recording is kept in memory until its text arrives, so that
// a failure can be tried again without speaking again, and is dropped when
// the box leaves the page. While Dictation cannot be used there is no
// button; its settings say why.

/** The Dictation settings (`GET /api/office/dictation`). */
export const dictationQuery = queryOptions({
  queryKey: ["office", "dictation"],
  queryFn: () => getJson("/api/office/dictation", dictationSchema),
});

type State =
  | { readonly is: "idle" }
  | { readonly is: "asking" }
  | { readonly is: "recording"; readonly seconds: number }
  | { readonly is: "working" }
  | { readonly is: "failed"; readonly why: string; readonly again: boolean };

const clock = (seconds: number): string =>
  `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, "0")}`;

/** The recording under way in this page, if any: there is one microphone. */
let endOther: (() => void) | undefined;

export interface DictationInto {
  readonly floorId: string;
  /** The box the words go in, and what is in it. */
  readonly box: RefObject<HTMLTextAreaElement | null>;
  readonly onText: (text: string, caret: number) => void;
  /** What is dictated, for the button's name: "your message". */
  readonly what: string;
}

/** Nothing to show: Dictation cannot be used here. */
const hidden = { button: null, status: null };

/**
 * The button, and what it is doing for under the box; both null while
 * Dictation cannot be used.
 */
export function useDictation({ floorId, box, onText, what }: DictationInto): {
  readonly button: ReactNode;
  readonly status: ReactNode;
} {
  const { data: session } = useQuery(sessionQuery);
  const { data: dictation } = useQuery(dictationQuery);
  const [state, setState] = useState<State>({ is: "idle" });
  /** What a screen reader is told; the rest is for the eye. */
  const [said, setSaid] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const recording = useRef<Recording>(undefined);
  /** What was said, until its text arrives. */
  const kept = useRef<() => Promise<Blob>>(undefined);
  const request = useRef<AbortController>(undefined);
  /** The press this is about: what an earlier one still does is ignored. */
  const turn = useRef(0);
  const put = useRef(onText);
  useEffect(() => {
    put.current = onText;
  });

  const drop = useCallback(() => {
    turn.current += 1;
    recording.current?.discard();
    recording.current = undefined;
    kept.current = undefined;
    request.current?.abort();
    request.current = undefined;
  }, []);
  const cancel = (words: string) => {
    drop();
    setState({ is: "idle" });
    setSaid(words);
    button.current?.focus();
  };

  // Leaving the page, or this box, drops it all (FR-740).
  useEffect(() => {
    const leave = () => {
      drop();
      setState({ is: "idle" });
      setSaid("");
    };
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      drop();
    };
  }, [drop, floorId]);

  // A box never focused has its cursor at its start; the words go at its end.
  const visited = useRef(false);
  useEffect(() => {
    const visit = (event: FocusEvent) => {
      if (event.target !== null && event.target === box.current) {
        visited.current = true;
      }
    };
    document.addEventListener("focusin", visit);
    return () => {
      document.removeEventListener("focusin", visit);
    };
  }, [box]);

  const insert = (words: string) => {
    const element = box.current;
    if (element === null) {
      return;
    }
    const at = visited.current ? element.selectionEnd : element.value.length;
    const next = withSaid(element.value, at, words);
    // The keyboard goes to the text to read it, unless it is elsewhere.
    const here =
      document.activeElement === button.current ||
      document.activeElement === document.body ||
      document.activeElement === element;
    put.current(next.text, next.caret);
    // Once React has put the text in.
    setTimeout(() => {
      if (here) {
        element.focus();
      }
      element.setSelectionRange(next.caret, next.caret);
    }, 0);
  };

  const send = async () => {
    const mine = turn.current;
    const { current: audio } = kept;
    if (audio === undefined) {
      return;
    }
    setState({ is: "working" });
    setSaid("Recording stopped. Turning your words into text.");
    const fail = (why: string, again: boolean) => {
      if (mine === turn.current) {
        setState({ is: "failed", why, again });
        setSaid("");
      }
    };
    try {
      const body = await audio();
      if (mine !== turn.current) {
        return;
      }
      const abort = new AbortController();
      request.current = abort;
      // Not in the Activity indicator, which would call one given up on a
      // failure: the line under the box says how it goes.
      const response = await fetch(
        `/api/floors/${encodeURIComponent(floorId)}/dictation`,
        {
          method: "POST",
          headers: {
            "content-type": "audio/wav",
            ...(session === undefined
              ? {}
              : { [csrfHeader]: session.csrfToken }),
          },
          body,
          signal: abort.signal,
        },
      );
      if (!response.ok) {
        const error = await readApiError(response);
        fail(error.message ?? "Your words were not turned into text.", true);
        return;
      }
      const { text } = dictatedSchema.parse(await response.json());
      if (mine !== turn.current) {
        return;
      }
      kept.current = undefined;
      request.current = undefined;
      setState({ is: "idle" });
      if (text === "") {
        setState({ is: "failed", why: "No words were heard.", again: false });
        setSaid("");
        return;
      }
      insert(text);
      setSaid("Your words are in the box. Nothing is sent until you send it.");
    } catch (error) {
      if (error instanceof MicrophoneError) {
        kept.current = undefined;
        fail(error.message, false);
        return;
      }
      fail("AI Office could not be reached.", true);
    }
  };

  const stop = () => {
    const { current: under } = recording;
    if (under === undefined) {
      return;
    }
    recording.current = undefined;
    // Ended once, however often it is sent.
    const audio = under.stop();
    audio.catch(() => undefined);
    kept.current = () => audio;
    void send();
  };
  const stopNow = useRef(stop);
  useEffect(() => {
    stopNow.current = stop;
  });

  const start = async () => {
    endOther?.();
    drop();
    const mine = turn.current;
    setState({ is: "asking" });
    setSaid("");
    let begun: Recording;
    try {
      begun = await microphone.start();
    } catch (error) {
      if (mine === turn.current) {
        setState({
          is: "failed",
          why:
            error instanceof MicrophoneError
              ? error.message
              : "The microphone could not be used.",
          again: false,
        });
      }
      return;
    }
    if (mine !== turn.current) {
      begun.discard();
      return;
    }
    recording.current = begun;
    void begun.ended.then(() => {
      if (recording.current === begun) {
        stopNow.current();
      }
    });
    setState({ is: "recording", seconds: 0 });
    setSaid("Recording. Press the button again to stop.");
  };

  const isRecording = state.is === "recording";
  useEffect(() => {
    if (!isRecording) {
      return;
    }
    const from = Date.now();
    const end = () => {
      stopNow.current();
    };
    endOther = end;
    const timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - from) / 1000);
      if (seconds >= maxDictationSeconds) {
        end();
      } else {
        setState((now) =>
          now.is === "recording" ? { is: "recording", seconds } : now,
        );
      }
    }, 500);
    return () => {
      clearInterval(timer);
      if (endOther === end) {
        endOther = undefined;
      }
    };
  }, [isRecording]);

  if (
    dictation === undefined ||
    dictation.problems.length > 0 ||
    microphoneProblem() !== undefined
  ) {
    return hidden;
  }

  const busy = state.is === "asking" || state.is === "working";
  return {
    button: (
      <Button
        ref={button}
        type="button"
        variant={isRecording ? "destructive" : "outline"}
        size="icon"
        // A fingertip's size on every screen (FR-746).
        className={cn("size-11", busy && "opacity-50")}
        aria-label={isRecording ? "Stop recording" : `Dictate ${what}`}
        title={
          isRecording
            ? "Stop recording"
            : "Dictate: say it, and your words go in the box"
        }
        // Not `disabled`, which would take the keyboard from it.
        aria-disabled={busy || session === undefined}
        onClick={() => {
          if (isRecording) {
            stop();
          } else if (!busy && session !== undefined) {
            void start();
          }
        }}
      >
        {isRecording ? <Square aria-hidden /> : <Mic aria-hidden />}
      </Button>
    ),
    status: (
      <div className="text-sm" data-dictation={state.is}>
        <p role="status" className="sr-only">
          {said}
        </p>
        {isRecording && (
          <div className="flex flex-wrap items-center gap-2">
            <span
              aria-hidden
              className="size-2.5 animate-pulse rounded-full bg-destructive motion-reduce:animate-none"
            />
            <span>
              Recording{" "}
              <span className="tabular-nums">{clock(state.seconds)}</span> of{" "}
              {clock(maxDictationSeconds)}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-11"
              onClick={() => {
                cancel("Recording discarded.");
              }}
            >
              <X aria-hidden />
              Discard
            </Button>
          </div>
        )}
        {state.is === "asking" && (
          <p className="text-muted-foreground">
            Your browser may ask whether AI Office may use the microphone.
          </p>
        )}
        {state.is === "working" && (
          <div className="flex flex-wrap items-center gap-2">
            <span aria-hidden>Turning your words into text…</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-11"
              onClick={() => {
                cancel("Recording discarded.");
              }}
            >
              <X aria-hidden />
              Cancel
            </Button>
          </div>
        )}
        {state.is === "failed" && (
          <div className="space-y-1">
            <p role="alert" className="text-destructive">
              {state.why}
              {state.again && " Your recording is kept until you leave."}
            </p>
            <div className="flex flex-wrap gap-2">
              {state.again && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-11"
                  onClick={() => {
                    button.current?.focus();
                    void send();
                  }}
                >
                  <RotateCcw aria-hidden />
                  Try again
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="min-h-11"
                onClick={() => {
                  cancel(state.again ? "Recording discarded." : "");
                }}
              >
                <X aria-hidden />
                {state.again ? "Discard" : "Dismiss"}
              </Button>
            </div>
          </div>
        )}
      </div>
    ),
  };
}
