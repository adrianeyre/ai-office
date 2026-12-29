import type { SkillVersionDetail } from "@ai-office/events/skill-versions";
import type {
  Skill,
  SkillFile,
  SkillSourceStatus,
  SkillSourceUpdate,
} from "@ai-office/shared";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./app.tsx";
import { createAppRouter } from "./router.tsx";
import { location } from "./totp-settings.tsx";
import { chooseOption } from "./testing/select.ts";

// A Skill's history and updates in Admin (Skill history PRD, FR-316 to
// FR-322), against a stubbed server that holds one imported Skill.

const at = "2026-12-26T12:00:00.000Z";
const files = (body: string, ...more: SkillFile[]): SkillFile[] => [
  { path: "SKILL.md", content: `---\nname: notes\n---\n${body}\n` },
  ...more,
];

const skill = (body: string): Skill => ({
  id: "skill-notes",
  name: "notes",
  description: "Writes notes.",
  source: "git",
  origin: {
    url: "https://github.com/example-org/skills",
    ref: null,
    commit: "a".repeat(40),
    path: "notes",
  },
  digest: "a".repeat(64),
  enabled: true,
  reviewedAt: at,
  createdAt: at,
  updatedAt: at,
  files: files(body),
});

const version = (
  number: number,
  body: string,
  more: Partial<SkillVersionDetail> = {},
): SkillVersionDetail => ({
  version: number,
  current: false,
  name: "notes",
  description: "Writes notes.",
  change: "edited",
  at,
  by: { kind: "password", name: "Laptop" },
  reviewed: true,
  commit: "a".repeat(40),
  files: files(body),
  ...more,
});

const json = (body: unknown, status = 200) =>
  Promise.resolve(Response.json(body, { status }));

function stubServer(options: {
  status?: Partial<SkillSourceStatus>;
  versions?: SkillVersionDetail[];
  /** Each time the update is read, the next of these; the last stays. */
  updates?: SkillSourceUpdate[];
}) {
  const current = skill("Two.");
  let status: SkillSourceStatus = {
    checkedAt: at,
    error: null,
    updateAvailable: false,
    ...options.status,
  };
  const versions = options.versions ?? [version(1, "Two.", { current: true })];
  const updates = [...(options.updates ?? [])];
  const posts: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url === "/api/session") {
        return json({ csrfToken: "csrf-token-1", expiresAt: at });
      }
      if (init?.method === "POST" && url.startsWith("/api/skills")) {
        const body = JSON.parse(init.body as string) as { digest?: string };
        posts.push({ url, body });
        if (url === "/api/skills/check-updates") {
          status = { ...status, updateAvailable: true };
          return json({ checked: 2, available: 1, failed: 1 });
        }
        if (url.endsWith("/restore")) {
          versions.unshift(
            version(versions.length + 1, "One.", {
              current: true,
              change: "restored",
            }),
          );
          versions.splice(1, 1, {
            ...(versions[1] ?? version(1, "")),
            current: false,
          });
          return json(current);
        }
        if (body.digest !== updates[0]?.digest) {
          return json(
            { error: "skill_update_changed", message: "It changed again." },
            409,
          );
        }
        status = { ...status, updateAvailable: false };
        Object.assign(current, { enabled: false, reviewedAt: null });
        return json(current);
      }
      if (url === "/api/skills") {
        return json({
          skills: [
            {
              ...current,
              files: [{ path: "SKILL.md", bytes: 20 }],
              version: versions[0]?.version ?? 1,
              sourceStatus: status,
            },
          ],
        });
      }
      if (url === "/api/skills/skill-notes") {
        return json(current);
      }
      if (url === "/api/skills/skill-notes/versions") {
        return json({ versions });
      }
      if (url === "/api/skills/skill-notes/update") {
        const [shown] = updates;
        if (updates.length > 1) {
          updates.shift();
        }
        return json(shown);
      }
      const one = /versions\/(\d+)$/.exec(url)?.[1];
      const found = versions.find((each) => String(each.version) === one);
      return found === undefined ? json({}, 404) : json(found);
    }),
  );
  return { posts };
}

