import { WebAuthnError } from "@simplewebauthn/browser";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./app.tsx";
import { passkeyBrowser, passkeyProblem } from "./passkey-browser.ts";
import { createAppRouter } from "./router.tsx";
import { location } from "./totp-settings.tsx";

// The Owner's Passkeys in API Key Management (FR-323 to FR-333), against a
// stubbed server and a stubbed authenticator.

const origin = "https://office.example";
const password = "Tr0ub4dor&3x";

const session = {
  csrfToken: "csrf-token-1",
  expiresAt: "2026-10-15T12:00:00.000Z",
};

const laptop = {
  id: "laptop",
  name: "Laptop",
  createdAt: "2026-10-01T12:00:00.000Z",
  lastUsedAt: null as string | null,
  madeFor: "office.example",
  madeForThisAddress: true,
  passwordId: null,
};
type Passkey = typeof laptop;

const made = {
  id: "aWQ",
  rawId: "aWQ",
  type: "public-key" as const,
  response: {
    clientDataJSON: "e30",
    attestationObject: "ZGF0YQ",
    transports: ["internal"],
  },
};

const firstPassword = {
  id: "first",
  first: true,
  name: "Owner",
  nickname: "",
  timeZone: "Europe/London",
  createdAt: null,
  lastUsedAt: null,
};

function stubServer({
  passkeys: start = [],
  unavailable = null,
  signedInWith = session,
  totp = { enabled: false, recoveryCodesLeft: 0 },
  passwords = [firstPassword],
  refuse = {},
}: {
  passkeys?: Passkey[];
  unavailable?: string | null;
  signedInWith?: object;
  totp?: { enabled: boolean; recoveryCodesLeft: number };
  passwords?: object[];
  /** Answers to give instead, by URL. */
  refuse?: Record<string, () => Response>;
} = {}) {
  let passkeys = start;
  const sent: { method: string; url: string; body: unknown }[] = [];
  const change = (url: string, init: RequestInit): Response => {
    const body = JSON.parse(init.body as string) as { name?: string };
    sent.push({ method: init.method ?? "", url, body });
    const refusal = refuse[url];
    if (refusal !== undefined) {
      return refusal();
    }
    if (url === "/api/passkeys/options") {
      return Response.json({ challenge: "Y2hhbGxlbmdl" });
    }
    if (url === "/api/passkeys") {
      const added = { ...laptop, id: "added", name: body.name ?? "" };
      passkeys = [...passkeys, added];
      return Response.json(added, { status: 201 });
    }
    const id = url.split("/")[3];
    if (url.endsWith("/remove")) {
      passkeys = passkeys.filter((passkey) => passkey.id !== id);
      return new Response(null, { status: 204 });
    }
    passkeys = passkeys.map((passkey) =>
      passkey.id === id ? { ...passkey, name: body.name ?? "" } : passkey,
    );
    return Response.json(passkeys.find((passkey) => passkey.id === id));
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method !== undefined && init.method !== "GET") {
        return Promise.resolve(change(url, init));
      }
      const bodies: Record<string, unknown> = {
        "/api/session": signedInWith,
        "/api/totp": totp,
        "/api/owner-passwords": { passwords },
        "/api/passkeys": { passkeys, origin, unavailable },
        "/api/gateway-keys": { keys: [] },
        "/api/gateway-keys/usage": { usage: [] },
      };
      return Promise.resolve(
        url in bodies
          ? Response.json(bodies[url])
          : Response.json({}, { status: 404 }),
      );
    }),
  );
  return { sent };
}

