import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PreviewsCard } from "./previews-card.tsx";

// The Previews card of General Settings (Seeing the change PRD, FR-260,
// FR-261), against a stubbed server.

function stubServer(answer?: Response) {
  const puts: unknown[] = [];
  let settings: Record<string, unknown> = {
    domain: null,
    limit: 1,
    effectiveDomain: null,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url === "/api/session") {
        return Promise.resolve(
          Response.json({
            csrfToken: "csrf-token-1",
            expiresAt: "2027-10-15T12:00:00.000Z",
          }),
        );
      }
      if (init?.method === "PUT") {
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        puts.push(body);
        if (answer !== undefined) {
          return Promise.resolve(answer);
        }
        settings = { ...body, effectiveDomain: body["domain"] };
      }
      return Promise.resolve(Response.json(settings));
    }),
  );
  return puts;
}

const renderCard = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <PreviewsCard />
    </QueryClientProvider>,
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the Previews card", () => {
  it("is off with no preview domain, allows one by default, and saves both", async () => {
    const user = userEvent.setup();
    const puts = stubServer();
    renderCard();
    expect(await screen.findByText("Previews are off.")).toBeTruthy();
    const limit = screen.getByLabelText<HTMLInputElement>("Previews at once");
    expect(limit.value).toBe("1");
    await user.type(
      screen.getByLabelText("Preview domain"),
      "Previews.Example.net",
    );
    await user.clear(limit);
    await user.type(limit, "2");
    await user.click(screen.getByRole("button", { name: "Save Previews" }));
    expect((await screen.findByRole("status")).textContent).toBe("Saved.");
    expect(puts).toEqual([{ domain: "previews.example.net", limit: 2 }]);
    expect(
      screen.getByText("Previews are served under previews.example.net."),
    ).toBeTruthy();
  });

  it("shows why a domain on AI Office's own site is refused", async () => {
    const user = userEvent.setup();
    const message = "previews.example.com is on the same site as AI Office.";
    stubServer(
      Response.json(
        { error: "preview_domain_same_site", message },
        { status: 400 },
      ),
    );
    renderCard();
    await user.type(
      await screen.findByLabelText("Preview domain"),
      "previews.example.com",
    );
    await user.click(screen.getByRole("button", { name: "Save Previews" }));
    expect(
      within(await screen.findByRole("alert")).getByText(message),
    ).toBeTruthy();
  });
});
