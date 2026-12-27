import { describe, expect, it } from "vitest";

import { checkMachine } from "./readiness.ts";

const good = { OSType: "linux", MemoryLimit: true, PidsLimit: true };

const check = async (
  machine: {
    readonly info?: object;
    readonly images?: boolean;
    readonly internal?: string;
    readonly relay?: boolean;
  } = {},
) => {
  let removed = 0;
  const found = await checkMachine({
    network: "ai-office-runner-sandboxes",
    docker: ([command, what]) => {
      if (command === "info") {
        return machine.info === undefined
          ? Promise.resolve(JSON.stringify(good))
          : Promise.resolve(JSON.stringify(machine.info));
      }
      if (command === "image") {
        return machine.images === false
          ? Promise.reject(new Error("No such image"))
          : Promise.resolve("[]");
      }
      expect([command, what]).toEqual(["network", "inspect"]);
      return Promise.resolve(`${machine.internal ?? "true"}\n`);
    },
    makeNetwork: () =>
      machine.relay === false
        ? Promise.reject(new Error("no relay"))
        : Promise.resolve({
            name: "one",
            remove: () => {
              removed += 1;
              return Promise.resolve();
            },
            removeNow: () => undefined,
          }),
  });
  return { ...found, removed };
};

describe("whether a machine can hold a sandbox within the limits (FR-678)", () => {
  it("is ready with Docker's limits, an image and the relay, and says which images it has", async () => {
    const found = await check();
    expect(found.problem).toBeNull();
    expect(found.images).toHaveLength(3);
    expect(found.removed).toBe(1);
  });

  it.each([
    [
      "no memory limit",
      { info: { ...good, MemoryLimit: false } },
      "limits are off",
    ],
    [
      "no process limit",
      { info: { ...good, PidsLimit: false } },
      "limits are off",
    ],
    [
      "Windows containers",
      { info: { ...good, OSType: "windows" } },
      "Linux containers",
    ],
    ["no image", { images: false }, "no sandbox image"],
    ["no relay", { relay: false }, "relay is not running"],
    ["a network with a route out", { internal: "false" }, "a route out"],
  ])("is not with %s", async (_, machine, problem) => {
    expect((await check(machine)).problem).toContain(problem);
  });

  it("is not when Docker does not answer", async () => {
    const found = await checkMachine({
      network: "x",
      docker: () => Promise.reject(new Error("refused")),
    });
    expect(found).toEqual({
      problem: "Docker does not answer on this machine.",
      images: [],
    });
  });
});