beforeEach(() => {
  vi.stubGlobal("scrollTo", vi.fn());
  vi.spyOn(location, "hostname").mockReturnValue("localhost");
  vi.spyOn(passkeyBrowser, "supported").mockReturnValue(true);
  vi.spyOn(passkeyBrowser, "origin").mockReturnValue(origin);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderPage() {
  render(
    <App
      router={createAppRouter(
        createMemoryHistory({ initialEntries: ["/api-keys"] }),
      )}
      queryClient={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    />,
  );
}

const section = async () =>
  within(await screen.findByRole("region", { name: "Passkeys" }));

async function passkeyCard(name: string) {
  const heading = await (
    await section()
  ).findByRole("heading", { level: 3, name });
  const card = heading.closest<HTMLElement>("[data-slot=card]");
  if (card === null) {
    throw new Error(`${name} is not in a card.`);
  }
  return within(card);
}

const addForm = async () =>
  within(await screen.findByRole("form", { name: "Add a passkey" }));

describe("adding a passkey", () => {
  it("takes a name and the password, then asks the authenticator (FR-323, FR-325)", async () => {
    const { sent } = stubServer();
    const create = vi.spyOn(passkeyBrowser, "create").mockResolvedValue(made);
    renderPage();
    const form = await addForm();
    const add = form.getByRole("button", { name: "Add passkey" });
    await userEvent.click(add);
    expect(form.getByText("Give the passkey a name.")).toBeDefined();
    await userEvent.type(form.getByLabelText("Name"), " My phone ");
    await userEvent.click(add);
    expect(form.getByText("Enter your current password.")).toBeDefined();
    expect(sent).toEqual([]);

    await userEvent.type(
      form.getByLabelText("Your current password"),
      password,
    );
    await userEvent.click(add);
    expect((await form.findByRole("status")).textContent).toContain(
      "Added My phone.",
    );
    expect(create).toHaveBeenCalledWith({ challenge: "Y2hhbGxlbmdl" });
    expect(sent).toEqual([
      {
        method: "POST",
        url: "/api/passkeys/options",
        body: { currentPassword: password },
      },
      {
        method: "POST",
        url: "/api/passkeys",
        body: { name: "My phone", response: made },
      },
    ]);
    expect(
      (await passkeyCard("My phone")).getByText(/Never used/),
    ).toBeDefined();
  });

  it("asks for the authenticator app's code when TOTP is on", async () => {
    const { sent } = stubServer({
      totp: { enabled: true, recoveryCodesLeft: 10 },
    });
    vi.spyOn(passkeyBrowser, "create").mockResolvedValue(made);
    renderPage();
    const form = await addForm();
    await userEvent.type(form.getByLabelText("Name"), "Phone");
    await userEvent.type(
      form.getByLabelText("Your current password"),
      password,
    );
    await userEvent.type(
      await form.findByLabelText("Code from your authenticator app"),
      "123456",
    );
    await userEvent.click(form.getByRole("button", { name: "Add passkey" }));
    await form.findByRole("status");
    expect(sent[0]?.body).toEqual({
      currentPassword: password,
      code: "123456",
    });
  });

  it("says when the password is wrong, or the authenticator made none, and adds nothing", async () => {
    const refuse: Record<string, () => Response> = {
      "/api/passkeys/options": () =>
        Response.json({ error: "wrong_password" }, { status: 422 }),
    };
    const { sent } = stubServer({ refuse });
    vi.spyOn(passkeyBrowser, "create").mockRejectedValue(
      new DOMException("No.", "NotAllowedError"),
    );
    renderPage();
    const form = await addForm();
    const tryAgain = async () => {
      await userEvent.type(
        form.getByLabelText("Your current password"),
        password,
      );
      await userEvent.click(form.getByRole("button", { name: "Add passkey" }));
    };
    await userEvent.type(form.getByLabelText("Name"), "Phone");
    await tryAgain();
    expect(
      await form.findByText("That is not your current password."),
    ).toBeDefined();
    delete refuse["/api/passkeys/options"];
    await tryAgain();
    expect(
      await form.findByText(/^No passkey was made: it was cancelled/),
    ).toBeDefined();
    expect(sent.map(({ url }) => url)).not.toContain("/api/passkeys");
  });

  it("cannot be done in a session begun with an API key", async () => {
    stubServer({ signedInWith: { ...session, gatewayKeyId: "laptop-key" } });
    renderPage();
    const form = await addForm();
    expect((await form.findByRole("note")).textContent).toContain(
      "You signed in with an API key",
    );
    expect(
      form.getByRole<HTMLButtonElement>("button", { name: "Add passkey" })
        .disabled,
    ).toBe(true);
  });

  it.each([
    ["insecure", origin, true, "Browsers allow passkeys only over HTTPS"],
    ["ip_address", origin, true, "never an IP address"],
    [null, "http://localhost:3045", true, "Open it there to add one."],
    [null, origin, false, "This browser cannot use passkeys."],
  ])(
    "says why it cannot be done here: %s, opened at %s (FR-331)",
    async (unavailable, openedAt, supported, why) => {
      stubServer({ unavailable, passkeys: [laptop] });
      vi.spyOn(passkeyBrowser, "origin").mockReturnValue(openedAt);
      vi.spyOn(passkeyBrowser, "supported").mockReturnValue(supported);
      renderPage();
      const passkeys = await section();
      expect((await passkeys.findByRole("note")).textContent).toContain(why);
      expect(screen.queryByRole("form", { name: "Add a passkey" })).toBeNull();
      // Those there are can still be seen to.
      expect(
        passkeys.getByRole("button", { name: "Remove Laptop" }),
      ).toBeDefined();
    },
  );

  it("stops at 20 (FR-323)", async () => {
    stubServer({
      passkeys: Array.from({ length: 20 }, (_, index) => ({
        ...laptop,
        id: `p${String(index)}`,
        name: `Passkey ${String(index)}`,
      })),
    });
    renderPage();
    expect(
      await (await section()).findByText(/the most there may be/),
    ).toBeDefined();
    expect(screen.queryByRole("form", { name: "Add a passkey" })).toBeNull();
  });
});

describe("the list of passkeys", () => {
  it("shows when each was added and last used, and the address it was made for (FR-324, FR-332)", async () => {
    const lastUsedAt = "2026-10-08T09:30:00.000Z";
    stubServer({
      signedInWith: { ...session, passkeyId: "laptop" },
      passkeys: [
        { ...laptop, lastUsedAt },
        {
          ...laptop,
          id: "old",
          name: "Old key",
          madeFor: "old.example",
          madeForThisAddress: false,
        },
      ],
    });
    renderPage();
    const used = await passkeyCard("Laptop");
    expect(
      used.getByText(
        new RegExp(`Last used ${new Date(lastUsedAt).toLocaleString()}`),
      ),
    ).toBeDefined();
    expect(used.getByText("made for office.example")).toBeDefined();
    expect(await used.findByText("You are signed in with it")).toBeDefined();
    const old = await passkeyCard("Old key");
    expect(old.getByText("made for old.example")).toBeDefined();
    expect(old.getByText(/It cannot sign in here/)).toBeDefined();
    // Signed in with a Passkey, so with no password.
    expect(screen.getAllByText("You are signed in with it")).toHaveLength(1);
  });

  it("says whose each is when several people sign in", async () => {
    stubServer({
      passwords: [
        firstPassword,
        {
          ...firstPassword,
          id: "sam",
          first: false,
          name: "Sam",
          createdAt: laptop.createdAt,
        },
      ],
      passkeys: [{ ...laptop, passwordId: "sam" as unknown as null }],
    });
    renderPage();
    expect(
      await (await passkeyCard("Laptop")).findByText(/Signs in as Sam/),
    ).toBeDefined();
  });

  it("renames one with the session alone (FR-325)", async () => {
    const { sent } = stubServer({ passkeys: [laptop] });
    renderPage();
    const card = await passkeyCard("Laptop");
    const name = card.getByLabelText("Name");
    await userEvent.clear(name);
    await userEvent.type(name, "Work laptop");
    await userEvent.click(card.getByRole("button", { name: "Save name" }));
    expect(
      (await passkeyCard("Work laptop")).getByRole("status").textContent,
    ).toBe("Saved.");
    expect(sent).toEqual([
      {
        method: "PUT",
        url: "/api/passkeys/laptop",
        body: { name: "Work laptop" },
      },
    ]);
  });

  it("removes one with the password, and says when sign-in goes back to it (FR-325, FR-333)", async () => {
    const { sent } = stubServer({ passkeys: [laptop] });
    renderPage();
    const card = await passkeyCard("Laptop");
    await userEvent.click(card.getByRole("button", { name: "Remove Laptop" }));
    expect(
      card.getByText(/It is your last passkey: sign-in goes back to your/),
    ).toBeDefined();
    const remove = card.getByRole("button", { name: "Remove passkey" });
    await userEvent.click(remove);
    expect(sent).toEqual([]);
    await userEvent.type(
      card.getByLabelText("Your current password"),
      password,
    );
    await userEvent.click(remove);
    expect(
      await (
        await section()
      ).findByText(
        /^Removed Laptop\. It was your last passkey, so you sign in with your password again\./,
      ),
    ).toBeDefined();
    expect(sent).toEqual([
      {
        method: "POST",
        url: "/api/passkeys/laptop/remove",
        body: { currentPassword: password },
      },
    ]);
    await vi.waitFor(() => {
      expect(
        screen.queryByRole("heading", { level: 3, name: "Laptop" }),
      ).toBeNull();
    });
  });
});

describe("what the browser says went wrong", () => {
  const error = (
    code: ConstructorParameters<typeof WebAuthnError>[0]["code"],
  ) => new WebAuthnError({ message: "No.", code, cause: new Error("No.") });

  it.each([
    [
      error("ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED"),
      "already holds a passkey of yours",
    ],
    [
      error("ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT"),
      "Use one with a fingerprint, a face or a PIN.",
    ],
    [error("ERROR_INVALID_RP_ID"), "only at AI Office's own address"],
    [new Error("Anything else"), "The browser could not make a passkey."],
  ])("is put in plain words: %s", (cause, said) => {
    expect(passkeyProblem(cause, "adding")).toContain(said);
  });

  it("a WebAuthnError passes a cancellation through", () => {
    expect(
      passkeyProblem(
        new WebAuthnError({
          message: "No.",
          code: "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY",
          cause: new DOMException("No.", "NotAllowedError"),
        }),
        "signing in",
      ),
    ).toMatch(/^No passkey was used/);
  });
});
