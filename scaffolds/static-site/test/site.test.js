import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { it } from "node:test";

const site = join(import.meta.dirname, "..", "site");
const pages = readdirSync(site, { recursive: true, encoding: "utf8" }).filter(
  (path) => path.endsWith(".html"),
);

it("has a home page with the product's name", () => {
  const home = readFileSync(join(site, "index.html"), "utf8");
  assert.match(home, /<h1>scaffold-title<\/h1>/);
});

for (const page of pages) {
  it(`links only to files that exist: ${page}`, () => {
    const text = readFileSync(join(site, page), "utf8");
    for (const [, link] of text.matchAll(/(?:href|src)="([^"#?]+)[^"]*"/g)) {
      if (/^(?:[a-z]+:|\/\/)/i.test(link)) {
        continue;
      }
      const target = link.startsWith("/")
        ? join(site, link)
        : join(site, dirname(page), link);
      assert.ok(
        existsSync(target.endsWith("/") ? join(target, "index.html") : target),
        `${page} links to ${link}, which is not there`,
      );
    }
  });
}
