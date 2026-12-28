import type { Hook, HookList, PaidFeatures } from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HookWebhookPanel } from "./hook-webhook.tsx";

// A Hook a webhook starts, in the Hooks card (Webhook Hooks PRD, FR-756),
// against a stubbed server. The card as a whole, with axe, in light and
// dark and at a phone's width, is in `e2e/tests/webhook-hooks.spec.ts`.

const url = "/api/floors/web-shop/hooks/7";
const address = "https://office.example/api/hooks/a-random-address";
const webhook: NonNullable<Hook["webhook"]> = {
  url: address,
  header: "x-signature-256",
  lastDeliveryAt: "2026-12-28T10:00:00.000Z",
  lastRefusedAt: "2026-12-28T11:00:00.000Z",
  lastRefusedReason: "Its signature did not match the secret.",
};
const hook = (of: Hook["webhook"]): Hook => ({
  id: 7,
  name: "Nightly job",
  trigger: "webhook",
  stage: null,
  labels: [],
  filePatterns: [],
  agentId: null,
  role: "reviewer",
  skillName: "explain-failure",
  runsPerHour: 12,
  enabled: true,
  failures: 0,
  createdAt: "2026-12-28T09:00:00.000Z",
  updatedAt: "2026-12-28T09:00:00.000Z",
  webhook: of,
  runs: [],
});

function open(of: Hook["webhook"], on = true) {
  const sent: unknown[] = [];
  const features: PaidFeatures = {
    features: [
      {
        feature: "webhook_hooks",
        enabled: on,
        importedOn: false,
        limit: { unit: "tokens", tokens: 1000 },
        used: { tokens: 0, usd: 0 },
        usedOfLimit: { tokens: 0, usd: 0 },
        needs: [],
      },
    ],
    resetsAt: "2027-01-01T00:00:00.000Z",
    timeZone: "Europe/London",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((path: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        const body = JSON.parse(init.body as string) as {
          header: string;
          secret: { from: string };
        };
        sent.push({ path, body });
        return Promise.resolve(
          Response.json({
            secret: body.secret.from === "made" ? "the-made-secret" : null,
            hooks: {
              hooks: [hook({ ...webhook, header: body.header })],
              skills: [],
              skillsError: null,
            },
          }),
        );
      }
      return Promise.resolve(
        Response.json(
          path === "/api/session"
            ? {
                csrfToken: "csrf-token-1",
                expiresAt: "2027-01-15T12:00:00.000Z",
              }
            : features,
        ),
      );
    }),
  );
  function Panel() {
    const [shown, setShown] = useState(hook(of));
    return (
      <HookWebhookPanel
        hook={shown}
        url={url}
        archived={false}
        onChanged={(list: HookList) => {
          setShown(list.hooks[0] ?? shown);
        }}
      />
    );
  }
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Panel />
    </QueryClientProvider>,
  );
  return sent;
}

/** A button, once the session its request needs has loaded. */
async function ready(name: string): Promise<HTMLElement> {
  const button = await screen.findByRole("button", { name });
  await vi.waitFor(() => {
    expect(button.hasAttribute("disabled")).toBe(false);
  });
  return button;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a webhook Hook's part of the card", () => {
  it("has AI Office make a secret, by keyboard, and shows it once", async () => {
    const user = userEvent.setup();
    const sent = open(null);
    expect(screen.getByText(/No webhook can start it yet/)).toBeDefined();
    (await ready("Save webhook")).focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText("the-made-secret")).toBeDefined();
    expect(sent).toEqual([
      {
        path: `${url}/webhook`,
        body: { header: "x-signature-256", secret: { from: "made" } },
      },
    ]);
    expect(screen.getByText(address)).toBeDefined();
    await user.click(screen.getByRole("button", { name: "I have copied it" }));
    expect(screen.queryByText("the-made-secret")).toBeNull();
  });

  it("takes the secret the service gives, in a field that hides it", async () => {
    const user = userEvent.setup();
    const sent = open(webhook);
    await user.click(
      screen.getByRole("button", {
        name: "Change secret or header of Nightly job",
      }),
    );
    await user.click(screen.getByLabelText("Enter the one the service gives"));
    const field = screen.getByLabelText("Secret");
    expect(field.getAttribute("type")).toBe("password");
    await user.type(field, "short");
    await user.click(await ready("Save webhook"));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "at least 20 characters",
    );
    await user.type(field, "-but-now-it-is-long-enough");
    const header = screen.getByLabelText("Header the signature comes in");
    await user.clear(header);
    await user.type(header, "X-Hub-Signature-256");
    await user.click(await ready("Save webhook"));
    expect(await screen.findByText("The webhook is saved.")).toBeDefined();
    expect(sent).toEqual([
      {
        path: `${url}/webhook`,
        body: {
          header: "x-hub-signature-256",
          secret: { from: "owner", value: "short-but-now-it-is-long-enough" },
        },
      },
    ]);
  });

  it("shows the address, how to sign, the last delivery and why one was refused", () => {
    open(webhook);
    const text = document.body.textContent;
    expect(text).toContain(address);
    expect(text).toContain("x-signature-256");
    expect(text).toContain(new Date("2026-12-28T10:00:00Z").toLocaleString());
    expect(text).toContain("Its signature did not match the secret.");
    expect(text).toContain("openssl dgst -sha256 -hmac");
  });

  it("says when Webhook Hooks are off, and where to turn them on", async () => {
    open(webhook, false);
    const link = await screen.findByRole("link", { name: "Paid Features" });
    expect(link.getAttribute("href")).toBe("/general-settings#paid-features");
  });
});
