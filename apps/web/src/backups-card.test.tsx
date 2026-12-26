import type { Backup, BackupSettings } from "@ai-office/shared";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./app.tsx";
import { createAppRouter } from "./router.tsx";
import { location } from "./totp-settings.tsx";

// Backups in General Settings, and Overview's reminder (issues #134 to
// #136), against a stubbed server that, like the real one, never sends the
// passphrase or the storage's credentials back.

const none: BackupSettings = {
  enabled: false,
  time: "02:00",
  timeZone: "Europe/London",
  keep: 14,
  destination: "folder",
  folder: null,
  s3: null,
  hasS3Credentials: false,
  hasPassphrase: false,
  savedElsewhereAt: null,
};
const setUp: BackupSettings = {
  ...none,
  enabled: true,
  folder: "/backups",
  hasPassphrase: true,
  savedElsewhereAt: "2026-12-26T09:00:00.000Z",
};
const passed: Backup = {
  name: "ai-office-20261226T020000Z-0123abcd.aiobackup",
  trigger: "schedule",
  destination: "the folder /backups",
  status: "passed",
  startedAt: "2026-12-26T02:00:00.000Z",
  finishedAt: "2026-12-26T02:01:00.000Z",
  sizeBytes: 5 * 1024 * 1024,
  appVersion: "2.6.1",
  error: null,
};

function stubServer(
  options: {
    settings?: BackupSettings;
    backups?: Backup[];
    test?: { ok: boolean; message: string | null };
    put?: Response;
  } = {},
) {
  const state = {
    settings: options.settings ?? none,
    backups: options.backups ?? [],
    reminder: true,
  };
  const puts: Record<string, unknown>[] = [];
  const posts: string[] = [];
  const overview = () => ({
    settings: state.settings,
    nextAt: state.settings.enabled ? "2026-12-27T02:00:00.000Z" : null,
    backups: state.backups,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const json = (body: unknown, status = 200) =>
        Promise.resolve(Response.json(body, { status }));
      if (init?.method === "PUT" && url === "/api/office/backups/settings") {
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        puts.push(body);
        if (options.put !== undefined) {
          return Promise.resolve(options.put.clone());
        }
        state.settings = {
          ...setUp,
          destination: body["destination"] as "folder" | "s3",
          folder: (body["folder"] as string | undefined) ?? null,
          s3: (body["s3"] as BackupSettings["s3"] | undefined) ?? null,
          hasS3Credentials: body["s3Credentials"] !== undefined,
        };
        return json(state.settings);
      }
      if (init?.method === "POST") {
        posts.push(url);
        if (url === "/api/office/backups/test") {
          return json(options.test ?? { ok: true, message: null });
        }
        if (url === "/api/office/backups") {
          state.backups = [
            {
              ...passed,
              name: "ai-office-20261226T100000Z-4567cdef.aiobackup",
              trigger: "owner",
              status: "making",
              finishedAt: null,
              sizeBytes: null,
            },
            ...state.backups,
          ];
          return json(overview(), 202);
        }
        if (url === "/api/office/backups/reminder/dismiss") {
          state.reminder = false;
          return json({ show: false });
        }
      }
      switch (url) {
        case "/api/office/backups":
          return json(overview());
        case "/api/office/backups/reminder":
          return json({ show: state.reminder && !state.settings.enabled });
        case "/api/working-now":
          return json({ work: [], managers: [] });
        case "/api/session":
          return json({
            csrfToken: "csrf-token-1",
            expiresAt: "2027-01-10T12:00:00.000Z",
          });
        default:
          return json({}, 404);
      }
    }),
  );
  return { puts, posts, state };
}

