import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, expect, it } from "vitest";

import { createService } from "./server.ts";

const service = createService();
let url = "";

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    service.listen(0, "127.0.0.1", resolve);
  });
  url = `http://127.0.0.1:${String((service.address() as AddressInfo).port)}`;
});

afterAll(() => {
  service.close();
});

it("says that it is healthy", async () => {
  const response = await fetch(`${url}/health`);

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    name: "scaffold-title",
    status: "ok",
  });
});

it("answers 404 for a path it does not have", async () => {
  expect((await fetch(`${url}/nothing-here`)).status).toBe(404);
});
