import {
  defaultFloorSettings,
  type Floor,
  type Rollout,
  type RolloutOverview,
} from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StagedRolloutsCard } from "./staged-rollouts-card.tsx";

// A Floor's Staged Rollouts in its settings (their PRD, §7): setting up,
// starting one, the figures, too few to tell, and the Owner's choices.

const at = "2026-12-27T09:00:00.000Z";
const settings = {
  address: "https://unleash.example",
  project: "default",
  environment: "production",
};
const floor = (stagedRollouts: Floor["stagedRollouts"]): Floor => ({
  ...defaultFloorSettings,
  stagedRollouts,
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
const rollout: Rollout = {
  id: "one",
  flag: "new-checkout",
  issue: 40,
  steps: [5, 25, 100],
  hours: 24,
  state: "rolling_out",
  percent: 5,
  next: 25,
  stepAt: at,
  suggestion: {
    verdict: "widen",
    before: 12,
    since: 11,
    newErrors: 0,
    hours: 24,
    text: "12 errors in the 24 hours before the change, and 11 in the 24 hours since.",
  },
  removalIssue: null,
  createdAt: at,
};

const show = (
  kept: Floor["stagedRollouts"],
  overview: Partial<RolloutOverview> = {},
  refuse?: string,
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
      if (method === "GET") {
        return Promise.resolve(
          Response.json({
            configured: kept !== null,
            hasToken: kept !== null,
            rollouts: [],
            ...overview,
          }),
        );
      }
      const body = JSON.parse((init?.body ?? "{}") as string) as object;
      sent.push({ method, url, body });
      return Promise.resolve(
        refuse !== undefined
          ? Response.json(
              { error: "rollout_changed", message: refuse },
              { status: 409 },
            )
          : Response.json(
              method === "PATCH" ? { ...floor(kept), ...body } : rollout,
            ),
      );
    }),
  );
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <StagedRolloutsCard floor={floor(kept)} />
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

describe("the Staged Rollouts card", () => {
  it("saves an Unleash, and asks for no token before there is an address", async () => {
    const sent = show(null);
    expect(screen.queryByLabelText("Token")).toBeNull();
    await press("Save");
    expect(screen.getByRole("alert").textContent).not.toBe("");
    await userEvent.type(
      screen.getByLabelText("Unleash's address"),
      settings.address,
    );
    await press("Save");
    await screen.findByText("Saved. No flag is followed.");
    expect(sent).toEqual([
      {
        method: "PATCH",
        url: "/api/floors/web-shop",
        body: { stagedRollouts: settings },
      },
    ]);
  });

  it("starts one, with its steps and issue, and warns when there are no figures", async () => {
    const sent = show(settings);
    await screen.findByText(/Production Watch is off on this Floor/);
    await userEvent.type(screen.getByLabelText("Flag"), "new-checkout");
    await userEvent.type(screen.getByLabelText("Issue (optional)"), "40");
    const steps = screen.getByLabelText("Steps, in %");
    await userEvent.clear(steps);
    await userEvent.type(steps, "50, 5, 100");
    await press("Start");
    expect(screen.getByRole("alert").textContent).toBe(
      "Each step is wider than the one before.",
    );
    await userEvent.clear(steps);
    await userEvent.type(steps, "5%, 25%, 100%");
    await press("Start");
    await vi.waitFor(() => {
      expect(sent).toEqual([
        {
          method: "POST",
          url: "/api/floors/web-shop/rollouts",
          body: {
            flag: "new-checkout",
            issue: 40,
            steps: [5, 25, 100],
            hours: 24,
          },
        },
      ]);
    });
  });

  it("shows the figures, claims no cause, and sends what was shown with what was chosen", async () => {
    const sent = show(settings, { rollouts: [rollout] });
    const list = await screen.findByRole("list", { name: "Staged Rollouts" });
    expect(list.textContent).toContain("5% of people");
    expect(list.textContent).toContain("12 errors in the 24 hours before");
    expect(list.textContent).toContain("do not show that this flag caused");
    await press("Widen to 25% of new-checkout");
    await press("Turn off new-checkout");
    expect(sent.map(({ url, body }) => [url, body])).toEqual([
      ["/api/floors/web-shop/rollouts/one/change", { from: 5, to: 25 }],
      ["/api/floors/web-shop/rollouts/one/change", { from: 5, to: 0 }],
    ]);
  });

  it("says that it cannot tell, and still offers both choices", async () => {
    show(settings, {
      rollouts: [
        {
          ...rollout,
          suggestion: {
            verdict: "too_few",
            before: 1,
            since: 0,
            newErrors: 0,
            hours: 24,
            text: "AI Office cannot tell: there are too few errors to compare.",
          },
        },
      ],
    });
    await screen.findByText(/cannot tell: there are too few/);
    screen.getByRole("button", { name: /^Widen/ });
    screen.getByRole("button", { name: /^Turn off/ });
  });

  it("says why a change was refused", async () => {
    show(
      settings,
      { rollouts: [rollout] },
      "new-checkout is at 50% in Unleash. Nothing was changed.",
    );
    await press("Widen to 25% of new-checkout");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Nothing was changed.",
    );
  });

  it("links the issue that removes a finished flag, and offers nothing more", async () => {
    show(settings, {
      rollouts: [
        {
          ...rollout,
          state: "finished",
          percent: 100,
          next: null,
          suggestion: null,
          removalIssue: { number: 44, url: "https://github.com/a/b/issues/44" },
        },
      ],
    });
    const list = await screen.findByRole("list", { name: "Staged Rollouts" });
    expect(within(list).getByRole("link", { name: "#44" })).toBeTruthy();
    expect(within(list).queryAllByRole("button")).toEqual([]);
  });
});
