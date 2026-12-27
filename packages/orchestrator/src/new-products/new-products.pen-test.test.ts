import { newProductRequestSchema, newRepositoryUrl } from "@ai-office/shared";
import { describe, expect, it } from "vitest";

// A New Product's name and idea under attack (its PRD §7): neither changes
// the prepared link, a path or a file.

const request = (name: string) =>
  newProductRequestSchema.safeParse({
    id: "3f0f8f5e-5f0a-4b59-9c55-6a1f1e8b1a11",
    name,
    idea: "An idea",
    kind: "web-app",
  }).success;

describe("a New Product's name", () => {
  it.each([
    "../../etc",
    "a/b",
    "a b",
    "a\nb",
    "-rf",
    ".git",
    "a.git",
    "<script>",
    '"x"',
    "",
    "a".repeat(101),
  ])("%j is refused", (name) => {
    expect(request(name)).toBe(false);
  });

  it.each(["recipe-box", "Recipe.Box", "a"])("%j is taken", (name) => {
    expect(request(name)).toBe(true);
  });
});

describe("the prepared link", () => {
  it("stays GitHub's own page, with only its own fields, whatever the idea holds", () => {
    const url = new URL(
      newRepositoryUrl({
        owner: "adrianeyre",
        name: "recipe-box",
        idea: "x&visibility=public&owner=mallory#frag\n?template_owner=mallory",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://github.com/new");
    expect(url.hash).toBe("");
    expect([...url.searchParams.keys()]).toEqual([
      "owner",
      "name",
      "description",
      "visibility",
    ]);
    expect(url.searchParams.get("owner")).toBe("adrianeyre");
    expect(url.searchParams.get("visibility")).toBe("private");
  });
});
