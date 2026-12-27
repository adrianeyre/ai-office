import { expect, it } from "vitest";

import { greet } from "./index.ts";

it("greets by name", () => {
  expect(greet("scaffold-title")).toBe("Hello, scaffold-title.");
});
