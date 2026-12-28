import { toolSearchLabel } from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToolSearchCard } from "./tool-search-card.tsx";

// The switch for looking tools up, in AI Settings (Tool search PRD,
// FR-774), against a stubbed server.

function show(
  write: (body: unknown) => Response = (body) => Response.json(body),
) {
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") {
      const body = JSON.parse(init.body as string) as unknown;
      sent.push({ url, body });
      return Promise.resolve(write(body));
    }
    return Promise.resolve(
      url === "/api/session"
        ? Response.json({
            csrfToken: "csrf-token-1",
            expiresAt: "2026-10-15T12:00:00.000Z",
          })
        : Response.json({ lookUpTools: true }),
    );
  });
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <ToolSearchCard />
    </QueryClientProvider>,
  );
  return sent;
}

/** The switch, once it can be used. */
const ready = async () => {
  const box = await screen.findByRole("checkbox", {
    name: new RegExp(toolSearchLabel),
  });
  await vi.waitFor(() => {
    expect(box).toHaveProperty("disabled", false);
  });
  return box;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the switch for looking tools up", () => {
  it("is on at first, and is saved as it is turned off", async () => {
    const sent = show();
    const box = await ready();
    expect(box).toHaveProperty("checked", true);
    await userEvent.click(box);
    expect(await screen.findByText("Saved.")).toBeTruthy();
    expect(box).toHaveProperty("checked", false);
    expect(sent).toEqual([
      { url: "/api/office/tool-search", body: { lookUpTools: false } },
    ]);
  });

  it("stays as it was when it could not be saved", async () => {
    show(() =>
      Response.json({ error: "internal", message: "No." }, { status: 500 }),
    );
    const box = await ready();
    await userEvent.click(box);
    expect((await screen.findByRole("alert")).textContent).toBe("No.");
    expect(box).toHaveProperty("checked", true);
  });
});
