import { describe, expect, it } from "vitest";

import { safeReturnPath, signInPath } from "./return-path.ts";

// After signing in, only a page of AI Office is opened (Phone PRD, FR-527).

describe("safeReturnPath", () => {
  it.each([
    "/floors/web-shop/manager?decision=notice%3An1",
    "/notices?notice=n1",
    "/decisions",
    "/general-settings#backups",
  ])("keeps %s", (path) => {
    expect(safeReturnPath(path)).toBe(path);
  });

  it.each([
    undefined,
    null,
    "",
    "decisions",
    "https://evil.example/",
    "//evil.example/",
    "/\\evil.example/",
    "/%09/evil.example".replace("%09", "\t"),
    "\t//evil.example",
    "/.//evil.example",
    "/a/..//evil.example",
    "javascript:alert(1)",
    "/login",
    "/login?next=/login",
    "/setup",
    "/api/logout",
    `/${"a".repeat(3000)}`,
  ])("goes to the Office for %j", (path) => {
    expect(safeReturnPath(path)).toBe("/");
  });
});

describe("signInPath", () => {
  it("names the page to come back to, encoded, and nothing for the Office", () => {
    expect(signInPath("/")).toBe("/login");
    expect(signInPath("//evil.example")).toBe("/login");
    const path = "/floors/a/manager?decision=notice:n1";
    const url = new URL(signInPath(path), "https://office.example");
    expect(url.pathname).toBe("/login");
    expect(url.searchParams.get("next")).toBe(path);
  });
});
