import {
  defaultFloorSettings,
  type Floor,
  type InboxRequest,
} from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RequestInboxCard } from "./request-inbox-card.tsx";

// A Floor's Request inbox card (Request inbox PRD, FR-354, FR-355, FR-357,
// FR-358): others' text is inert, and never in the boxes the Owner writes
// in; adopting and dismissing work from the keyboard.

const at = "2026-12-26T09:00:00.000Z";
const markup = `<img src=x onerror=alert(1)> [click](https://attacker.example) **now**`;

const request = (issue: number, title: string): InboxRequest => ({
  issue,
  url: `https://github.com/adrianeyre/web-shop/issues/${String(issue)}`,
  title,
  body: markup,
  cut: false,
  author: "sam",
  createdAt: at,
});

interface Sent {
  readonly url: string;
  readonly body: unknown;
}

function show(
  options: {
    readonly archivedAt?: string;
    readonly adopt?: () => Response;
  } = {},
): Sent[] {
  let requests = [3, 2, 1].map((issue) =>
    request(issue, `${markup} ${String(issue)}`),
  );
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
    archivedAt: options.archivedAt ?? null,
  };
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url === "/api/session") {
        return Promise.resolve(
          Response.json({ csrfToken: "csrf-token-1", expiresAt: at }),
        );
      }
      if (init?.method !== "POST") {
        return Promise.resolve(Response.json({ requests }));
      }
      const body = JSON.parse(init.body as string) as { issues?: number[] };
      sent.push({ url, body });
      if (url.endsWith("/dismiss")) {
        requests = requests.filter(
          ({ issue }) => body.issues?.includes(issue) !== true,
        );
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return Promise.resolve(
        options.adopt?.() ??
          Response.json(
            {
              issue: 9,
              url: "https://github.com/adrianeyre/web-shop/issues/9",
              reporterTold: false,
            },
            { status: 201 },
          ),
      );
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RequestInboxCard floor={floor} />
    </QueryClientProvider>,
  );
  return sent;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the Request inbox card", () => {
  it("shows what others wrote as plain text", async () => {
    show();
    const list = await screen.findByRole("list", { name: "Requests" });
    expect(within(list).getByText(`${markup} 3`)).toBeDefined();
    expect(within(list).getAllByText(markup)).toHaveLength(3);
    expect(list.querySelector("img")).toBeNull();
    // The only links are AI Office's own, to each issue.
    expect(
      within(list)
        .getAllByRole<HTMLAnchorElement>("link")
        .map(({ href }) => href),
    ).toEqual(
      [3, 2, 1].map(
        (issue) =>
          `https://github.com/adrianeyre/web-shop/issues/${String(issue)}`,
      ),
    );
  });

  it("adopts one from the keyboard, from empty boxes", async () => {
    const sent = show();
    const user = userEvent.setup();
    (await screen.findByRole("button", { name: "Adopt request #2" })).focus();
    await user.keyboard("{Enter}");
    const title = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Title",
    });
    const body = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Description",
    });
    expect([title.value, body.value]).toEqual(["", ""]);
    expect([title.placeholder, body.placeholder]).toEqual(["", ""]);
    expect(document.activeElement).toBe(title);
    await user.keyboard("Round the total{Tab}To two places.{Tab}");
    expect(
      screen.getByRole<HTMLInputElement>("checkbox", {
        name: /Tell the reporter/,
      }).checked,
    ).toBe(true);
    await user.keyboard(" {Tab}{Enter}");
    const link = await screen.findByRole("link", { name: "#9" });
    expect(link.closest("[role=status]")?.textContent).toBe(
      "Adopted as #9. The reporter could not be told.",
    );
    expect(sent).toEqual([
      {
        url: "/api/floors/web-shop/requests/2/adopt",
        body: {
          title: "Round the total",
          body: "To two places.",
          tellReporter: false,
        },
      },
    ]);
  });

  it("keeps the Owner's words when adopting fails", async () => {
    show({
      adopt: () =>
        Response.json(
          { error: "request_holds_credential", message: "Take it out." },
          { status: 400 },
        ),
    });
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Adopt request #1" }),
    );
    await user.type(screen.getByRole("textbox", { name: "Title" }), "Mine");
    await user.type(
      screen.getByRole("textbox", { name: "Description" }),
      "Do it",
    );
    await user.click(screen.getByRole("button", { name: "Adopt" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Take it out.");
    expect(
      screen.getByRole<HTMLInputElement>("textbox", { name: "Title" }).value,
    ).toBe("Mine");
  });

  it("dismisses several at once", async () => {
    const sent = show();
    const user = userEvent.setup();
    const button = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Dismiss chosen",
    });
    expect(button.disabled).toBe(true);
    screen.getByRole("checkbox", { name: "Choose request #3" }).focus();
    await user.keyboard(" ");
    await user.click(
      screen.getByRole("checkbox", { name: "Choose request #1" }),
    );
    await user.click(screen.getByRole("button", { name: "Dismiss 2 chosen" }));
    expect(await screen.findByText("2 requests dismissed.")).toBeDefined();
    expect(sent).toEqual([
      {
        url: "/api/floors/web-shop/requests/dismiss",
        body: { issues: [3, 1] },
      },
    ]);
    await vi.waitFor(() => {
      expect(
        within(screen.getByRole("list", { name: "Requests" })).getAllByRole(
          "listitem",
        ),
      ).toHaveLength(1);
    });
  });

  it("only lists them on an archived Floor", async () => {
    show({ archivedAt: at });
    await screen.findByRole("list", { name: "Requests" });
    expect(screen.queryByRole("button")).toBeNull();
  });
});