async function row() {
  render(
    <App
      router={createAppRouter(
        createMemoryHistory({ initialEntries: ["/general-settings"] }),
      )}
      queryClient={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    />,
  );
  return within(await screen.findByRole("listitem", { name: "notes" }));
}

/** A difference's lines taken out or put in, as shown. */
const changed = (element: HTMLElement) =>
  [...element.querySelectorAll("ins, del")].map((line) => line.textContent);

beforeEach(() => {
  vi.stubGlobal("scrollTo", vi.fn());
  vi.spyOn(location, "hostname").mockReturnValue("localhost");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a Skill's history in Admin", () => {
  it("lists versions with when and by whom, compares any two, and goes back to one", async () => {
    const { posts } = stubServer({
      versions: [
        version(3, "Three.", { current: true }),
        version(2, "Two."),
        version(1, "One.", {
          change: "added",
          by: null,
          reviewed: false,
          files: files("One.", { path: "guide.md", content: "Guide\n" }),
        }),
      ],
    });
    const user = userEvent.setup();
    const notes = await row();
    await user.click(notes.getByRole("button", { name: "History of notes" }));
    const history = within(
      await notes.findByRole("region", { name: "History of notes" }),
    );
    const second = await history.findByRole("listitem", { name: "Version 2" });
    expect(second.textContent).toMatch(/Edited, .*, by Laptop/);
    expect(
      history.getByRole("listitem", { name: "Version 1" }).textContent,
    ).toMatch(/Added, .*\. Not reviewed/);

    // The newest two at first.
    expect(
      changed(await history.findByLabelText("Changes to SKILL.md")),
    ).toEqual(["- Two.", "+ Three."]);
    await chooseOption(user, history.getByLabelText("Compare"), "1");
    expect(
      changed(await history.findByLabelText("Changes to guide.md")),
    ).toEqual(["- Guide"]);
    expect(history.getByText(/file removed/)).toBeTruthy();

    await user.click(
      history.getByRole("button", { name: "Go back to version 1" }),
    );
    expect(
      await history.findByText(/Taken back to an earlier version/),
    ).toBeTruthy();
    expect(posts).toEqual([
      { url: "/api/skills/skill-notes/versions/1/restore", body: {} },
    ]);
  });
});

describe("a Skill's updates in Admin", () => {
  it("checks on request, saying what it found", async () => {
    stubServer({});
    const user = userEvent.setup();
    const notes = await row();
    expect(notes.queryByText("Update available")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Check for updates" }));
    expect(
      await screen.findByText(
        "Checked 2 sources: 1 update available, 1 could not be read.",
      ),
    ).toBeTruthy();
    expect(await notes.findByText("Update available")).toBeTruthy();
  });

  it("shows the difference, warns of the Owner's edits, and takes exactly what was read", async () => {
    const update = (body: string, digit: string): SkillSourceUpdate => ({
      commit: digit.repeat(40),
      digest: digit.repeat(64),
      files: files(body),
      edited: true,
    });
    const { posts } = stubServer({
      status: { updateAvailable: true },
      updates: [update("Three.", "b"), update("Four.", "c")],
    });
    const user = userEvent.setup();
    const notes = await row();
    await user.click(
      notes.getByRole("button", { name: "See the update to notes" }),
    );
    const region = within(
      await notes.findByRole("region", { name: "Update to notes" }),
    );
    expect(
      changed(await region.findByLabelText("Changes to SKILL.md")),
    ).toEqual(["- Two.", "+ Three."]);
    expect(region.getByRole("note").textContent).toBe(
      "You have edited this Skill since importing it: updating replaces your changes.",
    );

    // It changed again meanwhile: refused, and the new difference shown.
    await user.click(region.getByRole("button", { name: "Update notes" }));
    expect(await region.findByText("It changed again.")).toBeTruthy();
    expect(await region.findByText("+ Four.")).toBeTruthy();
    await user.click(region.getByRole("button", { name: "Update notes" }));
    expect(await notes.findByText("Needs review")).toBeTruthy();
    expect(notes.queryByText("Update available")).toBeNull();
    expect(posts.map(({ body }) => body)).toEqual([
      { digest: "b".repeat(64) },
      { digest: "c".repeat(64) },
    ]);
  });

  it("says when a source could not be read, and that the Skill is unchanged", async () => {
    stubServer({ status: { error: "The repository could not be cloned." } });
    const notes = await row();
    expect(
      notes.getByText(
        /could not be checked, .*: The repository could not be cloned\. The Skill is unchanged\./,
      ),
    ).toBeTruthy();
  });
});
