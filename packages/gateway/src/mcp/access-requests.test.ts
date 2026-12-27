import {
  mcpAskAgainMs,
  requestMcpAccessTool,
  type McpCaller,
} from "@ai-office/shared";
import { afterEach, describe, expect, it } from "vitest";

import {
  createMcpAccessRequests,
  withAccessRequests,
  type McpAccessQuestion,
} from "./access-requests.ts";
import {
  ada,
  grace,
  laptop,
  mcpOffice,
  reviewer,
  type McpTestOffice,
} from "./test-support.ts";

// Agents asking for an MCP Server through their Floor's Manager (MCP Servers
// PRD, §6.8): nothing is given until the Owner accepts.

const manager: McpCaller = {
  ...ada,
  id: "morgan",
  name: "Morgan",
  role: "Manager",
};
const elsewhere: McpCaller = {
  ...ada,
  id: "eve",
  name: "Eve",
  floorId: "blog",
};

let office: McpTestOffice | undefined;
afterEach(async () => {
  await office?.close();
  office = undefined;
});

async function start() {
  const at = await mcpOffice();
  office = at;
  at.callers.push(manager, elsewhere);
  const asked: (McpAccessQuestion & { id: string; open: boolean })[] = [];
  const clock = { now: new Date("2026-12-01T09:00:00Z") };
  const managers = [manager.id];
  const requests = createMcpAccessRequests({
    store: at.store,
    servers: at.servers,
    agents: () =>
      Promise.resolve(
        at.callers
          .filter(({ kind }) => kind === "agent")
          .map((agent) => ({ agent, manages: managers.includes(agent.id) })),
      ),
    notices: {
      ask(question) {
        const id = `asked-${String(asked.length + 1)}`;
        asked.push({ ...question, id, open: true });
        return Promise.resolve(id);
      },
      close(id) {
        for (const each of asked) {
          each.open = each.open && each.id !== id;
        }
        return Promise.resolve();
      },
      isOpen: (id) =>
        Promise.resolve(asked.some((each) => each.id === id && each.open)),
    },
    redactor: at.redactor,
    now: () => clock.now,
  });
  const { id } = await at.add({ allow: [] });
  const ask = async (caller: McpCaller, args: Record<string, unknown> = {}) => {
    const result = await requests.request(caller, {
      server: "Slack",
      reason: "To read the build channel.",
      ...args,
    });
    const [first] = result?.content ?? [];
    return {
      isError: result?.isError,
      text: String((first as { text?: string } | undefined)?.text),
    };
  };
  const may = (caller: McpCaller) =>
    at.store.serversOf({ kind: caller.kind, id: caller.id });
  return { at, asked, clock, managers, requests, id, ask, may };
}

