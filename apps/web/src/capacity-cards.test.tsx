import { defaultFloorSettings, type Floor } from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HeadroomCheckCard } from "./headroom-check-card.tsx";
import { WorkHoursCard } from "./work-hours-card.tsx";

// The Headroom Check's switch in AI Settings, and a Floor's Work Hours in
// its admin (Capacity and forecasts PRD, FR-235, FR-236), against a stubbed
// server.

const floor: Floor = {
  ...defaultFloorSettings,
  id: "web-shop",
  name: "Web shop",
  repository: "adrianeyre/web-shop",
  githubRepositoryId: 1,
  template: { id: "development", name: "Development" },
  theme: "office",
  requiredReviewerAgentIds: [],
  defaultBranch: "main",
  createdAt: "2026-10-08T12:00:00.000Z",
  archivedAt: null,
};

interface Sent {
  readonly url: string;
  readonly body: unknown;
}

/** Answers what the cards read, and what `write` answers to each change. */
function stubServer(
  write: (sent: Sent) => Response = ({ body }) => Response.json(body),
) {
  const sent: Sent[] = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (init?.method === "PUT" || init?.method === "PATCH") {
      const change = { url, body: JSON.parse(init.body as string) as unknown };
      sent.push(change);
      return Promise.resolve(write(change));
    }
    return Promise.resolve(
      url === "/api/session"
        ? Response.json({
            csrfToken: "csrf-token-1",
            expiresAt: "2026-10-15T12:00:00.000Z",
          })
        : url === "/api/office/headroom-check"
          ? Response.json({ headroomCheck: true })
          : url.endsWith("/recurring-goals")
            ? Response.json({ recurringGoals: [], timeZone: "Europe/London" })
            : Response.json({}, { status: 404 }),
    );
  });
  return sent;
}

const show = (node: ReactNode) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {node}
    </QueryClientProvider>,
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the Headroom Check's switch", () => {
  it("is on by default, and is saved as it is turned off", async () => {
    const sent = stubServer();
    show(<HeadroomCheckCard />);
    const box = await screen.findByRole("checkbox", {
      name: /Start an issue only when there is room for it/,
    });
    expect(box).toHaveProperty("checked", true);
    await vi.waitFor(() => {
      expect(box).toHaveProperty("disabled", false);
    });
    await userEvent.click(box);
    expect(await screen.findByText("Saved.")).toBeTruthy();
    expect(box).toHaveProperty("checked", false);
    expect(sent).toEqual([
      { url: "/api/office/headroom-check", body: { headroomCheck: false } },
    ]);
  });

  it("stays as it was when it could not be saved", async () => {
    stubServer(() =>
      Response.json({ error: "internal", message: "No." }, { status: 500 }),
    );
    show(<HeadroomCheckCard />);
    const box = await screen.findByRole("checkbox");
    await vi.waitFor(() => {
      expect(box).toHaveProperty("disabled", false);
    });
    await userEvent.click(box);
    expect((await screen.findByRole("alert")).textContent).toBe("No.");
    expect(box).toHaveProperty("checked", true);
  });
});

describe("a Floor's Work Hours", () => {
  const save = () => screen.getByRole("button", { name: "Save Work Hours" });
  const day = (name: string) =>
    within(screen.getByRole("list", { name: "Each day's hours" })).getByRole(
      "checkbox",
      { name },
    );

  it("are off by default; turned on they offer overnight, may differ by day, and are saved", async () => {
    const user = userEvent.setup();
    const sent = stubServer(({ body }) =>
      Response.json({ ...floor, ...(body as object) }),
    );
    show(<WorkHoursCard floor={floor} />);
    const on = screen.getByRole("checkbox", {
      name: /Start work only at certain times/,
    });
    expect(on).toHaveProperty("checked", false);
    expect(save()).toHaveProperty("disabled", true);

    await user.click(on);
    expect(await screen.findByText(/\(Europe\/London\)/)).toBeTruthy();
    // Nineteen hundred to seven, the next day, offered for every day.
    expect(screen.getAllByText("the next day")).toHaveLength(7);
    for (const name of [
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
      "Sunday",
    ]) {
      await user.click(day(name));
    }
    await user.clear(screen.getByLabelText("Tuesday from"));
    await user.type(screen.getByLabelText("Tuesday from"), "09:00");
    await user.clear(screen.getByLabelText("Tuesday to"));
    await user.type(screen.getByLabelText("Tuesday to"), "17:30");
    expect(screen.getAllByText("the next day")).toHaveLength(1);
    await user.click(save());
    await vi.waitFor(() => {
      expect(sent).toEqual([
        {
          url: "/api/floors/web-shop",
          body: {
            workHours: [
              { day: 1, from: "19:00", to: "07:00" },
              { day: 2, from: "09:00", to: "17:30" },
            ],
          },
        },
      ]);
    });
  });

  it("need a day and both times, and can be turned off again", async () => {
    const user = userEvent.setup();
    const sent = stubServer(({ body }) =>
      Response.json({ ...floor, ...(body as object) }),
    );
    show(
      <WorkHoursCard
        floor={{
          ...floor,
          workHours: [{ day: 1, from: "19:00", to: "07:00" }],
        }}
      />,
    );
    await vi.waitFor(() => {
      expect(day("Monday")).toHaveProperty("checked", true);
    });
    await user.clear(screen.getByLabelText("Monday to"));
    await vi.waitFor(() => {
      expect(save()).toHaveProperty("disabled", false);
    });
    await user.click(save());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Give each chosen day a start and an end time.",
    );
    await user.click(day("Monday"));
    await user.click(save());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Choose at least one day, or turn Work Hours off.",
    );
    expect(sent).toEqual([]);
    await user.click(
      screen.getByRole("checkbox", {
        name: /Start work only at certain times/,
      }),
    );
    await user.click(save());
    await vi.waitFor(() => {
      expect(sent).toEqual([
        { url: "/api/floors/web-shop", body: { workHours: null } },
      ]);
    });
  });
});
