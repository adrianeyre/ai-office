import { describe, expect, it } from "vitest";

import { officeAddress } from "./connection.ts";

describe("AI Office's address", () => {
  it("is over TLS, unless it is on the Runner's own machine (FR-575)", () => {
    expect(officeAddress("https://ai-office.example.com").host).toBe(
      "ai-office.example.com",
    );
    for (const url of [
      "http://localhost:3045",
      "http://127.0.0.1:3045",
      "http://[::1]:3045",
      "http://host.docker.internal:3045",
    ]) {
      expect(officeAddress(url).href, url).toBe(`${url}/`);
    }
    for (const url of [
      "http://ai-office.example.com",
      "http://192.168.1.20:3045",
      "http://localhost.example.com",
      "ftp://localhost",
    ]) {
      expect(() => officeAddress(url), url).toThrow("must start with https://");
    }
  });
});
