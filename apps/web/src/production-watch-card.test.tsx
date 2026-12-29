import {
  defaultFloorSettings,
  type Floor,
  type ProductionWatchOverview,
  type ProductionWatchSettings,
} from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProductionWatchCard } from "./production-watch-card.tsx";
import { chooseOption, optionsOf } from "./testing/select.ts";

// A Floor's Production Watch in its settings (its PRD, FR-449, FR-451,
// FR-454, FR-459): setting up, Test, the limit, why reading fails, and the
// Owner's word on what caused an error.

const at = "2026-12-27T09:00:00.000Z";
const settings: ProductionWatchSettings = {
  address: "https://sentry.io",
  organization: "acme",
  project: "web-shop",
  environment: "production",
  dailyLimit: 5,
};
const floorWith = (productionWatch: ProductionWatchSettings | null): Floor => ({
  ...defaultFloorSettings,
  productionWatch,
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
});
const reading: ProductionWatchOverview = {
  hasToken: true,
  state: "reading",
  reason: "",
  readAt: at,
  waiting: 0,
  errors: [],
};

/** Shows the card; what it sends is kept, and each answer is as told. */
const show = (
  kept: ProductionWatchSettings | null,
  overview: ProductionWatchOverview,
  test = { works: true, message: "Sentry's errors can be read." },
) => {
  const sent: { method: string; url: string; body: unknown }[] = [];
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
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        const body =
          init?.body === undefined
            ? undefined
            : (JSON.parse(init.body as string) as object);
        sent.push({ method, url, body });
        return Promise.resolve(
          method === "PATCH"
            ? Response.json({ ...floorWith(kept), ...body })
            : url.endsWith("/test")
              ? Response.json(test)
              : new Response(null, { status: 204 }),
        );
      }
      return Promise.resolve(Response.json(overview));
    }),
  );
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <ProductionWatchCard floor={floorWith(kept)} />
    </QueryClientProvider>,
  );
  return sent;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the Production Watch card", () => {
  it("saves a project, and says what is wrong with one before it is sent", async () => {
    const sent = show(null, { ...reading, hasToken: false, state: "off" });
    const save = await screen.findByRole("button", { name: "Save" });
    await vi.waitFor(() => {
      expect(save.closest("fieldset")?.disabled).toBe(false);
    });
    expect(screen.queryByLabelText("Token")).toBeNull();
    await userEvent.click(save);
    expect(screen.getByRole("alert").textContent).toContain(
      "Give the organisation.",
    );
    await userEvent.type(screen.getByLabelText("Organisation"), "acme");
    await userEvent.type(screen.getByLabelText("Project"), "web-shop");
    const limit = screen.getByLabelText("Issues a day, at most");
    await userEvent.clear(limit);
    await userEvent.type(limit, "21");
    expect(screen.getByRole("alert").textContent).toBe(
      "The limit is at most 20.",
    );
    await userEvent.clear(limit);
    await userEvent.type(limit, "8");
    await userEvent.click(save);
    expect(sent).toEqual([
      {
        method: "PATCH",
        url: "/api/floors/web-shop",
        body: { productionWatch: { ...settings, dailyLimit: 8 } },
      },
    ]);
  });

  it("takes the token once, hides it, and tests it", async () => {
    const sent = show(settings, reading, {
      works: false,
      message: "Sentry refused the token: it may have been revoked.",
    });
    const field =
      await screen.findByLabelText<HTMLInputElement>("Replace the token");
    expect(field.type).toBe("password");
    expect(field.value).toBe("");
    await userEvent.type(field, "sntrys_a_new_token");
    await userEvent.click(screen.getByRole("button", { name: "Save token" }));
    expect(sent[0]).toEqual({
      method: "PUT",
      url: "/api/floors/web-shop/service-tokens/sentry",
      body: { token: "sntrys_a_new_token" },
    });
    await vi.waitFor(() => {
      expect(field.value).toBe("");
    });
    await userEvent.click(screen.getByRole("button", { name: "Test" }));
    expect(
      await screen.findByText(
        "Sentry refused the token: it may have been revoked.",
      ),
    ).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "Remove token" }));
    expect(sent.at(-1)?.method).toBe("DELETE");
  });

  it("says why reading fails, never that there are no errors, and how many wait", async () => {
    show(settings, {
      ...reading,
      state: "failing",
      reason: "Sentry answered with status 502.",
      waiting: 35,
    });
    expect((await screen.findByText(/Cannot be read now/)).textContent).toBe(
      "Cannot be read now: Sentry answered with status 502. That does not mean that there are no errors.",
    );
    expect(
      screen.getByText("35 errors wait for another day's limit."),
    ).toBeDefined();
  });

  it("takes the Owner's word on what caused an error", async () => {
    const sent = show(settings, {
      ...reading,
      errors: [
        {
          id: "one",
          issue: 21,
          url: "https://github.com/a/b/issues/21",
          sentryUrl: "https://sentry.io/organizations/acme/issues/4/",
          occurrences: 1234,
          people: 1,
          lastSeen: at,
          suspects: [
            {
              number: 31,
              title: "<b>Totals</b>",
              url: "https://github.com/a/b/pull/31",
              file: "src/a.ts",
            },
          ],
          certain: true,
          confirmed: null,
          closed: false,
        },
      ],
    });
    const list = await screen.findByRole("list", { name: "Errors filed" });
    expect(list.textContent).toContain("1,234 occurrences, 1 person");
    const cause = within(list).getByLabelText("What caused it");
    await vi.waitFor(() => {
      expect((cause as HTMLButtonElement).disabled).toBe(false);
    });
    expect(optionsOf(cause).map(({ text }) => text)).toContain(
      "#31 <b>Totals</b>",
    );
    await chooseOption(userEvent, cause, "31");
    expect(sent.at(-1)).toEqual({
      method: "PUT",
      url: "/api/floors/web-shop/production-watch/errors/one/cause",
      body: { pullRequest: 31 },
    });
    await chooseOption(userEvent, cause, "other");
    await userEvent.type(screen.getByLabelText("Its number"), "44");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(sent.at(-1)?.body).toEqual({ pullRequest: 44 });
  });
});
