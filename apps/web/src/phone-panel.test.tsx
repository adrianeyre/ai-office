import type { Connection, PhoneInfo } from "@ai-office/shared";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { App } from "./app.tsx";
import { createAppRouter } from "./router.tsx";

// The Owner's phone on the Twilio Connection (Texts and calls PRD, FR-720 to
// FR-727, FR-736), against a stubbed server that answers as the API does.

const connection: Connection = {
  id: "connection-1",
  name: "My phone",
  type: "twilio",
  rules: {
    actionNotices: true,
    infoNotices: false,
    workComplete: false,
    floorIds: [],
  },
  detailLevel: "titles_and_summaries",
  hint: "account AC0123…",
  details: ["Sends from the number ending 001"],
  paused: false,
  status: "ok",
  consecutiveFailures: 0,
  lastDelivery: {
    id: "delivery-1",
    message: {
      kind: "action_notice",
      title: "Call: the Owner answered by phone",
      floor: null,
      aiOfficeUrl: "https://office.example/",
      githubUrl: null,
      occurredAt: "2026-12-28T09:00:00.000Z",
    },
    test: false,
    status: "delivered",
    attempts: 1,
    createdAt: "2026-12-28T09:00:00.000Z",
    nextAttemptAt: null,
    lastAttemptAt: "2026-12-28T09:00:00.000Z",
    deliveredAt: "2026-12-28T09:02:00.000Z",
    error: null,
    costUsd: 0.042,
  },
  createdAt: "2026-12-28T09:00:00.000Z",
};

const nothing: PhoneInfo = {
  number: null,
  codeExpiresAt: null,
  pinSet: false,
  callKinds: [],
  waitMinutes: 15,
  callsPerDay: 5,
  textsPerDay: 20,
  textPriceUsd: null,
  callMinutePriceUsd: null,
  onlyTells: "Calls only tell until you set a PIN.",
};

function renderPage(start: PhoneInfo) {
  let info = start;
  const sent: { method: string; url: string; body: unknown }[] = [];
  const json = (body: unknown, status = 200) =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
    );
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? "GET";
      const body = (
        typeof init?.body === "string" ? JSON.parse(init.body) : {}
      ) as Record<string, unknown>;
      const base = "/api/connections/connection-1/phone";
      if (method !== "GET") {
        sent.push({ method, url: url.replace(base, ""), body });
      }
      if (url === "/api/session") {
        return json({
          csrfToken: "csrf-token-1",
          expiresAt: "2026-12-30T12:00:00.000Z",
        });
      }
      if (url === "/api/connections") {
        return json({ connections: [connection] });
      }
      if (url === `${base}/number`) {
        info = {
          ...info,
          number: { hint: "123", confirmed: false },
          codeExpiresAt: new Date(Date.now() + 600_000).toISOString(),
        };
      } else if (url === `${base}/confirm`) {
        if (body["code"] !== "482913") {
          return json(
            { error: "phone_code_wrong", message: "That code is not right." },
            409,
          );
        }
        info = {
          ...info,
          number: { hint: "123", confirmed: true },
          codeExpiresAt: null,
        };
      } else if (url === `${base}/pin`) {
        if (body["pin"] === "123456") {
          return json(
            { error: "invalid_request", problems: ["That PIN is too easy."] },
            400,
          );
        }
        info = { ...info, pinSet: true, onlyTells: null };
      } else if (url === base && method === "PATCH") {
        info = { ...info, ...body };
      } else if (url !== base) {
        return json({ message: "Not here." }, 404);
      }
      return json(info);
    }),
  );
  render(
    <App
      router={createAppRouter(
        createMemoryHistory({
          initialEntries: ["/general-settings/connections"],
        }),
      )}
      queryClient={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    />,
  );
  return { sent };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const panel = () => screen.findByRole("region", { name: "Your phone" });

describe("the Owner's phone", () => {
  it("confirms a number with the code sent to it, and shows only its last three digits", async () => {
    const user = userEvent.setup();
    const { sent } = renderPage(nothing);
    const phone = within(await panel());
    await user.type(
      phone.getByLabelText("Your mobile number"),
      "+447700900123",
    );
    await user.click(phone.getByRole("button", { name: "Text me a code" }));
    const code = await phone.findByLabelText("The code we texted you");
    expect(phone.getByText(/is not confirmed yet/)).toBeTruthy();

    await user.type(code, "000001");
    await user.click(phone.getByRole("button", { name: "Confirm the number" }));
    expect((await phone.findByRole("alert")).textContent).toBe(
      "That code is not right.",
    );
    await user.clear(code);
    await user.type(code, "482913");
    await user.click(phone.getByRole("button", { name: "Confirm the number" }));
    await phone.findByText(/is confirmed/);
    expect((await panel()).textContent).not.toContain("7700900");
    expect(sent[0]).toEqual({
      method: "PUT",
      url: "/number",
      body: { number: "+447700900123" },
    });
  });

  it("sets a PIN, which is hidden as it is typed and then gone", async () => {
    const user = userEvent.setup();
    const { sent } = renderPage(nothing);
    const phone = within(await panel());
    expect(
      phone.getByText("Calls only tell until you set a PIN."),
    ).toBeTruthy();
    const pin = phone.getByLabelText<HTMLInputElement>("Phone PIN");
    expect(pin.type).toBe("password");
    // Refused, the page says why.
    await user.type(pin, "123456");
    await user.click(phone.getByRole("button", { name: "Set the PIN" }));
    expect((await phone.findByRole("alert")).textContent).toBe(
      "That PIN is too easy.",
    );
    await user.clear(pin);
    await user.type(pin, "482913");
    await user.click(phone.getByRole("button", { name: "Set the PIN" }));
    await phone.findByRole("button", { name: "Change the PIN" });
    expect(
      phone.getByLabelText<HTMLInputElement>("A new Phone PIN").value,
    ).toBe("");
    expect(phone.getByText(/Calls can ask you a question/)).toBeTruthy();
    expect(sent.at(-1)).toEqual({
      method: "PUT",
      url: "/pin",
      body: { pin: "482913" },
    });
  });

  it("ticks nothing at first, and saves what may ring", async () => {
    const user = userEvent.setup();
    const { sent } = renderPage(nothing);
    const phone = within(await panel());
    const boxes = phone.getAllByRole<HTMLInputElement>("checkbox");
    expect(boxes).toHaveLength(4);
    expect(boxes.every(({ checked }) => !checked)).toBe(true);
    await user.click(
      phone.getByRole("checkbox", { name: /Questions that hold work up/ }),
    );
    const wait = phone.getByLabelText("Ring after, in minutes");
    await user.clear(wait);
    await user.type(wait, "30");
    await user.type(phone.getByLabelText("Price of a text, US$"), "0.05");
    await user.click(phone.getByRole("button", { name: "Save when to ring" }));
    await phone.findByRole("status");
    expect(sent).toEqual([
      {
        method: "PATCH",
        url: "",
        body: {
          callKinds: ["questions"],
          waitMinutes: 30,
          callsPerDay: 5,
          textsPerDay: 20,
          textPriceUsd: 0.05,
          callMinutePriceUsd: null,
        },
      },
    ]);
  });

  it("shows what a call cost", async () => {
    renderPage(nothing);
    await panel();
    expect(screen.getByText(/cost US\$0\.042/)).toBeTruthy();
  });
});
