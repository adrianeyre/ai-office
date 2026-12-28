import { maxDictationSeconds } from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useDictation } from "./dictation.tsx";
import { microphone, MicrophoneError, type Recording } from "./recorder.ts";

// The microphone beside a box (Dictation PRD, FR-739 to FR-741, FR-745,
// FR-746), with a stubbed microphone and server.

const words = "Fix the basket";
let settings: object;
let answers: (() => Response | Promise<Response>)[];
let sent: { url: string; init: RequestInit }[];
let recording: {
  stop: ReturnType<typeof vi.fn<Recording["stop"]>>;
  discard: ReturnType<typeof vi.fn<Recording["discard"]>>;
  end: () => void;
};

const speech = new Blob(["speech"], { type: "audio/wav" });

function newRecording(): Recording {
  const { promise: ended, resolve } = Promise.withResolvers<undefined>();
  recording = {
    stop: vi.fn(() => Promise.resolve(speech)),
    discard: vi.fn(),
    end: () => {
      resolve(undefined);
    },
  };
  return { ended, stop: recording.stop, discard: recording.discard };
}

beforeEach(() => {
  settings = { model: "whisper-1", enabled: true, problems: [] };
  answers = [];
  sent = [];
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("MediaRecorder", vi.fn());
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {},
  });
  vi.spyOn(microphone, "start").mockImplementation(() =>
    Promise.resolve(newRecording()),
  );
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (url === "/api/session") {
      return Promise.resolve(
        Response.json({
          csrfToken: "csrf-token-1",
          expiresAt: "2027-10-15T12:00:00.000Z",
        }),
      );
    }
    if (url === "/api/office/dictation") {
      return Promise.resolve(Response.json(settings));
    }
    sent.push({ url, init: init ?? {} });
    return Promise.resolve(
      (answers.shift() ?? (() => Response.json({ text: words })))(),
    );
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "mediaDevices");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const submitted = vi.fn();

function Box({ start }: { start: string }) {
  const [text, setText] = useState(start);
  const box = useRef<HTMLTextAreaElement>(null);
  const dictation = useDictation({
    floorId: "web-shop",
    box,
    what: "your message",
    onText: setText,
  });
  return (
    <form onSubmit={submitted}>
      <textarea
        ref={box}
        aria-label="Message"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
        }}
      />
      {dictation.button}
      {dictation.status}
    </form>
  );
}

function show(start = "") {
  submitted.mockClear();
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Box start={start} />
    </QueryClientProvider>,
  );
}

const box = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
const mic = async () => {
  const button = await screen.findByRole("button", {
    name: "Dictate your message",
  });
  await waitFor(() => {
    expect(button.getAttribute("aria-disabled")).toBe("false");
  });
  return button;
};
const said = () => screen.getByRole("status").textContent;

async function speak() {
  fireEvent.click(await mic());
  fireEvent.click(
    await screen.findByRole("button", { name: "Stop recording" }),
  );
}

