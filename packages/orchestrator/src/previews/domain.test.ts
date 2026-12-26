import { describe, expect, it } from "vitest";

import {
  effectivePreviewDomain,
  previewDomainProblem,
  previewHostId,
  previewOrigin,
} from "./domain.ts";

// Where Previews may be served (Seeing the change PRD, FR-261; ADR 0025):
// never on AI Office's own site, and nowhere until the Owner sets a domain,
// but `localhost` on a local install.

const office = "https://office.example.com";
const id = "0123456789abcdef0123456789abcdef";

describe("the preview domain", () => {
  it.each([
    ["AI Office's own domain", office, "office.example.com"],
    ["a subdomain of it", office, "previews.office.example.com"],
    [
      "a sibling under the same registrable domain",
      office,
      "previews.example.com",
    ],
    ["the registrable domain itself", office, "example.com"],
    [
      "the same site under a two-part suffix",
      "https://ai.shop.co.uk",
      "try.shop.co.uk",
    ],
    [
      "the same tailnet",
      "https://box.tail1234.ts.net",
      "previews.tail1234.ts.net",
    ],
    [
      "another name one browser calls the same site",
      "https://a.github.io",
      "b.github.io",
    ],
    ["a public suffix", office, "co.uk"],
    ["localhost, for an AI Office that is not there", office, "localhost"],
    ["a name under localhost", "http://localhost:3045", "ai.localhost"],
    ["an address", office, "http://previews.example.net"],
  ])("refuses %s", (_what, officeUrl, domain) => {
    expect(previewDomainProblem(domain, officeUrl)).toEqual(expect.any(String));
    expect(effectivePreviewDomain({ domain }, officeUrl)).toBeNull();
  });

  it.each([
    [office, "example.net"],
    [office, "previews.example.net"],
    ["https://ai.shop.co.uk", "previews.another.co.uk"],
    ["http://localhost:3045", "localhost"],
    ["http://127.0.0.1:3045", "previews.example.net"],
  ])("accepts one on another site: %s and %s", (officeUrl, domain) => {
    expect(previewDomainProblem(domain, officeUrl)).toBeNull();
    expect(effectivePreviewDomain({ domain }, officeUrl)).toBe(domain);
  });

  it("with none set is localhost on a local install, and off anywhere else", () => {
    expect(effectivePreviewDomain({ domain: null }, office)).toBeNull();
    expect(
      effectivePreviewDomain({ domain: null }, "http://localhost:3045"),
    ).toBe("localhost");
  });
});

describe("a Preview's address", () => {
  it("is a host name of its own, over AI Office's own scheme and port", () => {
    expect(
      previewOrigin({ id, domain: "previews.example.net", officeUrl: office }),
    ).toBe(`https://${id}.previews.example.net`);
    // `pnpm dev`: the server itself, not Vite in front of it.
    expect(
      previewOrigin({
        id,
        domain: "localhost",
        officeUrl: "http://localhost:3045",
        localPort: 3046,
      }),
    ).toBe(`http://${id}.localhost:3046`);
    expect(
      previewOrigin({
        id,
        domain: "localhost",
        officeUrl: "http://localhost:3045",
      }),
    ).toBe(`http://${id}.localhost:3045`);
  });

  it("names its Preview, and AI Office's own never does", () => {
    const local = "http://localhost:3045";
    const read = (
      host: string | undefined,
      domain: string | null = "localhost",
    ) => previewHostId(host, domain, local);
    expect(read(`${id}.localhost:3046`)).toBe(id);
    expect(read(`${id.toUpperCase()}.LocalHost.`)).toBe(id);
    // Under the domain, but no Preview's: refused, never AI Office's.
    expect(read("admin.localhost:3045")).toBe("");
    expect(read(`x.${id}.localhost`)).toBe("");
    expect(read("localhost:3045")).toBeUndefined();
    expect(read(`${id}.localhost.example.com`)).toBeUndefined();
    expect(read(undefined)).toBeUndefined();
    expect(read(`${id}.localhost`, null)).toBeUndefined();
    // AI Office itself at a name under it is still AI Office.
    expect(
      previewHostId(
        "ai.localhost:3045",
        "localhost",
        "http://ai.localhost:3045",
      ),
    ).toBeUndefined();
  });
});
