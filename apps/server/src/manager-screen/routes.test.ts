import { randomUUID } from "node:crypto";

import {
  ManagerScreenError,
  NewProductError,
  type ManagerScreen,
} from "@ai-office/orchestrator";
import {
  managerScreenErrorCodes,
  newProductErrorCodes,
  type StartSummary,
} from "@ai-office/shared";
import { describe, expect, it, vi } from "vitest";

import type { ProductSteps } from "../new-products/routes.ts";
import { probedApp } from "../pen-test-support.ts";
import { signIn } from "../test-support.ts";

// The Manager Screen's and New Products' API: only the Owner may, bodies
// are checked before anything is done, and each refusal says what is true
// with the status its page expects. What they do is tested where they are
// (packages/orchestrator/src/manager-screen and new-products).

const floor = "/api/floors/web-shop";
const answers = { choice: "existing", issues: [3], onePullRequest: true };

async function setUp(
  given: {
    readonly screen?: Partial<ManagerScreen>;
    readonly products?: Partial<ProductSteps>;
  } = {},
) {
  const app = await probedApp({
    ...(given.screen === undefined
      ? {}
      : { managerScreen: given.screen as ManagerScreen }),
    ...(given.products === undefined
      ? {}
      : { newProducts: given.products as ProductSteps }),
  });
  const owner = await signIn(app.server);
  const send = (
    method: "GET" | "POST" | "DELETE",
    url: string,
    payload?: object,
  ) =>
    app.server.inject({
      method,
      url,
      headers: owner.headers,
      ...(payload === undefined ? {} : { payload }),
    });
  return { ...app, owner, send };
}

describe("the Manager Screen's routes", () => {
  it("answer nothing without a session, and start nothing without the CSRF token", async () => {
    const start = vi.fn();
    const { server, owner } = await setUp({ screen: { start } });
    const payload = { id: randomUUID(), digest: "d", answers };
    const url = `${floor}/starts`;
    expect(
      (await server.inject({ method: "POST", url, payload })).statusCode,
    ).toBe(401);
    const { cookie } = owner.headers as { cookie: string };
    expect(
      (
        await server.inject({
          method: "POST",
          url,
          payload,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(start).not.toHaveBeenCalled();
  });

  it("refuse a body that is not a form's, before anything is started", async () => {
    const start = vi.fn();
    const summary = vi.fn();
    const answerIssue = vi.fn();
    const { send } = await setUp({ screen: { start, summary, answerIssue } });
    const id = randomUUID();
    const bodies: [string, object][] = [
      [`${floor}/starts`, { id: "1", digest: "d", answers }],
      [
        `${floor}/starts`,
        { id, digest: "d", answers: { ...answers, issues: [] } },
      ],
      [
        `${floor}/starts`,
        { id, digest: "d", answers: { ...answers, mergePolicy: "auto" } },
      ],
      [
        `${floor}/starts/summary`,
        {
          answers: {
            choice: "idea",
            idea: "",
            result: "issues",
            documents: ["docs/../../etc/passwd.md"],
          },
        },
      ],
      [`${floor}/issues/8/answer`, { text: "   " }],
      [`${floor}/issues/nought/answer`, { text: "Blue" }],
      [`${floor}/manager-screen/messages/1/next-step`, { step: "rm -rf" }],
    ];
    for (const [url, body] of bodies) {
      expect((await send("POST", url, body)).statusCode, url).toBe(400);
    }
    expect(start).not.toHaveBeenCalled();
    expect(summary).not.toHaveBeenCalled();
    expect(answerIssue).not.toHaveBeenCalled();
  });

  it("say with a 409 what is true now, with the new summary", async () => {
    const summary = { digest: "digest-2" } as StartSummary;
    const { send } = await setUp({
      screen: {
        start: () =>
          Promise.reject(
            new ManagerScreenError(
              managerScreenErrorCodes.summaryChanged,
              "Something changed.",
              summary,
            ),
          ),
        chooseNextStep: () =>
          Promise.reject(
            new ManagerScreenError(
              managerScreenErrorCodes.stepGone,
              "Pull request #12 is merged already.",
            ),
          ),
      },
    });
    const started = await send("POST", `${floor}/starts`, {
      id: randomUUID(),
      digest: "digest-1",
      answers,
    });
    expect(started.statusCode).toBe(409);
    expect(started.json()).toEqual({
      error: "summary_changed",
      message: "Something changed.",
      summary,
    });
    const step = await send(
      "POST",
      `${floor}/manager-screen/messages/1/next-step`,
      { step: "merge", confirmed: true },
    );
    expect(step.statusCode).toBe(409);
    expect(step.json()).toEqual({
      error: "next_step_gone",
      message: "Pull request #12 is merged already.",
    });
  });

  it("log what was started, never the Owner's words", async () => {
    const start = vi.fn(() =>
      Promise.resolve({
        start: {
          id: "x",
          choice: "build" as const,
          messageId: 1,
          command: null,
        },
        already: false,
      }),
    );
    const { send, lines } = await setUp({ screen: { start } });
    const response = await send("POST", `${floor}/starts`, {
      id: randomUUID(),
      digest: "d",
      answers: {
        choice: "build",
        what: "A hush-hush basket",
        onePullRequest: true,
      },
    });
    expect(response.statusCode).toBe(200);
    expect(lines.join("")).toContain("started work from the Manager Screen");
    expect(lines.join("")).not.toContain("hush-hush");
  });

  it("say that the GitHub App is missing where nothing can run", async () => {
    const { send } = await setUp();
    expect((await send("GET", `${floor}/manager-screen`)).statusCode).toBe(503);
    expect((await send("GET", "/api/open-decisions")).statusCode).toBe(503);
    expect(
      (await send("POST", "/api/new-products/x/check", {})).statusCode,
    ).toBe(503);
  });
});

describe("New Products' routes", () => {
  it("check the name before anything is kept, and pass retry on only when asked", async () => {
    const start = vi.fn();
    const check = vi.fn<
      (id: string, options?: { retry?: boolean }) => Promise<never>
    >(() =>
      Promise.reject(
        new NewProductError(newProductErrorCodes.notFound, "There is none."),
      ),
    );
    const { send } = await setUp({ products: { start, check } });
    for (const name of ["", "..", "a/b", "recipe box", "x".repeat(101)]) {
      const response = await send("POST", `${floor}/new-products`, {
        id: randomUUID(),
        name,
        idea: "Recipes",
        kind: "web-app",
      });
      expect(response.statusCode, name).toBe(400);
    }
    expect(start).not.toHaveBeenCalled();
    const looked = await send("POST", "/api/new-products/x/check", {});
    expect(looked.statusCode).toBe(404);
    expect(looked.json()).toMatchObject({ message: "There is none." });
    await send("POST", "/api/new-products/x/check", { retry: true });
    expect(check.mock.calls.map(([, options]) => options)).toEqual([
      { retry: false },
      { retry: true },
    ]);
  });
});
