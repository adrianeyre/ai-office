import {
  defaultFloorSettings,
  type Deployment,
  type DeploymentWorkflows,
  type Floor,
  type FloorDeployments,
  type MergedIssues,
} from "@ai-office/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DeploymentsCard } from "./deployments-card.tsx";
import { DeploymentsPanel, ReachedEnvironments } from "./deployments.tsx";
import { chooseOption, optionsOf } from "./testing/select.ts";

// What a Floor has deployed, and its settings (Deployments PRD, FR-435 to
// FR-447).

const at = "2026-12-27T09:00:00.000Z";
const old = "a1b2c3d".padEnd(40, "0");
const next = "f0f0f0f".padEnd(40, "1");

const deployment = (changes: Partial<Deployment> = {}): Deployment => ({
  id: "one",
  environment: "production",
  environmentName: "production",
  commitSha: old,
  state: "succeeded",
  rollback: false,
  pullRequests: [],
  reason: "",
  runUrl: "https://github.com/a/b/actions/runs/1",
  createdAt: at,
  endedAt: at,
  ...changes,
});

const overview = (
  changes: Partial<FloorDeployments> = {},
): FloorDeployments => ({
  configured: true,
  environments: [
    {
      kind: "staging",
      name: "staging",
      live: deployment({ environment: "staging", commitSha: next }),
      active: null,
      waiting: null,
      latest: null,
      notLive: 0,
    },
    {
      kind: "production",
      name: "live",
      live: deployment(),
      active: null,
      waiting: null,
      latest: null,
      notLive: 3,
    },
  ],
  ready: null,
  notReady: null,
  rollback: null,
  rolledBack: null,
  recent: [],
  problem: null,
  ...changes,
});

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
  archivedAt: null,
};

/** An API that answers with these, and what it was sent. */
const serve = (answers: {
  overview?: FloorDeployments;
  merged?: MergedIssues;
  workflows?: DeploymentWorkflows;
  refuse?: string;
}) => {
  const sent: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "EventSource",
    class {
      addEventListener() {
        // Nothing happens on the Floor.
      }
      close() {
        // Nothing to close.
      }
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url === "/api/session") {
        return Promise.resolve(
          Response.json({ csrfToken: "csrf-token-1", expiresAt: at }),
        );
      }
      if (init?.method !== undefined && init.method !== "GET") {
        const body = JSON.parse(init.body as string) as object;
        sent.push({ method: init.method, url, body });
        return Promise.resolve(
          answers.refuse !== undefined
            ? Response.json(
                { error: "x", message: answers.refuse },
                { status: 409 },
              )
            : Response.json(
                init.method === "PATCH" ? { ...floor, ...body } : deployment(),
              ),
        );
      }
      return Promise.resolve(
        Response.json(
          url.includes("/workflows")
            ? (answers.workflows ?? { permitted: true, workflows: [] })
            : url.endsWith("/merged")
              ? (answers.merged ?? { issues: [] })
              : (answers.overview ?? overview()),
        ),
      );
    }),
  );
  return sent;
};

