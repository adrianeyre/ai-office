import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { App } from "./app.tsx";

it("shows the product's name", () => {
  render(<App />);

  expect(
    screen.getByRole("heading", { level: 1, name: "scaffold-title" }),
  ).toBeDefined();
});
