import type { Runner } from "@ai-office/shared";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./app.tsx";
import { createAppRouter } from "./router.tsx";
import { location } from "./totp-settings.tsx";

// The Runners page (Remote sandbox runners PRD, FR-685), against a stubbed
// server that behaves as the API does.

const loft: Runner = {
  id: "runner-loft",
  name: "loft",
  capacity: 2,
  connected: true,
  problem: null,
  enrolledAt: "2026-12-27T10:00:00.000Z",
  lastSeenAt: "2026-12-27T10:05:00.000Z",
  running: [
    {
      lease: 7,
      floorId: "web-shop",
      issue: 12,
      agentId: "ada",
      stage: "work",
      startedAt: "2026-12-27T10:04:00.000Z",
    },
  ],
};

function stubServer(first: readonly Runner[]) {
  let runners = [...first];
  const sent: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined;
      if (method !== "GET") {
        expect(new Headers(init?.headers).get("x-csrf-token")).toBe("csrf-1");
        sent.push({ method, url, body });
      }
      if (url === "/api/session") {
        return Promise.resolve(
          Response.json({
            csrfToken: "csrf-1",
            expiresAt: "2027-01-15T12:00:00.000Z",
          }),
        );
      }
      if (url === "/api/runners") {
        return Promise.resolve(Response.json({ runners }));
      }
      if (url === "/api/runners/codes") {
        return Promise.resolve(
          body?.["currentPassword"] === "right"
            ? Response.json(
                {
                  name: body["name"],
                  code: "ABCDE-FGHJK",
                  expiresAt: "2026-12-27T10:15:00.000Z",
                },
                { status: 201 },
              )
            : Response.json({ error: "wrong_password" }, { status: 403 }),
        );
      }
      if (url === "/api/runners/runner-loft" && method === "PATCH") {
        const changed = { ...loft, capacity: Number(body?.["capacity"]) };
        runners = [changed];
        return Promise.resolve(Response.json(changed));
      }
      if (url === "/api/runners/runner-loft" && method === "DELETE") {
        runners = [];
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return Promise.resolve(Response.json({}, { status: 404 }));
    }),
  );
  return sent;
}

const open = () => {
  render(
    <App
      router={createAppRouter(
        createMemoryHistory({
          initialEntries: ["/general-settings/runners"],
        }),
      )}
      queryClient={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    />,
  );
};

beforeEach(() => {
  vi.stubGlobal("scrollTo", vi.fn());
  vi.spyOn(location, "hostname").mockReturnValue("localhost");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the Runners page", () => {
  it("says there are none, and that AI Office's own machine does it all", async () => {
    stubServer([]);
    open();
    expect(
      await screen.findByText(/every sandbox runs on AI Office's own machine/),
    ).toBeDefined();
  });

  it("shows how each machine is, what it is running and when it was last seen", async () => {
    stubServer([
      loft,
      {
        ...loft,
        id: "b",
        name: "attic",
        connected: false,
        lastSeenAt: null,
        running: [],
      },
      {
        ...loft,
        id: "c",
        name: "shed",
        problem: "Its sandbox relay is not running.",
        running: [],
      },
    ]);
    open();
    const first = await screen.findByRole("listitem", { name: "loft" });
    expect(first.textContent).toContain("Ready");
    expect(first.textContent).toContain("Issue #12 on web-shop (work)");
    expect(first.textContent).toContain("Last seen");
    const attic = screen.getByRole("listitem", { name: "attic" });
    expect(attic.textContent).toContain("Not connected");
    expect(attic.textContent).toContain("Never seen.");
    expect(attic.textContent).toContain("It is running nothing.");
    expect(
      screen.getByRole("listitem", { name: "shed" }).textContent,
    ).toContain("Given no work: Its sandbox relay is not running.");
  });

  it("makes a code once the Owner has proved it, and shows the command to run", async () => {
    const sent = stubServer([]);
    open();
    const form = within(
      await screen.findByRole("form", { name: "Add a machine" }),
    );
    const make = form.getByRole("button", { name: "Make a code" });
    await userEvent.click(make);
    expect(form.getByText("Name the machine.")).toBeDefined();
    expect(form.getByText("Enter your current password.")).toBeDefined();
    expect(sent).toEqual([]);

    await userEvent.type(form.getByLabelText("Its name"), "loft");
    const password = form.getByLabelText("Your current password");
    await userEvent.type(password, "wrong");
    await userEvent.click(make);
    expect(
      await form.findByText("That is not your current password."),
    ).toBeDefined();
    await userEvent.type(password, "right");
    await userEvent.click(make);
    const made = await screen.findByRole("status", {
      name: "The code for loft",
    });
    expect(made.textContent).toContain(
      `docker/runner/start.sh ${window.location.origin} ABCDE-FGHJK`,
    );
    expect(sent.at(-1)?.body).toEqual({
      name: "loft",
      capacity: 2,
      currentPassword: "right",
    });
  });

  it("changes how many sandboxes a machine runs, and refuses none", async () => {
    const sent = stubServer([loft]);
    open();
    const row = within(await screen.findByRole("listitem", { name: "loft" }));
    const capacity = row.getByLabelText("Sandboxes at once");
    const save = row.getByRole("button", { name: "Save sandboxes on loft" });
    await userEvent.clear(capacity);
    await userEvent.type(capacity, "0");
    await userEvent.click(save);
    expect(
      row.getByText("A machine runs at least 1 sandbox at once."),
    ).toBeDefined();
    expect(sent).toEqual([]);
    await userEvent.clear(capacity);
    await userEvent.type(capacity, "5");
    await userEvent.click(save);
    await vi.waitFor(() => {
      expect(sent).toEqual([
        {
          method: "PATCH",
          url: "/api/runners/runner-loft",
          body: { capacity: 5 },
        },
      ]);
    });
  });

  it("removes a machine only once confirmed", async () => {
    const sent = stubServer([loft]);
    open();
    const row = within(await screen.findByRole("listitem", { name: "loft" }));
    await userEvent.click(row.getByRole("button", { name: "Remove loft" }));
    expect(sent).toEqual([]);
    await userEvent.click(
      row.getByRole("button", { name: "Yes, remove loft" }),
    );
    expect(await screen.findByText(/None yet/)).toBeDefined();
    expect(sent).toEqual([
      {
        method: "DELETE",
        url: "/api/runners/runner-loft",
        body: undefined,
      },
    ]);
  });
});
