import { access, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  approve,
  gitIn,
  scenarioRepository,
} from "@ai-office/orchestrator/testing/sandboxes";
import { enrol, RefusedError } from "@ai-office/runner";
import { runnersSchema, type Runner } from "@ai-office/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  lostMs,
  testOffice,
  type TestOffice,
  type TestRunner,
} from "./runners-test-support.ts";

// Remote sandbox runners end to end (Remote sandbox runners PRD §5 and §7):
// Runners and AI Office over real connections, with fake sandboxes, and the
// whole pipeline from an issue to its pull request.

let office: TestOffice | undefined;
const here = (): TestOffice => {
  if (office === undefined) {
    throw new Error("The test made no office.");
  }
  return office;
};

afterEach(async () => {
  await office?.close();
  office = undefined;
});

const branches = {
  1: "ai-office/1-add-a-basket",
  2: "ai-office/2-add-a-wish-list",
};

const eventually = <T>(check: () => T | Promise<T>): Promise<T> =>
  vi.waitFor(check, { timeout: 45_000, interval: 25 });

const shown = async (current: TestOffice): Promise<Runner[]> =>
  runnersSchema.parse(
    (
      await current.app.inject({
        url: "/api/runners",
        headers: current.owner.headers,
      })
    ).json(),
  ).runners;

const ready = (current: TestOffice, name: string) =>
  eventually(async () => {
    const runner = (await shown(current)).find((each) => each.name === name);
    expect(runner).toMatchObject({ connected: true, problem: null });
    return runner;
  });

const typesOf = async (current: TestOffice): Promise<string[]> =>
  (await current.scenario.events()).map(({ type }) => type);

/** Where each coder's sandbox worked, in order. */
const worked = async (current: TestOffice): Promise<string[]> =>
  (await readFile(join(current.notes, "worked"), "utf8").catch(() => ""))
    .split("\n")
    .filter((line) => line !== "");

/** Says where it works; on a Runner, waits until the test says `go`. */
const heldOnRunner = (notes: string, runnersDir: string): string =>
  [
    `pwd >> ${notes}/worked`,
    `case "$(pwd)" in ${runnersDir}/*) until [ -e ${notes}/go ]; do sleep 0.05; done;; esac`,
  ].join("; ");

const approved = ({ scenario: { model, grace, quinta } }: TestOffice) => {
  model.answer(grace.id, approve(), approve());
  model.answer(quinta.id, approve(), approve());
};

/** The coder's commits on a branch of the repository on GitHub. */
const pushed = async (current: TestOffice, branch: string) =>
  (
    await gitIn(
      current.scenario.remote,
      "log",
      "--format=%s",
      `main..${branch}`,
    )
  ).split("\n");

const files = (runner: TestRunner): Promise<string[]> =>
  readdir(runner.workDir).catch(() => []);