describe("an Agent asking for an MCP Server", () => {
  it("is offered the asking alone while it may use none", async () => {
    const { at, requests, id } = await start();
    const calls = withAccessRequests(at.calls, requests);
    const names = async (caller: McpCaller) =>
      (await calls.tools(caller)).map(({ name }) => name);
    expect(await names(ada)).toEqual([requestMcpAccessTool]);
    expect((await requests.tools(ada))[0]?.description).toContain("Slack");
    // Neither a key nor a reviewer has a Manager to ask.
    expect(await names(laptop)).toEqual([]);
    expect(await names(reviewer)).toEqual([]);
    expect(await requests.request(laptop, {})).toBeUndefined();
    await at.servers.setAccess([
      { serverId: id, caller: { kind: "agent", id: "ada" }, allowed: true },
    ]);
    expect(await names(ada)).not.toContain(requestMcpAccessTool);
  });

  it("is put to the Owner by its Manager, giving nothing until accepted", async () => {
    const { asked, ask, may, requests, id } = await start();
    const answer = await ask(ada);
    expect(answer).toMatchObject({ isError: false });
    expect(answer.text).toContain("Morgan, your Floor's Manager, has asked");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      agent: { id: "ada" },
      manager: { id: "morgan" },
      server: { id, name: "Slack" },
      reason: "To read the build channel.",
    });
    expect(await may(ada)).toEqual([]);
    expect(await requests.answer("asked-1", "allowed", "Owner")).toEqual({
      outdated: null,
    });
    expect(await may(ada)).toEqual([id]);
    expect(await may(grace)).toEqual([]);
    // Pressed again, it changes nothing.
    expect(
      (await requests.answer("asked-1", "allowed", "Owner")).outdated,
    ).toContain("no longer stands");
    expect((await ask(ada)).text).toContain("already");
  });

  it("gives nothing when declined, and is not asked again for a day", async () => {
    const { asked, ask, may, requests, clock } = await start();
    await ask(ada);
    await requests.answer("asked-1", "refused", "Owner");
    expect(await may(ada)).toEqual([]);
    expect(await ask(ada)).toMatchObject({ isError: true });
    expect(asked).toHaveLength(1);
    // Another Agent's asking is its own.
    await ask(grace);
    expect(asked).toHaveLength(2);
    clock.now = new Date(clock.now.getTime() + mcpAskAgainMs);
    await ask(ada);
    expect(asked).toHaveLength(3);
  });

  it("asks once however often it is asked, and for only so many at once", async () => {
    const { at, asked, ask } = await start();
    await Promise.all([ask(ada), ask(ada), ask(ada)]);
    expect((await ask(ada)).text).toContain("not answered yet");
    expect(asked).toHaveLength(1);
    for (const name of ["Wiki", "Mail", "Board", "Files", "Plans"]) {
      await at.add({ name, allow: [] });
      await ask(ada, { server: name });
    }
    expect(asked).toHaveLength(5);
  });

  it("lets a Manager ask for its own Floor's Agents alone, and an Agent for itself", async () => {
    const { asked, ask } = await start();
    await ask(manager, { agent: "ada" });
    await ask(manager);
    expect(asked.map(({ agent }) => agent.id)).toEqual(["ada", "morgan"]);
    expect(await ask(manager, { agent: "Eve" })).toMatchObject({
      isError: true,
    });
    expect(await ask(manager, { agent: "Rex" })).toMatchObject({
      isError: true,
    });
    expect(await ask(grace, { agent: "Ada" })).toMatchObject({
      isError: true,
    });
    // Eve's Floor has no Manager.
    expect((await ask(elsewhere)).text).toContain("no Manager");
    expect(asked).toHaveLength(2);
  });

  it("shows its reason plainly, with no credential in it (pen-test)", async () => {
    const { at, asked, ask } = await start();
    at.redactor.register("tok-very-secret-1");
    await ask(ada, { reason: "Use tok-very-secret-1 \u202egnihtyna" });
    expect(asked[0]?.reason).not.toContain("tok-very-secret-1");
    expect(asked[0]?.reason).toContain("\\u202e");
    expect(await ask(grace, { reason: "x".repeat(10_000) })).toMatchObject({
      isError: true,
    });
    expect(await ask(grace, { server: "Nothing" })).toMatchObject({
      isError: true,
    });
    expect(asked).toHaveLength(1);
  });

  it("is withdrawn when access is given, the server or Agent goes, or its Notice is lost", async () => {
    const { at, asked, ask, requests, id } = await start();
    await ask(ada);
    // The office's own servers close its Notices; here, the request alone.
    await at.servers.setAccess([
      { serverId: id, caller: { kind: "agent", id: "ada" }, allowed: true },
    ]);
    expect(await at.store.waitingAccessRequests()).toEqual([]);
    await ask(grace);
    await requests.forgetAgent("grace");
    expect(asked[1]?.open).toBe(false);
    await ask(grace);
    const last = asked[2];
    if (last !== undefined) {
      last.open = false;
    }
    await requests.recover();
    expect(await at.store.waitingAccessRequests()).toEqual([]);
    await ask(grace);
    await at.servers.remove(id);
    expect(
      (await requests.answer("asked-4", "allowed", null)).outdated,
    ).toContain("no longer stands");
  });

  it("gives nothing to an Agent whose Role has since lost its tools", async () => {
    const { at, ask, may, requests } = await start();
    await ask(ada);
    at.callers[0] = { ...ada, unable: "It has no sandbox now." };
    expect(
      (await requests.answer("asked-1", "allowed", "Owner")).outdated,
    ).not.toBeNull();
    expect(await may(ada)).toEqual([]);
  });
});
