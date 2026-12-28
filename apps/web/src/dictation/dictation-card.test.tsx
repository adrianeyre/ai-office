import type { Dictation } from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DictationCard } from "./dictation-card.tsx";

// Dictation's settings (its PRD, FR-744, FR-745), against a stubbed server.

let dictation: Dictation;
let puts: unknown[];

beforeEach(() => {
  puts = [];
  dictation = {
    model: null,
    enabled: false,
    problems: [
      "Choose the Model that turns speech into text.",
      "Turn Dictation on under Paid Features.",
    ],
  };
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("MediaRecorder", vi.fn());
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {},
  });
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (url === "/api/session") {
      return Promise.resolve(
        Response.json({
          csrfToken: "csrf-token-1",
          expiresAt: "2027-10-15T12:00:00.000Z",
        }),
      );
    }
    if (init?.method === "PUT") {
      const body = JSON.parse(init.body as string) as { model: string | null };
      puts.push(body);
      dictation = { model: body.model, enabled: true, problems: [] };
    }
    return Promise.resolve(Response.json(dictation));
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "mediaDevices");
  vi.unstubAllGlobals();
});

const show = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <DictationCard />
    </QueryClientProvider>,
  );
const missing = async () =>
  (
    await screen.findByRole("list", {
      name: "The microphone is hidden until:",
    })
  ).textContent;

describe("Dictation in AI Settings", () => {
  it("says what is missing, and takes a Model", async () => {
    show();
    expect(await missing()).toContain("Turn Dictation on under Paid Features.");
    const user = userEvent.setup();
    const field = screen.getByLabelText<HTMLInputElement>("Dictation Model");
    await user.type(field, " whisper-1 ");
    const save = screen.getByRole<HTMLButtonElement>("button", {
      name: "Save Dictation Model",
    });
    await waitFor(() => {
      expect(save.disabled).toBe(false);
    });
    await user.click(save);
    expect(await screen.findByText("Saved. It applies at once.")).toBeTruthy();
    expect(puts).toEqual([{ model: "whisper-1" }]);
    expect(screen.getByText(/^Ready\. The microphone is beside/)).toBeTruthy();

    // Emptied, there is none.
    await user.clear(field);
    await user.click(save);
    await waitFor(() => {
      expect(puts).toHaveLength(2);
    });
    expect(puts[1]).toEqual({ model: null });
  });

  it("says that this page, on plain http, can have no microphone", async () => {
    dictation = { model: "whisper-1", enabled: true, problems: [] };
    vi.stubGlobal("isSecureContext", false);
    show();
    expect(await missing()).toContain("only over HTTPS, or at localhost");
  });

  it("links to the switch and the limit", async () => {
    show();
    expect(
      (
        await screen.findByRole("link", { name: /^Turn Dictation on or off/ })
      ).getAttribute("href"),
    ).toBe("/general-settings#paid-features");
  });
});
