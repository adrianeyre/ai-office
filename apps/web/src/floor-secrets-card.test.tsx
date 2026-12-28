import { defaultQualitySettings, type FloorSecret } from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { describeEvent } from "./event-text.ts";
import { FloorSecretsCard } from "./floor-secrets-card.tsx";

// A Floor's Secrets in its admin (ADR 0023; Steering work in flight PRD,
// FR-190 to FR-192), against a stubbed server: names and Stages listed,
// never a value; the warning word for word; a secret added, re-ticked,
// given a new value and deleted.

const floor = {
  id: "web-shop",
  name: "Web shop",
  repository: "adrianeyre/web-shop",
  githubRepositoryId: 1,
  template: { id: "development", name: "Development" },
  theme: "office" as const,
  defaultBranch: "main",
  setupCommand: "",
  testCommand: "",
  mergePolicy: "send_to_me" as const,
  roundCap: 3,
  stallDetection: true,
  proofsRequired: false,
  mergeWatch: true,
  ownerOnlyPaths: [],
  changedLinesLimit: null,
  ...defaultQualitySettings,
  previewCommand: "",
  previewPort: null,
  briefOutput: false,
  tokenCaps: { daily: null, monthly: null },
  concurrencyLimit: null,
  priority: 0,
  requiredReviewerAgentIds: [],
  planApproval: true,
  mostAgents: 8,
  spinOffFromChat: true,
  hourlyStatusUpdates: true,
  workHours: null,
  freshStartThreshold: 85,
  learnFromCorrections: true,
  correctionsDay: 1,
  correctionsTime: "09:00",
  correctionsTokenCap: null,
  skillProposals: false,
  skillProposalsTokenCap: null,
  alertSeverities: [],
  deployments: null,
  productionWatch: null,
  stagedRollouts: null,
  gitIdentity: null,
  createdAt: "2026-10-01T00:00:00.000Z",
  archivedAt: null,
};

const at = "2026-12-15T09:00:00.000Z";

interface Sent {
  method: string;
  url: string;
  body: unknown;
  csrf: string | null;
}

function stubServer(initial: FloorSecret[] = []) {
  const secrets = [...initial];
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined;
      if (method !== "GET") {
        sent.push({
          method,
          url,
          body,
          csrf: new Headers(init?.headers).get("x-csrf-token"),
        });
      }
      if (url === "/api/session") {
        return Promise.resolve(
          Response.json({ csrfToken: "csrf-token-1", expiresAt: at }),
        );
      }
      if (url === "/api/floors/web-shop/secrets") {
        if (method === "POST") {
          const made = {
            name: String(body?.["name"]),
            stages: body?.["stages"] as FloorSecret["stages"],
            createdAt: at,
            updatedAt: at,
          };
          secrets.push(made);
          return Promise.resolve(Response.json(made, { status: 201 }));
        }
        return Promise.resolve(Response.json({ secrets }));
      }
      const one = /^\/api\/floors\/web-shop\/secrets\/([A-Z_0-9]+)$/.exec(url);
      const index = secrets.findIndex(({ name }) => name === one?.[1]);
      const kept = secrets[index];
      if (one !== null && kept !== undefined) {
        if (method === "DELETE") {
          secrets.splice(index, 1);
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        const changed = {
          ...kept,
          ...(body?.["stages"] === undefined
            ? {}
            : { stages: body["stages"] as FloorSecret["stages"] }),
        };
        secrets[index] = changed;
        return Promise.resolve(Response.json(changed));
      }
      return Promise.resolve(Response.json({}, { status: 404 }));
    }),
  );
  return { sent, secrets };
}