const renderAt = (path: string) =>
  render(
    <App
      router={createAppRouter(createMemoryHistory({ initialEntries: [path] }))}
      queryClient={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    />,
  );

async function card() {
  renderAt("/general-settings");
  const heading = await screen.findByRole("heading", { name: "Backups" });
  const element = heading.closest<HTMLElement>("[data-slot=card]");
  if (element === null) {
    throw new Error("The Backups heading is not in a card.");
  }
  const found = within(element);
  await found.findByRole("form", { name: "Backups" });
  return found;
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("scrollTo", vi.fn());
  vi.spyOn(location, "hostname").mockReturnValue("localhost");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const passphrase = "correct horse battery staple";

describe("the Backups card", () => {
  it("warns that a folder is lost with the machine", async () => {
    stubServer();
    const backups = await card();
    expect(backups.getByText(/are lost with the machine/)).toBeDefined();
    await userEvent.click(
      backups.getByRole("radio", { name: "S3-compatible storage" }),
    );
    expect(backups.queryByText(/are lost with the machine/)).toBeNull();
  });

  it("starts none until the Owner confirms the passphrase and ENCRYPTION_KEY are saved", async () => {
    const { puts } = stubServer();
    const backups = await card();
    expect(backups.getByRole("button", { name: "Back up now" })).toHaveProperty(
      "disabled",
      true,
    );

    await userEvent.click(
      backups.getByRole("checkbox", { name: "Make a Backup every day" }),
    );
    await userEvent.type(backups.getByLabelText("Folder"), "/backups");
    await userEvent.type(
      backups.getByLabelText("Your current password"),
      "my password",
    );
    const save = backups.getByRole("button", { name: "Save" });
    await userEvent.click(save);
    expect(backups.getByRole("alert").textContent).toBe(
      "Choose a backup passphrase.",
    );
    await userEvent.type(
      backups.getByLabelText("Backup passphrase"),
      passphrase,
    );
    await userEvent.click(save);
    expect(backups.getByRole("alert").textContent).toContain(
      "saved somewhere else",
    );
    expect(puts).toEqual([]);

    await userEvent.click(
      backups.getByRole("checkbox", { name: /I have saved the passphrase/ }),
    );
    await userEvent.click(save);
    await backups.findByText("Saved.");
    expect(puts).toEqual([
      {
        enabled: true,
        time: "02:00",
        keep: 14,
        destination: "folder",
        folder: "/backups",
        passphrase,
        savedElsewhere: true,
        currentPassword: "my password",
      },
    ]);
    // Typed once: it is not on the page any more.
    expect(backups.getByLabelText("Backup passphrase")).toHaveProperty(
      "value",
      "",
    );
    expect(
      backups.getByText(/A new one is for later Backups only/),
    ).toBeDefined();
    expect(backups.getByRole("button", { name: "Back up now" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("sends the storage's credentials once, and never shows them", async () => {
    const { puts } = stubServer({ settings: setUp });
    const backups = await card();
    await userEvent.click(
      backups.getByRole("radio", { name: "S3-compatible storage" }),
    );
    for (const [label, value] of [
      ["Endpoint", "https://s3.example.com"],
      ["Region", "eu-west-2"],
      ["Bucket", "backups"],
      ["Access key ID", "AKIAEXAMPLEKEY"],
      ["Secret access key", "a-storage-secret"],
      ["Your current password", "my password"],
    ] as const) {
      await userEvent.type(backups.getByLabelText(label), value);
    }
    await userEvent.click(backups.getByRole("button", { name: "Save" }));
    await backups.findByText("Saved.");
    expect(puts).toMatchObject([
      {
        destination: "s3",
        s3: { endpoint: "https://s3.example.com", folder: "" },
        s3Credentials: {
          accessKeyId: "AKIAEXAMPLEKEY",
          secretAccessKey: "a-storage-secret",
        },
      },
    ]);
    expect(puts[0]).not.toHaveProperty("passphrase");
    expect(backups.getByLabelText("Secret access key")).toHaveProperty(
      "value",
      "",
    );
    expect(backups.getByText(/Credentials are stored/)).toBeDefined();
  });

  it("refuses storage on an internal host before it is sent", async () => {
    const { puts } = stubServer({ settings: setUp });
    const backups = await card();
    await userEvent.click(
      backups.getByRole("radio", { name: "S3-compatible storage" }),
    );
    await userEvent.type(
      backups.getByLabelText("Endpoint"),
      "http://169.254.169.254",
    );
    await userEvent.type(backups.getByLabelText("Region"), "eu-west-2");
    await userEvent.type(backups.getByLabelText("Bucket"), "backups");
    await userEvent.click(backups.getByRole("button", { name: "Save" }));
    expect(backups.getByRole("alert").textContent).toContain(
      "ALLOWED_INTERNAL_HOSTS",
    );
    expect(puts).toEqual([]);
  });

  it("says by the password when it is wrong", async () => {
    stubServer({
      settings: setUp,
      put: Response.json({ error: "wrong_password" }, { status: 422 }),
    });
    const backups = await card();
    const keep = backups.getByLabelText("How many to keep");
    await userEvent.clear(keep);
    await userEvent.type(keep, "30");
    await userEvent.type(
      backups.getByLabelText("Your current password"),
      "not it",
    );
    await userEvent.click(backups.getByRole("button", { name: "Save" }));
    await backups.findByText("That is not your current password.");
  });

  it("tests the storage, showing its own error", async () => {
    stubServer({
      settings: setUp,
      test: { ok: false, message: "Access Denied (AccessDenied)" },
    });
    const backups = await card();
    await userEvent.click(backups.getByRole("button", { name: "Test" }));
    expect((await backups.findByRole("alert")).textContent).toBe(
      "Access Denied (AccessDenied)",
    );
  });

  it("lists each Backup with its size, version and whether it restored, and makes one now", async () => {
    const { posts } = stubServer({
      settings: setUp,
      backups: [
        passed,
        {
          ...passed,
          name: "ai-office-20261225T020000Z-89abcdef.aiobackup",
          status: "failed",
          sizeBytes: null,
          error: "the disk is full",
        },
      ],
    });
    const backups = await card();
    const rows = () => backups.getAllByRole("row").slice(1);
    expect(rows()).toHaveLength(2);
    expect(rows()[0]?.textContent).toMatch(
      /5\.0 MB.*2\.6\.1.*Restored successfully in a test/,
    );
    expect(rows()[1]?.textContent).toContain("Failed: the disk is full");
    await userEvent.click(backups.getByRole("button", { name: "Back up now" }));
    await backups.findByText("Being made");
    expect(posts).toEqual(["/api/office/backups"]);
    expect(backups.getByRole("button", { name: "Back up now" })).toHaveProperty(
      "disabled",
      true,
    );
    // Nothing here restores one.
    expect(backups.queryByRole("button", { name: /restore/i })).toBeNull();
  });
});

describe("Overview's reminder", () => {
  it("says no Backups are set up, links to them, and goes when dismissed", async () => {
    const { posts } = stubServer();
    renderAt("/overview");
    const reminder = await screen.findByRole("note", { name: "Backups" });
    expect(reminder.textContent).toContain("No Backups are set up");
    expect(
      within(reminder)
        .getByRole("link", { name: "Set up Backups" })
        .getAttribute("href"),
    ).toBe("/general-settings#backups");
    await userEvent.click(
      within(reminder).getByRole("button", {
        name: "Dismiss the Backups reminder",
      }),
    );
    await vi.waitFor(() => {
      expect(screen.queryByRole("note", { name: "Backups" })).toBeNull();
    });
    expect(posts).toEqual(["/api/office/backups/reminder/dismiss"]);
  });

  it("is not there once Backups are set up", async () => {
    stubServer({ settings: setUp });
    renderAt("/overview");
    await screen.findByRole("heading", { name: "Overview" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByRole("note", { name: "Backups" })).toBeNull();
  });
});