const show = (children: React.ReactNode) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {children}
    </QueryClientProvider>,
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a Floor's Deployments", () => {
  it("shows each Environment's commit, since when, and how far behind it is", async () => {
    serve({});
    show(<DeploymentsPanel floorId="web-shop" />);
    const list = await screen.findByRole("list", { name: "Environments" });
    const [staging, production] = within(list).getAllByRole("listitem");
    expect(staging?.textContent).toContain("f0f0f0f is live since 27 Dec 2026");
    expect(staging?.textContent).toContain("Everything merged is live.");
    expect(production?.textContent).toContain("live (production)");
    expect(production?.textContent).toContain(
      "3 merged pull requests are not live yet.",
    );
  });

  it("shows nothing on a Floor without Deployments", async () => {
    serve({ overview: overview({ configured: false, environments: [] }) });
    const { container } = show(<DeploymentsPanel floorId="web-shop" />);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(container.textContent).toBe("");
  });

  it("says that GitHub's protection rules hold one", async () => {
    const shown = overview();
    serve({
      overview: {
        ...shown,
        environments: shown.environments.map((each) =>
          each.kind === "production"
            ? {
                ...each,
                active: deployment({
                  commitSha: next,
                  state: "waiting_for_github",
                  endedAt: null,
                }),
              }
            : each,
        ),
      },
    });
    show(<DeploymentsPanel floorId="web-shop" />);
    expect(
      await screen.findByText("Waiting for GitHub's protection rules"),
    ).toBeDefined();
  });

  it("lists what is ready as text, and deploys exactly the commit shown", async () => {
    const sent = serve({
      overview: overview({
        ready: {
          commitSha: next,
          pullRequests: [
            { number: 31, title: "<b>Basket</b>", url: "https://x.example/31" },
            { number: 33, title: "Totals", url: "https://x.example/33" },
          ],
        },
      }),
    });
    show(<DeploymentsPanel floorId="web-shop" />);
    const list = await screen.findByRole("list", {
      name: "Pull requests ready for production",
    });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toEqual(["#31 <b>Basket</b>", "#33 Totals"]);
    await userEvent.click(
      await screen.findByRole("button", { name: "Deploy f0f0f0f to live" }),
    );
    expect(sent).toEqual([
      {
        method: "POST",
        url: "/api/floors/web-shop/deployments",
        body: { commitSha: next },
      },
    ]);
  });

  it("shows what a rollback takes out, warns of the database, and says why it was refused", async () => {
    const sent = serve({
      refuse: "Production has been deployed to since.",
      overview: overview({
        rollback: {
          deploymentId: "two",
          commitSha: old,
          pullRequests: [
            {
              number: 33,
              title: "Totals",
              url: "https://x.example/33",
              migration: true,
            },
          ],
        },
      }),
    });
    show(<DeploymentsPanel floorId="web-shop" />);
    expect(
      (await screen.findByText(/Database changes are not undone/)).textContent,
    ).toContain("#33 changed a migration");
    await userEvent.click(
      screen.getByRole("button", { name: "Roll back to a1b2c3d" }),
    );
    expect(sent[0]).toMatchObject({
      url: "/api/floors/web-shop/deployments/two/roll-back",
      body: { commitSha: old },
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Production has been deployed to since.",
    );
  });

  it("asks the Owner to say that they saw a rollback, and why it was", async () => {
    const sent = serve({
      overview: overview({
        notReady: "Production was rolled back.",
        rolledBack: deployment({
          id: "back",
          rollback: true,
          reason: "The Deployment of f0f0f0f failed.",
        }),
      }),
    });
    show(<DeploymentsPanel floorId="web-shop" />);
    expect(
      await screen.findByText(/The Deployment of f0f0f0f failed\./),
    ).toBeDefined();
    await userEvent.click(
      screen.getByRole("button", { name: "I have seen it" }),
    );
    expect(sent[0]?.url).toBe("/api/floors/web-shop/deployments/back/seen");
  });

  it("says which Environments a merged issue has reached", async () => {
    serve({
      merged: {
        issues: [
          {
            issue: 7,
            pullRequests: [31],
            environments: [
              { kind: "staging", name: "staging", live: true },
              { kind: "production", name: "live", live: false },
            ],
          },
        ],
      },
    });
    show(<ReachedEnvironments floorId="web-shop" pullRequest={31} />);
    expect(await screen.findByText("Live in staging")).toBeDefined();
    expect(screen.getByText("Not in live")).toBeDefined();
  });
});

describe("the Deployments card", () => {
  const workflows: DeploymentWorkflows = {
    permitted: true,
    workflows: [
      {
        file: "bare.yml",
        name: "Bare",
        problems: ["It has no input “commit”."],
      },
      { file: "deploy.yml", name: "Deploy", problems: [] },
    ],
  };

  it("names what a workflow lacks, and saves one that lacks nothing", async () => {
    const sent = serve({ workflows });
    show(<DeploymentsCard floor={floor} />);
    const select = await screen.findByLabelText("Workflow");
    await waitFor(() => {
      expect(optionsOf(select).map(({ text }) => text)).toContain(
        "Bare (bare.yml)",
      );
    });
    await chooseOption(userEvent, select, "bare.yml");
    expect(
      within(
        screen.getByRole("list", { name: "What the workflow lacks" }),
      ).getByText("It has no input “commit”."),
    ).toBeDefined();
    const save = screen.getByRole<HTMLButtonElement>("button", {
      name: "Save",
    });
    expect(save.disabled).toBe(true);

    await chooseOption(userEvent, select, "deploy.yml");
    await userEvent.clear(screen.getByLabelText("Staging's name (optional)"));
    await userEvent.click(save);
    expect(sent).toEqual([
      {
        method: "PATCH",
        url: "/api/floors/web-shop",
        body: {
          deployments: {
            workflow: "deploy.yml",
            production: "production",
            staging: null,
          },
        },
      },
    ]);
  });

  it("says which permission is missing", async () => {
    serve({ workflows: { ...workflows, permitted: false } });
    show(<DeploymentsCard floor={floor} />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Actions: Read and write",
    );
  });
});