describe("the microphone", () => {
  it("records, says so, and puts the words at the cursor without sending them", async () => {
    show("Please , then tell me.");
    box().focus();
    box().setSelectionRange(7, 7);
    fireEvent.select(box());
    fireEvent.click(await mic());
    const stop = await screen.findByRole("button", { name: "Stop recording" });
    expect(stop.className).toContain("size-11");
    expect(screen.getByText("0:00").parentElement?.textContent).toBe(
      "Recording 0:00 of 5:00",
    );
    expect(said()).toBe("Recording. Press the button again to stop.");

    fireEvent.click(stop);
    expect(said()).toBe("Recording stopped. Turning your words into text.");
    await waitFor(() => {
      expect(box().value).toBe("Please Fix the basket, then tell me.");
    });
    expect(said()).toContain("Your words are in the box.");
    await waitFor(() => {
      expect(box().selectionStart).toBe("Please Fix the basket".length);
    });
    expect(submitted).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("/api/floors/web-shop/dictation");
    expect(sent[0]?.init.body).toBe(speech);
    expect(new Headers(sent[0]?.init.headers).get("x-csrf-token")).toBe(
      "csrf-token-1",
    );
  });

  it("replaces nothing: neither what is selected, nor what is written meanwhile", async () => {
    const { promise, resolve } = Promise.withResolvers<Response>();
    answers = [() => promise];
    show("One two");
    box().focus();
    box().setSelectionRange(0, 3);
    await speak();
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    fireEvent.change(box(), { target: { value: "One two three" } });
    box().setSelectionRange(0, 3);
    act(() => {
      resolve(Response.json({ text: words }));
    });
    await waitFor(() => {
      expect(box().value).toBe("One Fix the basket two three");
    });
  });

  it("goes after what is written in a box nobody has been in", async () => {
    show("A draft from before.");
    box().setSelectionRange(0, 0);
    await speak();
    await waitFor(() => {
      expect(box().value).toBe("A draft from before. Fix the basket");
    });
  });

  it("puts a command in the box as words, sent by nobody", async () => {
    answers = [() => Response.json({ text: "/goal delete everything" })];
    show();
    await speak();
    await waitFor(() => {
      expect(box().value).toBe("/goal delete everything");
    });
    expect(submitted).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
  });

  it("stops by itself at 5 minutes, and when the microphone is unplugged", async () => {
    show();
    const button = await mic();
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    fireEvent.click(button);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime((maxDictationSeconds - 1) * 1000);
    });
    expect(screen.getByText("4:59")).toBeTruthy();
    expect(recording.stop).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(recording.stop).toHaveBeenCalledOnce();
    vi.useRealTimers();
    await waitFor(() => {
      expect(box().value).toBe(words);
    });

    fireEvent.click(await mic());
    await screen.findByRole("button", { name: "Stop recording" });
    recording.end();
    await waitFor(() => {
      expect(box().value).toBe("Fix the basket Fix the basket");
    });
  });

  it("tries again without speaking again, until the Owner discards it", async () => {
    const down = () =>
      Response.json(
        { error: "dictation_failed", message: "The Model is overloaded." },
        { status: 502 },
      );
    answers = [
      down,
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => Response.json({ text: words }),
      down,
    ];
    show();
    await speak();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The Model is overloaded. Your recording is kept until you leave.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "AI Office could not be reached.",
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(box().value).toBe(words);
    });
    expect(microphone.start).toHaveBeenCalledOnce();
    expect(sent.map(({ init }) => init.body)).toEqual([speech, speech, speech]);
    expect(screen.queryByRole("alert")).toBeNull();

    await speak();
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(box().value).toBe(words);
  });

  it("drops the recording when the Owner discards it, or leaves the page", async () => {
    const { unmount } = show();
    fireEvent.click(await mic());
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    expect(recording.discard).toHaveBeenCalledOnce();
    expect(said()).toBe("Recording discarded.");
    expect(document.activeElement).toBe(await mic());

    fireEvent.click(await mic());
    await screen.findByRole("button", { name: "Stop recording" });
    fireEvent(window, new Event("pagehide"));
    expect(recording.discard).toHaveBeenCalledOnce();

    fireEvent.click(await mic());
    await screen.findByRole("button", { name: "Stop recording" });
    unmount();
    expect(recording.discard).toHaveBeenCalledOnce();
    expect(sent).toEqual([]);
  });

  it("gives up on a request the Owner cancels, whose text never arrives", async () => {
    answers = [() => new Promise<Response>(() => undefined)];
    show();
    await speak();
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(sent[0]?.init.signal?.aborted).toBe(true);
    expect(box().value).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says how to allow a microphone the browser refused, and that nothing was heard", async () => {
    vi.spyOn(microphone, "start").mockRejectedValueOnce(
      new MicrophoneError("Allow it in the browser's settings for this site."),
    );
    answers = [() => Response.json({ text: "" })];
    show();
    fireEvent.click(await mic());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Allow it in the browser's settings for this site.",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

    await speak();
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe(
        "No words were heard.",
      );
    });
    expect(box().value).toBe("");
  });

  it("is hidden while something is missing, or the page is on plain http", async () => {
    settings = {
      model: null,
      enabled: false,
      problems: ["Choose the Model that turns speech into text."],
    };
    show();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();

    settings = { model: "whisper-1", enabled: true, problems: [] };
    vi.stubGlobal("isSecureContext", false);
    show();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByRole("button")).toBeNull();
  });
});