const renderCard = (archivedAt: string | null = null) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <FloorSecretsCard floor={{ ...floor, archivedAt }} />
    </QueryClientProvider>,
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a Floor's Secrets in its admin", () => {
  it("warns that the Models see the values, and that the host must still be allowed", async () => {
    stubServer();
    renderCard();
    const note = await screen.findByRole("note", {
      name: "About Floor Secrets",
    });
    expect(note.textContent).toContain(
      "Use test-only credentials: this Floor's Models will see these values.",
    );
    expect(note.textContent).toContain("allowed hosts");
    expect(
      await screen.findByText("No secrets: this Floor's sandboxes get none."),
    ).toBeTruthy();
  });

  it("lists each secret by name and Stages, never a value", async () => {
    stubServer([
      {
        name: "TEST_DATABASE_URL",
        stages: ["work", "qa"],
        createdAt: at,
        updatedAt: at,
      },
      { name: "QA_LOGIN", stages: ["qa"], createdAt: at, updatedAt: at },
    ]);
    renderCard();
    const row = await screen.findByRole("listitem", {
      name: "TEST_DATABASE_URL",
    });
    expect(row.textContent).toContain("Given to Work and QA sandboxes");
    expect(
      within(row).getByRole<HTMLInputElement>("checkbox", {
        name: "TEST_DATABASE_URL for QA sandboxes",
      }).checked,
    ).toBe(true);
    const qa = screen.getByRole("listitem", { name: "QA_LOGIN" });
    expect(
      within(qa).getByRole<HTMLInputElement>("checkbox", {
        name: "QA_LOGIN for Work sandboxes",
      }).checked,
    ).toBe(false);
  });

  it("adds a secret with its Stages, then clears the value from the form", async () => {
    const { sent } = stubServer();
    renderCard();
    await userEvent.type(
      await screen.findByLabelText("Name"),
      "TEST_DATABASE_URL",
    );
    const value = screen.getByLabelText<HTMLInputElement>("Value");
    expect(value.type).toBe("password");
    await userEvent.type(value, "postgres://test@db");
    await userEvent.click(
      screen.getByRole("checkbox", { name: "New secret for QA sandboxes" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Add secret" }));
    expect(await screen.findByRole("status")).toHaveProperty(
      "textContent",
      "Added TEST_DATABASE_URL.",
    );
    expect(sent).toEqual([
      {
        method: "POST",
        url: "/api/floors/web-shop/secrets",
        body: {
          name: "TEST_DATABASE_URL",
          value: "postgres://test@db",
          stages: ["work"],
        },
        csrf: "csrf-token-1",
      },
    ]);
    expect(value.value).toBe("");
    expect(
      await screen.findByRole("listitem", { name: "TEST_DATABASE_URL" }),
    ).toBeTruthy();
  });

  it("refuses a name that is not an environment variable's, sending nothing", async () => {
    const { sent } = stubServer();
    renderCard();
    await userEvent.type(await screen.findByLabelText("Name"), "lower-case");
    await userEvent.type(screen.getByLabelText("Value"), "x");
    await userEvent.click(screen.getByRole("button", { name: "Add secret" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "environment variable",
    );
    expect(sent).toEqual([]);
  });

  it("re-ticks a secret's Stages, gives it a new value and deletes it", async () => {
    const { sent } = stubServer([
      {
        name: "TEST_DATABASE_URL",
        stages: ["work", "qa"],
        createdAt: at,
        updatedAt: at,
      },
    ]);
    renderCard();
    await userEvent.click(
      await screen.findByRole("checkbox", {
        name: "TEST_DATABASE_URL for Work sandboxes",
      }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Replace TEST_DATABASE_URL's value" }),
    );
    await userEvent.type(screen.getByLabelText("New value"), "postgres://new");
    await userEvent.click(
      screen.getByRole("button", { name: "Save new value" }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Delete TEST_DATABASE_URL" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Yes, delete TEST_DATABASE_URL" }),
    );
    expect(
      await screen.findByText("No secrets: this Floor's sandboxes get none."),
    ).toBeTruthy();
    const url = "/api/floors/web-shop/secrets/TEST_DATABASE_URL";
    expect(sent).toEqual([
      {
        method: "PATCH",
        url,
        body: { stages: ["qa"] },
        csrf: "csrf-token-1",
      },
      {
        method: "PATCH",
        url,
        body: { value: "postgres://new" },
        csrf: "csrf-token-1",
      },
      { method: "DELETE", url, body: undefined, csrf: "csrf-token-1" },
    ]);
  });

  it("on an archived Floor, only deletes", async () => {
    stubServer([
      {
        name: "TEST_DATABASE_URL",
        stages: ["work"],
        createdAt: at,
        updatedAt: at,
      },
    ]);
    renderCard("2026-12-01T00:00:00.000Z");
    expect(
      await screen.findByRole("button", { name: "Delete TEST_DATABASE_URL" }),
    ).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Add a secret" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Replace TEST_DATABASE_URL's value",
      }),
    ).toBeNull();
  });
});

describe("a Floor Secret's change in the Activity Feed", () => {
  it("names the secret and its Stages, never a value", () => {
    const changed = {
      type: "config.changed" as const,
      version: 1 as const,
      scope: "floor" as const,
      floorId: "web-shop",
      keys: ["secrets.TEST_DATABASE_URL"],
    };
    expect(
      describeEvent({
        ...changed,
        floorSecret: {
          name: "TEST_DATABASE_URL",
          stages: ["work", "qa"],
          change: "added",
        },
      }),
    ).toBe(
      "Floor Secret TEST_DATABASE_URL added: given to Work and QA sandboxes.",
    );
    expect(
      describeEvent({
        ...changed,
        keys: ["secrets.TEST_DATABASE_URL.stages"],
        floorSecret: {
          name: "TEST_DATABASE_URL",
          stages: ["qa"],
          change: "changed",
        },
      }),
    ).toBe("Floor Secret TEST_DATABASE_URL changed: given to QA sandboxes.");
    expect(
      describeEvent({
        ...changed,
        floorSecret: {
          name: "TEST_DATABASE_URL",
          stages: ["work"],
          change: "deleted",
        },
      }),
    ).toBe(
      "Floor Secret TEST_DATABASE_URL deleted; it was given to Work sandboxes.",
    );
  });
});