describe("Runners", () => {
  it("runs the next two issues on both machines at once (scenario 1)", async () => {
    office = await testOffice({
      ownCapacity: 1,
      // Neither goes on until both are at work.
      shell: (notes) =>
        `pwd >> ${notes}/worked; until [ "$(wc -l < ${notes}/worked)" -ge 2 ]; do sleep 0.05; done`,
    });
    const { scenario } = office;
    approved(office);
    await scenario.stores.agents.create({
      ...scenario.coder,
      id: "agent-second-coder",
      name: "Cole",
    });
    const runner = await office.add({ name: "loft", capacity: 1 });
    await ready(office, "loft");

    for (const title of ["Add a basket", "Add a wish list"]) {
      scenario.fake.createIssue(scenarioRepository, {
        title,
        body: "Shoppers need it.",
        labels: ["ai-office"],
      });
    }
    await scenario.intake.poll();
    await eventually(async () => {
      expect(await worked(here())).toHaveLength(2);
    });
    await scenario.queue.idle();

    const places = (await worked(office)).map((path) =>
      path.startsWith(runner.workDir),
    );
    expect(places.sort()).toEqual([false, true]);
    // Both issues' commits are on GitHub, one of them made on the Runner.
    for (const branch of Object.values(branches)) {
      expect((await pushed(office, branch))[0]).toMatch(
        /^feat: a basket, take [12]$/,
      );
    }
    expect(await typesOf(office)).toEqual(
      expect.arrayContaining(["runner.enrolled", "runner.connected"]),
    );
    // Nothing of either sandbox is left there.
    expect(runner.leases()).toEqual([]);
    expect(await files(runner)).toEqual([]);
  });

  it("runs the whole pipeline on a Runner, and carries its calls to the Gateway", async () => {
    office = await testOffice({ ownCapacity: 0, shell: heldOnRunner });
    const { scenario } = office;
    approved(office);
    const runner = await office.add({ name: "loft", capacity: 2 });
    await ready(office, "loft");
    const gateway = `http://127.0.0.1:${String(runner.running.gatewayPort)}/v1/models`;
    // With no sandbox there, nothing there has a call to make.
    await expect(fetch(gateway)).rejects.toThrow("fetch failed");
    expect(office.gatewayCalls).toHaveLength(0);

    const run = scenario.run();
    const held = await eventually(async () => {
      const [first] = (await shown(here()))[0]?.running ?? [];
      expect(await worked(here())).toHaveLength(1);
      return first;
    });
    expect(held).toMatchObject({
      lease: 1,
      floorId: "web-shop",
      issue: 1,
      agentId: scenario.coder.id,
      stage: "work",
    });
    const answer = await fetch(gateway, {
      headers: { authorization: "Bearer aio_gk_of-the-agent" },
    });
    expect(await answer.text()).toBe("from the Gateway");
    expect(office.gatewayCalls[0]?.headers.authorization).toBe(
      "Bearer aio_gk_of-the-agent",
    );

    await writeFile(join(office.notes, "go"), "");
    await run;
    expect(await pushed(office, branches[1])).toEqual([
      "feat: a basket, take 1",
    ]);
    // QA's sandbox had a lease of its own, with a higher number.
    expect(scenario.qaPrompts).toHaveLength(1);
    expect((await shown(office))[0]?.running).toEqual([]);
    expect(await files(runner)).toEqual([]);
    expect(office.revoked).toEqual([]);
  });

  it("goes on with the same work after a short break", async () => {
    office = await testOffice({ ownCapacity: 0, shell: heldOnRunner });
    const { scenario } = office;
    approved(office);
    const runner = await office.add({ name: "loft", capacity: 1 });
    await ready(office, "loft");
    const run = scenario.run();
    await eventually(async () => {
      expect(await worked(here())).toHaveLength(1);
    });
    runner.cable.cut();
    await eventually(async () => {
      expect((await shown(here()))[0]?.connected).toBe(false);
    });
    // The Agent finishes while nobody hears of it.
    await writeFile(join(office.notes, "go"), "");
    runner.cable.mend();
    await run;

    expect(runner.said).toContain("Connected again.");
    expect(await worked(office)).toHaveLength(1);
    expect(await pushed(office, branches[1])).toEqual([
      "feat: a basket, take 1",
    ]);
    expect(await typesOf(office)).not.toContain("runner.lost");
  });

  it("starts a lost Runner's work again, and refuses its late result (scenario 2)", async () => {
    office = await testOffice({ ownCapacity: 0, shell: heldOnRunner });
    const { scenario } = office;
    approved(office);
    // One that does not give up on AI Office, and so comes back with a result.
    const runner = await office.add(
      { name: "loft", capacity: 1 },
      { lostMs: 60_000 },
    );
    await ready(office, "loft");
    const run = scenario.run();
    await eventually(async () => {
      expect(await worked(here())).toHaveLength(1);
    });
    runner.cable.cut();
    // Its work starts again on AI Office's own machine, and is finished.
    await run;
    const places = await worked(office);
    expect(places).toHaveLength(2);
    expect(places[0]?.startsWith(runner.workDir)).toBe(true);
    expect(places[1]?.startsWith(runner.workDir)).toBe(false);
    const done = await pushed(office, branches[1]);
    expect(done).toHaveLength(1);
    expect(office.revoked).toMatchObject([
      { number: 1, issue: 1, agentId: scenario.coder.id },
    ]);
    const lost = (await scenario.events()).filter(
      ({ type }) => type === "runner.lost",
    );
    expect(lost).toMatchObject([{ name: "loft", reason: "silent", leases: 1 }]);
    expect(
      (await scenario.notices.open()).map(({ title }) => title),
    ).toContainEqual(expect.stringContaining("The Runner loft is lost"));

    // It finishes, out of reach, and comes back with what it did.
    expect(runner.leases()).toEqual([1]);
    await writeFile(join(office.notes, "go"), "");
    const head = await gitIn(scenario.remote, "rev-parse", branches[1]);
    runner.cable.mend();
    await eventually(async () => {
      expect(runner.leases()).toEqual([]);
      expect(await files(runner)).toEqual([]);
    });
    await ready(office, "loft");
    await scenario.queue.idle();
    expect(await gitIn(scenario.remote, "rev-parse", branches[1])).toBe(head);
    expect((await shown(office))[0]?.running).toEqual([]);
  });

  it("removes its own sandboxes when it cannot reach AI Office (FR-682)", async () => {
    office = await testOffice({ ownCapacity: 0, shell: heldOnRunner });
    approved(office);
    const runner = await office.add({ name: "loft", capacity: 1 });
    await ready(office, "loft");
    const run = office.scenario.run();
    await eventually(async () => {
      expect(await worked(here())).toHaveLength(1);
    });
    expect(await files(runner)).toHaveLength(1);
    runner.cable.cut();
    await eventually(async () => {
      expect(runner.leases()).toEqual([]);
      expect(await files(runner)).toEqual([]);
    });
    await run;
    expect(await pushed(office, branches[1])).toHaveLength(1);
  });

  it("ends all a removed Runner holds before it is said to be removed (scenario 3)", async () => {
    office = await testOffice({ ownCapacity: 0, shell: heldOnRunner });
    const { scenario } = office;
    approved(office);
    const runner = await office.add({ name: "loft", capacity: 1 });
    await ready(office, "loft");
    const run = scenario.run();
    await eventually(async () => {
      expect(await worked(here())).toHaveLength(1);
    });
    const refused = expect(runner.running.done).rejects.toThrow(RefusedError);

    const response = await office.app.inject({
      method: "DELETE",
      url: `/api/runners/${runner.id}`,
      headers: office.owner.headers,
    });
    expect(response.statusCode).toBe(204);
    // Already, as the Owner is told.
    expect(await office.runners.authenticate(runner.key)).toBeUndefined();
    expect(office.revoked).toHaveLength(1);
    expect(await shown(office)).toEqual([]);

    await run;
    await refused;
    expect(await worked(office)).toHaveLength(2);
    expect(await pushed(office, branches[1])).toHaveLength(1);
    expect(runner.leases()).toEqual([]);
    expect(await files(runner)).toEqual([]);
    expect(await typesOf(office)).toContain("runner.removed");
  });

  it("changes nothing with no Runner enrolled (scenario 4)", async () => {
    office = await testOffice({ ownCapacity: 1, shell: heldOnRunner });
    approved(office);
    expect(office.runners.extraCapacity()).toBe(0);
    await office.scenario.run();
    expect(await worked(office)).toHaveLength(1);
    expect(await pushed(office, branches[1])).toEqual([
      "feat: a basket, take 1",
    ]);
    expect(
      (await typesOf(office)).filter((type) => type.startsWith("runner.")),
    ).toEqual([]);
    expect(await shown(office)).toEqual([]);
  });

  it("refuses a Mac with the reason, and leaves the code for a Linux machine (scenario 5)", async () => {
    office = await testOffice();
    const code = await office.code({ name: "studio", capacity: 1 });
    await expect(
      enrol({ url: office.url, code, platform: "darwin" }),
    ).rejects.toThrow(/^Macs cannot be enrolled yet: .*virtual machine/);
    expect(await shown(office)).toEqual([]);
    const enrolled = await enrol({ url: office.url, code, platform: "linux" });
    expect(enrolled.name).toBe("studio");
  });

  it("says it stops, and its work goes back in the queue at once", async () => {
    office = await testOffice({ ownCapacity: 0, shell: heldOnRunner });
    approved(office);
    const runner = await office.add({ name: "loft", capacity: 1 });
    await ready(office, "loft");
    const run = office.scenario.run();
    await eventually(async () => {
      expect(await worked(here())).toHaveLength(1);
    });
    const at = Date.now();
    await runner.running.stop();
    await eventually(async () => {
      expect(await worked(here())).toHaveLength(2);
    });
    expect(Date.now() - at).toBeLessThan(lostMs * 4);
    await run;
    expect(await pushed(office, branches[1])).toHaveLength(1);
    await expect(access(runner.workDir)).resolves.toBeUndefined();
    expect(await files(runner)).toEqual([]);
  });
});
