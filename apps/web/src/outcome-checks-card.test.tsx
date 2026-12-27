import {
  defaultFloorSettings,
  type Floor,
  type OutcomeCheck,
} from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OutcomeChecksCard } from "./outcome-checks-card.tsx";

// A Floor's Outcome Checks in its settings (their PRD, §7): the figures
// form, each result, and that none claims a cause.

const at = "2026-12-27T09:00:00.000Z";
const floor: Floor = {
  ...defaultFloorSettings,
  ownerOnlyPaths: [],
  requiredReviewerAgentIds: [],
  id: "web-shop",
  name: "Web shop",
  repository: "adrianeyre/web-shop",
  githubRepositoryId: 1,
  template: { id: "development", name: "Development" },
  theme: "office",
  defaultBranch: "main",
  createdAt: at,
  archivedAt: null,
};
const check: OutcomeCheck = {
  id: "one",
  slug: "saved-cards",
  title: "saved cards",
  outcome: {
    measure: "Checkouts finished",
    direction: "at_least",
    target: 60,
    unit: "%",
    days: 14,
  },
  state: "asked",
  ownerSays: false,
  liveAt: at,
  dueAt: at,
  before: null,
  after: null,
  result: null,
};

const show = (outcomes: OutcomeCheck[]) => {
  const sent: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "EventSource",
    class {
      addEventListener() {
        // Nothing happens on the Floor.
      }
      close() {
        // Nothing to close.
      }
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url === "/api/session") {
        return Promise.resolve(
          Response.json({ csrfToken: "csrf-token-1", expiresAt: at }),
        );
      }
      if (init?.method === "POST") {
        sent.push({ url, body: JSON.parse(init.body as string) });
        return Promise.resolve(Response.json(check));
      }
      return Promise.resolve(Response.json({ outcomes }));
    }),
  );
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <OutcomeChecksCard floor={floor} />
    </QueryClientProvider>,
  );
  return sent;
};
const press = async (name: string) => {
  const button = await screen.findByRole("button", { name });
  await vi.waitFor(() => {
    expect(button.matches(":disabled")).toBe(false);
  });
  await userEvent.click(button);
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the Outcome Checks card", () => {
  it("takes the figures once the day has come", async () => {
    const sent = show([check]);
    await screen.findByText(
      "Checkouts finished: at least 60%, 14 days after it is live.",
    );
    const save = screen.getByRole("button", {
      name: "Save the figures for saved cards",
    });
    expect(save.matches(":disabled")).toBe(true);
    await userEvent.type(screen.getByLabelText("Now (%)"), "a lot");
    expect(screen.getByRole("alert").textContent).toBe(
      "Give the figures as numbers.",
    );
    await userEvent.clear(screen.getByLabelText("Now (%)"));
    await userEvent.type(screen.getByLabelText("Now (%)"), "63.5");
    await userEvent.type(
      screen.getByLabelText("Before, if you know it (%)"),
      "52",
    );
    await press("Save the figures for saved cards");
    await vi.waitFor(() => {
      expect(sent).toEqual([
        {
          url: "/api/floors/web-shop/outcomes/one/figures",
          body: { before: 52, after: 63.5 },
        },
      ]);
    });
  });

  it("takes “I can't tell” as an answer", async () => {
    const sent = show([check]);
    await press("I can't tell for saved cards");
    await vi.waitFor(() => {
      expect(sent).toMatchObject([{ body: { before: null, after: null } }]);
    });
  });

  it("asks the Owner to say when it is live, only where it cannot see", async () => {
    const waiting = { ...check, state: "not_live", dueAt: null } as const;
    const sent = show([{ ...waiting, ownerSays: true }]);
    await press("It is live now: saved cards");
    await vi.waitFor(() => {
      expect(sent[0]?.url).toBe("/api/floors/web-shop/outcomes/one/live");
    });
    cleanup();
    show([waiting]);
    await screen.findByText("Merged, and not live in production yet.");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([
    ["met", 63, "Met"],
    ["missed", 55, "Missed"],
    ["cant_tell", null, "Can't tell"],
  ] as const)("shows %s, and claims no cause", async (result, after, name) => {
    show([{ ...check, state: "done", result, before: 52, after }]);
    await screen.findByText(name);
    const list = screen.getByRole("list", { name: "Outcome Checks" });
    expect(list.textContent).toContain(
      after === null
        ? "No figure was given."
        : `52% before. ${String(after)}% now.`,
    );
    expect(list.textContent).toContain("not what caused it");
  });

  it("says how a Spec names one when there are none", async () => {
    show([]);
    await screen.findByText(/No Spec on this Floor names an outcome yet/);
  });
});
