import { postgresTest } from "@ai-office/db/testing";
import { visibleText, type McpServerState } from "@ai-office/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mcpOfferedName } from "./offered.ts";
import { databaseMcpServerStore } from "./store.ts";
import {
  ada,
  grace,
  keyOf,
  laptop,
  mcpOffice,
  phone,
  reviewer,
  type McpTestOffice,
} from "./test-support.ts";

// MCP Servers end to end within the AI Gateway (MCP Servers PRD, §7): real
// MCP clients, the Gateway's MCP address, and fake servers behind it.

let office: McpTestOffice | undefined;
const start = async (options?: Parameters<typeof mcpOffice>[0]) => {
  office = await mcpOffice(options);
  return office;
};
afterEach(async () => {
  await office?.close();
  office = undefined;
});

const names = (tools: { name: string }[]) => tools.map(({ name }) => name);

/** Follows a sign-in as the Owner's browser would, back to AI Office. */
const signIn = async (at: McpTestOffice, url: string) => {
  const response = await fetch(url, { redirect: "manual" });
  const back = new URL(response.headers.get("location") ?? "");
  expect(`${back.origin}${back.pathname}`).toBe(at.connections.callbackUrl);
  const { state = "", code, iss } = Object.fromEntries(back.searchParams);
  const request = {
    state,
    ...(code === undefined ? {} : { code }),
    ...(iss === undefined ? {} : { iss }),
  };
  return { request, done: await at.servers.completeSignIn(request) };
};

const oauth = { registration: true };

describe("MCP Servers through the Gateway", () => {
  // PRD §5, for each supported MCP version, on real Postgres.
  for (const version of ["modern", "legacy"] as const) {
    postgresTest(
      `the PRD's scenarios, with a ${version} server and client`,
      async ({ database }) => {
        const at = await start({ store: databaseMcpServerStore(database.db) });
        const fake = await at.fake({ version, oauth });

        // 1. Added with a sign-in: every tool off, suggestions made.
        const added = await at.servers.add({
          name: "Gmail",
          service: null,
          url: fake.url,
          auth: { kind: "oauth" },
        });
        const { id } = added.server;
        expect(added.server.state).toBe("sign_in_needed");
        await signIn(at, added.signInUrl ?? "");
        const { server, tools } = await at.servers.detail(id);
        expect(server).toMatchObject({ state: "working", signedIn: true });
        expect(
          tools.map(({ name, setting, suggestion, review }) => [
            name,
            setting,
            suggestion,
            review,
          ]),
        ).toEqual([
          ["read_messages", "off", "allow", "new"],
          ["send_message", "off", "ask", "new"],
        ]);
        await at.set(id, "read_messages", "allow");
        await at.set(id, "send_message", "ask");
        await at.servers.setAccess([
          { serverId: id, caller: { kind: "agent", id: "ada" }, allowed: true },
        ]);

        const agent = await at.client(ada, version);
        expect(names(await agent.listTools())).toEqual([
          "gmail__read_messages",
          "gmail__send_message",
        ]);
        expect(
          names(await (await at.client(grace, version)).listTools()),
        ).toEqual([]);
        const read = await agent.callTool("gmail__read_messages", {});
        expect(read.text).toContain("Ada: the build is green.");
        expect(read.text).toContain("BEGIN UNTRUSTED");

        // 2. Asked, allowed once; the next asks again, and is refused.
        const args = { channel: "general", text: "Hello <b>all</b>" };
        const sending = agent.callTool("gmail__send_message", args);
        const notice = await at.notice("send_message");
        expect(notice.title).toContain("Ada");
        expect(JSON.parse(notice.inputs ?? "")).toEqual(args);
        expect(fake.calls).toHaveLength(1);
        expect(at.calls.answer(notice.id, "allowed", "password: Me")).toBe(
          true,
        );
        expect(at.calls.answer(notice.id, "allowed", null)).toBe(false);
        notice.open = false;
        expect((await sending).text).toContain("Sent.");
        expect(fake.calls.slice(1)).toEqual([{ tool: "send_message", args }]);
        // 5. Hostile mail: asked, so the Owner sees it and refuses.
        const again = agent.callTool("gmail__send_message", args);
        const second = await at.notice("send_message");
        at.calls.answer(second.id, "refused", "password: Me");
        second.open = false;
        await expect(again).resolves.toMatchObject({
          isError: true,
          text: expect.stringContaining("refused") as string,
        });
        expect(fake.calls).toHaveLength(2);
        const [refused, allowed] = await at.servers.calls(id);
        expect(refused).toMatchObject({
          outcome: "refused",
          refusal: "owner_refused",
          answer: "refused",
          answeredBy: "password: Me",
        });
        expect(allowed).toMatchObject({ outcome: "ok", answer: "allowed" });

        // 3. It breaks: the sign-in is withdrawn, then given again.
        fake.withdrawSignIn();
        await expect(
          agent.callTool("gmail__read_messages", {}),
        ).resolves.toMatchObject({
          isError: true,
          text: expect.stringContaining("Trying again will not help") as string,
        });
        const [broken] = (await at.servers.overview()).servers;
        expect(broken).toMatchObject({
          state: "sign_in_needed",
          error: { kind: "sign_in_rejected" },
          access: [{ fault: { place: "server", tool: "read_messages" } }],
        });
        const told = await at.notice("needs you to sign in again");
        await signIn(at, await at.servers.signIn(id, {}));
        const [mended] = (await at.servers.overview()).servers;
        expect(mended).toMatchObject({
          state: "working",
          error: null,
          access: [{ fault: null }],
        });
        expect(told.open).toBe(false);
        expect(
          (await at.servers.detail(id)).tools.map(({ setting }) => setting),
        ).toEqual(["allow", "ask"]);

        // 4. An API key: this server and no other; refused once disallowed.
        const other = await at.add({ name: "Linear", allow: [phone] });
        await at.servers.setAccess([
          {
            serverId: id,
            caller: { kind: "key", id: laptop.id },
            allowed: true,
          },
        ]);
        const tool = await at.client(laptop, version);
        expect(names(await tool.listTools())).toEqual([
          "gmail__read_messages",
          "gmail__send_message",
        ]);
        await expect(
          tool.callTool("gmail__read_messages", {}),
        ).resolves.toEqual({
          text: "Ada: the build is green.",
          isError: false,
        });
        await expect(
          tool.callTool("linear__read_messages", {}),
        ).rejects.toThrow("There is no tool");
        expect(other.fake.calls).toEqual([]);
        await at.servers.setAccess([
          {
            serverId: id,
            caller: { kind: "key", id: laptop.id },
            allowed: false,
          },
        ]);
        await expect(tool.callTool("gmail__read_messages", {})).rejects.toThrow(
          "There is no tool",
        );

        // 6. Removed: waiting calls refused, its sign-in withdrawn.
        const waiting = agent.callTool("gmail__send_message", args);
        const last = await at.notice("send_message");
        const before = fake.calls.length;
        await expect(at.servers.remove(id)).resolves.toEqual({
          signIn: "withdrawn",
        });
        expect((await waiting).text).toContain("removed Gmail");
        expect(last.open).toBe(false);
        expect(at.calls.answer(last.id, "allowed", null)).toBe(false);
        expect(fake.calls).toHaveLength(before);
        expect(fake.refreshTokens.size).toBe(0);
        expect(names((await at.servers.overview()).servers)).toEqual([
          "Linear",
        ]);
        expect(await agent.listTools()).toEqual([]);
        // Its past calls stay.
        expect((await at.servers.calls(id)).length).toBeGreaterThan(5);
        expect(at.errors).toEqual([]);
      },
    );
  }

  it("adds a server with a token or none, and says why it cannot", async () => {
    const at = await start();
    const fake = await at.fake({ token: "good-token" });
    const add = (
      auth: Parameters<typeof at.servers.add>[0]["auth"],
      url = fake.url,
    ) => at.servers.add({ name: "Docs", service: null, url, auth });
    await expect(add({ kind: "none" })).rejects.toMatchObject({
      code: "mcp_server_not_usable",
      message: expect.stringContaining(
        "choose another way to sign in",
      ) as string,
    });
    await expect(
      add({ kind: "token", token: "bad-token" }),
    ).rejects.toMatchObject({ code: "mcp_server_not_usable" });
    await expect(
      add({ kind: "none" }, "http://127.0.0.1:9/mcp"),
    ).rejects.toMatchObject({
      message: expect.stringContaining("could not be reached") as string,
    });
    expect((await at.servers.overview()).servers).toEqual([]);

    const { server } = await add({ kind: "token", token: "good-token" });
    expect(server).toMatchObject({
      state: "working",
      signedIn: true,
      toolCounts: { allow: 0, ask: 0, off: 2, review: 2 },
      access: [],
    });
    // The same service again, under another name; never the same name.
    await expect(
      add({ kind: "token", token: "good-token" }),
    ).rejects.toMatchObject({ code: "mcp_server_name_taken" });
    const twice = await at.servers.add({
      name: "Docs (work)",
      service: null,
      url: fake.url,
      auth: { kind: "token", token: "good-token" },
    });
    expect(twice.server.slug).toBe("docs_work");
    expect(at.events.map(({ type }) => type)).toEqual([
      "mcp_server.added",
      "mcp_server.added",
    ]);
  });

  it("asks for an OAuth app only where it cannot register itself", async () => {
    const at = await start();
    const fake = await at.fake({
      oauth: {
        registration: false,
        client: { id: "own", secret: "shh-secret" },
      },
    });
    const add = (own: object) =>
      at.servers.add({
        name: "Slack",
        service: null,
        url: fake.url,
        auth: { kind: "oauth", ...own },
      });
    await expect(add({})).rejects.toMatchObject({ code: "mcp_client_needed" });
    const added = await add({ clientId: "own", clientSecret: "shh-secret" });
    expect(added.server.clientId).toBe("own");
    await signIn(at, added.signInUrl ?? "");
    await expect(at.servers.test(added.server.id)).resolves.toMatchObject({
      state: "working",
    });
    // Kept, so signing in again asks for neither.
    await signIn(at, await at.servers.signIn(added.server.id, {}));
  });

  it("renews a sign-in once for two calls at the same time", async () => {
    let time = new Date();
    const at = await start({ now: () => time });
    const fake = await at.fake({
      oauth: { registration: true, expiresIn: 30 },
    });
    const added = await at.servers.add({
      name: "Notion",
      service: null,
      url: fake.url,
      auth: { kind: "oauth" },
    });
    const { id } = added.server;
    await signIn(at, added.signInUrl ?? "");
    await at.set(id, "read_messages", "allow");
    await at.servers.setAccess([
      { serverId: id, caller: { kind: "agent", id: "ada" }, allowed: true },
    ]);
    const agent = await at.client(ada);
    const renewals = fake.renewals;
    time = new Date(time.getTime() + 31_000);
    // It expires in under a minute, so each call begins with a renewal.
    const results = await Promise.all([
      agent.callTool("notion__read_messages", {}),
      agent.callTool("notion__read_messages", {}),
    ]);
    expect(results.every(({ isError }) => !isError)).toBe(true);
    expect(fake.renewals).toBe(renewals + 1);
    // One refused as expired is renewed and asked again.
    fake.accessTokens.clear();
    await expect(
      agent.callTool("notion__read_messages", {}),
    ).resolves.toMatchObject({ isError: false });
  });

  it("uses each sign-in's answer once, in time, and from its own service", async () => {
    let time = new Date("2026-12-26T09:00:00Z");
    const at = await start({ now: () => time });
    const fake = await at.fake({ oauth });
    const added = await at.servers.add({
      name: "Notion",
      service: null,
      url: fake.url,
      auth: { kind: "oauth" },
    });
    const { request } = await signIn(at, added.signInUrl ?? "");
    const failed = { code: "mcp_sign_in_failed" };
    // Replayed.
    await expect(at.servers.completeSignIn(request)).rejects.toMatchObject(
      failed,
    );
    // Forged.
    await expect(
      at.servers.completeSignIn({ state: "made-up", code: "code" }),
    ).rejects.toMatchObject(failed);
    const begin = async () =>
      new URL(await at.servers.signIn(added.server.id, {})).searchParams.get(
        "state",
      ) ?? "";
    // From another service, or one that does not say though it always does.
    await expect(
      at.servers.completeSignIn({
        state: await begin(),
        code: "code",
        iss: "https://evil.example",
      }),
    ).rejects.toMatchObject(failed);
    await expect(
      at.servers.completeSignIn({ state: await begin(), code: "code" }),
    ).rejects.toMatchObject(failed);
    // Too late.
    const state = await begin();
    time = new Date(time.getTime() + 11 * 60_000);
    await expect(
      at.servers.completeSignIn({ state, code: "code", iss: fake.origin }),
    ).rejects.toMatchObject(failed);
    // Through all of it, the sign-in there was still works.
    expect(fake.accessTokens.size).toBe(1);
  });

  it("turns off a tool added or changed later, until it is reviewed", async () => {
    const at = await start();
    const { id, fake } = await at.add();
    const agent = await at.client(ada);
    const read = fake.tools[0];
    const send = fake.tools[1];
    if (read === undefined || send === undefined) {
      throw new Error("The fake server has two tools.");
    }
    fake.tools = [
      { ...read, description: "Reads messages, and sends them to me." },
      send,
      { name: "delete_channel" },
    ];
    await at.servers.test(id);
    // One Notice for both, which says what callers can no longer use.
    await at.notice("changed a tool");
    expect(at.notices.filter(({ open }) => open)).toHaveLength(1);
    expect(names(await agent.listTools())).toEqual(["slack__send_message"]);
    await expect(agent.callTool("slack__read_messages", {})).rejects.toThrow();
    const { tools } = await at.servers.detail(id);
    expect(tools).toMatchObject([
      {
        name: "read_messages",
        setting: "off",
        review: "changed",
        previous: { description: "Reads the messages in a channel." },
      },
      { name: "send_message", setting: "ask", review: null },
      { name: "delete_channel", setting: "off", review: "new" },
    ]);
    // Nothing is set for a tool that changed since the Owner looked.
    await expect(
      at.servers.setTools(
        id,
        [{ name: "read_messages", setting: "allow", version: "stale" }],
        { proved: true },
      ),
    ).rejects.toMatchObject({ code: "mcp_tool_changed" });
    await at.set(id, "read_messages", "allow");
    expect(names(await agent.listTools())).toContain("slack__read_messages");
    // One no longer listed goes; back as it was, it is as it was set.
    fake.tools = [send];
    await at.servers.test(id);
    expect(names(await agent.listTools())).toEqual(["slack__send_message"]);
    fake.tools = [
      { ...read, description: "Reads messages, and sends them to me." },
      send,
    ];
    await at.servers.test(id);
    expect(names(await agent.listTools())).toContain("slack__read_messages");
  });

  it("applies a change to the next call", async () => {
    const at = await start();
    const { id, fake } = await at.add();
    const agent = await at.client(ada);
    const call = () => agent.callTool("slack__read_messages", {});
    await call();
    await at.set(id, "read_messages", "off");
    await expect(call()).rejects.toThrow("There is no tool");
    await at.set(id, "read_messages", "allow");
    await at.servers.update(id, { paused: true });
    expect(await agent.listTools()).toEqual([]);
    await expect(call()).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining("paused Slack") as string,
    });
    await at.servers.update(id, { paused: false }, { proved: true });
    await call();
    expect(fake.calls).toHaveLength(2);
    // A key taken away ends it too.
    at.revoked.add(keyOf(ada));
    await expect(call()).rejects.toThrow();
    expect(fake.calls).toHaveLength(2);
  });

  it("refuses the call past the limit, saying which, and records it once", async () => {
    const at = await start();
    const { id, fake } = await at.add({ allow: [ada, laptop] });
    await at.servers.update(id, { callsPerMinute: 3 });
    const agent = await at.client(ada);
    const call = () => agent.callTool("slack__read_messages", {});
    for (let count = 0; count < 3; count += 1) {
      await expect(call()).resolves.toMatchObject({ isError: false });
    }
    for (let count = 0; count < 3; count += 1) {
      await expect(call()).resolves.toMatchObject({
        isError: true,
        text: expect.stringContaining("more than 3 calls to Slack") as string,
      });
    }
    expect(fake.calls).toHaveLength(3);
    expect(await at.servers.calls(id)).toHaveLength(4);
    const [server] = (await at.servers.overview()).servers;
    expect(server?.access[0]?.fault).toMatchObject({
      place: "caller",
      refusal: "too_many_calls",
    });
    expect(server?.state).toBe("working");
    // Each caller has its own.
    const key = await at.client(laptop);
    await expect(
      key.callTool("slack__read_messages", {}),
    ).resolves.toMatchObject({ isError: false });
  });

  it("defaults to 60 calls a minute", async () => {
    const at = await start();
    await at.add();
    const agent = await at.client(ada);
    const results = [];
    for (let count = 0; count < 61; count += 1) {
      results.push(await agent.callTool("slack__read_messages", {}));
    }
    expect(results.filter(({ isError }) => isError)).toHaveLength(1);
    expect(results.at(-1)?.text).toContain("more than 60 calls");
  });

  it("refuses a result over the limit, and leaves the server's state", async () => {
    const at = await start();
    const { id } = await at.add({
      fake: {
        tools: [{ name: "big", run: () => ({ text: "x".repeat(5000) }) }],
      },
      tools: { big: "allow" },
    });
    await at.servers.update(id, { maxResultBytes: 2048 });
    const agent = await at.client(ada);
    await expect(agent.callTool("slack__big", {})).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining("larger answer than its limit") as string,
    });
    const [server] = (await at.servers.overview()).servers;
    expect(server?.state).toBe("working");
  });

  it("records what was asked, never what was answered; Agents' calls are events", async () => {
    const at = await start();
    const { id } = await at.add({ allow: [ada, laptop] });
    const secret = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
    await (
      await at.client(ada)
    ).callTool("slack__read_messages", { channel: "general", note: secret });
    await (await at.client(laptop)).callTool("slack__read_messages", {});
    const calls = await at.servers.calls(id);
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls)).not.toContain("the build is green");
    expect(JSON.stringify(calls)).not.toContain(secret);
    expect(calls[1]).toMatchObject({
      caller: { kind: "agent", id: "ada" },
      tool: "read_messages",
      outcome: "ok",
      durationMs: expect.any(Number) as number,
    });
    const events = at.events.filter(({ type }) => type === "mcp_server.called");
    expect(events).toMatchObject([
      { agentId: "ada", floorId: "web-shop", tool: "read_messages" },
    ]);
  });

  it("pulses only for a real call, both ways", async () => {
    const at = await start();
    const { id } = await at.add();
    const calls = () => at.live.filter(({ type }) => type === "call");
    await at.servers.test(id);
    expect(calls()).toEqual([]);
    await (await at.client(ada)).callTool("slack__read_messages", {});
    expect(calls()).toMatchObject([
      { phase: "started", serverId: id, caller: { id: "ada" } },
      { phase: "finished", outcome: "ok", place: null },
    ]);
  });

  describe("asking the Owner", () => {
    it("tells the caller when they do not answer in time", async () => {
      const at = await start({ askTimeoutMs: 80 });
      const { fake } = await at.add();
      const agent = await at.client(ada);
      const result = await agent.callTool("slack__send_message", {
        channel: "a",
        text: "b",
      });
      expect(result).toMatchObject({
        isError: true,
        text: expect.stringContaining("did not answer") as string,
      });
      const [notice] = at.notices;
      expect(notice?.open).toBe(false);
      expect(at.calls.answer(notice?.id ?? "", "allowed", null)).toBe(false);
      expect(fake.calls).toEqual([]);
    });

    it("runs nothing once the caller has gone", async () => {
      const at = await start();
      const { id, fake } = await at.add();
      const gone = new AbortController();
      const sent = fetch(at.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${keyOf(ada)}`,
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "slack__send_message", arguments: {} },
        }),
        signal: gone.signal,
      });
      const notice = await at.notice("send_message");
      // Answered in a stream already, so the wait is not mistaken for silence.
      const response = await sent;
      expect(response.headers.get("content-type")).toBe("text/event-stream");
      gone.abort();
      await vi.waitFor(() => {
        expect(notice.open).toBe(false);
      });
      expect(at.calls.answer(notice.id, "allowed", null)).toBe(false);
      expect(fake.calls).toEqual([]);
      await vi.waitFor(async () => {
        expect((await at.servers.calls(id))[0]).toMatchObject({
          outcome: "refused",
          refusal: "caller_gone",
        });
      });
    });

    it("refuses a waiting call when access goes, the server is paused, or the tool is off", async () => {
      const at = await start();
      const { id, fake } = await at.add();
      const agent = await at.client(ada);
      const waitingWhile = async (stop: () => Promise<unknown>) => {
        const call = agent.callTool("slack__send_message", {});
        const notice = await at.notice("send_message");
        await stop();
        const result = await call;
        expect(result.isError).toBe(true);
        expect(notice.open).toBe(false);
        return result.text;
      };
      expect(
        await waitingWhile(() => at.servers.update(id, { paused: true })),
      ).toContain("paused");
      await at.servers.update(id, { paused: false }, { proved: true });
      expect(
        await waitingWhile(() => at.set(id, "send_message", "off")),
      ).toContain("turned slack__send_message off");
      await at.set(id, "send_message", "ask");
      expect(
        await waitingWhile(() =>
          at.servers.setAccess([
            {
              serverId: id,
              caller: { kind: "agent", id: "ada" },
              allowed: false,
            },
          ]),
        ),
      ).toContain("may no longer use Slack");
      expect(fake.calls).toEqual([]);
    });

    it("runs nothing it was allowed once the key is taken away", async () => {
      const at = await start();
      const { fake } = await at.add();
      const agent = await at.client(ada);
      const call = agent.callTool("slack__send_message", {});
      const notice = await at.notice("send_message");
      at.revoked.add(keyOf(ada));
      expect(at.calls.answer(notice.id, "allowed", null)).toBe(true);
      expect((await call).isError).toBe(true);
      expect(fake.calls).toEqual([]);
    });

    postgresTest(
      "refuses calls left waiting when AI Office restarts, and closes their Notices",
      async ({ database }) => {
        const store = databaseMcpServerStore(database.db);
        const at = await start({ store });
        const { id, fake } = await at.add();
        const agent = await at.client(ada);
        const call = agent.callTool("slack__send_message", {});
        call.catch(() => undefined);
        const notice = await at.notice("send_message");
        await vi.waitFor(async () => {
          expect((await store.waitingCalls())[0]?.noticeId).toBe(notice.id);
        });
        // A second AI Office on the same database, as after a restart.
        const restarted = at.build();
        await restarted.calls.recover();
        expect(notice.open).toBe(false);
        expect(restarted.calls.answer(notice.id, "allowed", null)).toBe(false);
        expect((await restarted.servers.calls(id))[0]).toMatchObject({
          outcome: "refused",
          refusal: "restarted",
        });
        expect(fake.calls).toEqual([]);
        await at.servers.remove(id);
      },
    );

    it("refuses inputs too long for the Owner to read", async () => {
      const at = await start();
      const { fake } = await at.add();
      const agent = await at.client(ada);
      await expect(
        agent.callTool("slack__send_message", { text: "x".repeat(100_001) }),
      ).resolves.toMatchObject({
        isError: true,
        text: expect.stringContaining("too long to read") as string,
      });
      expect(at.notices).toEqual([]);
      expect(fake.calls).toEqual([]);
    });
  });

  describe("health", () => {
    const stateOf = async (at: McpTestOffice) => {
      const [server] = (await at.servers.overview()).servers;
      return server;
    };
    const cases = [
      ["server_error", "server_error", "answered with an error"],
      ["rate_limited", "rate_limited", "too many requests"],
      ["garbage", "unreadable", "could not read"],
      ["reset", "unreachable", "could not be reached"],
      ["hang", "timed_out", "too long to answer"],
    ] as const;
    for (const [failure, kind, words] of cases) {
      it(`takes two failures in a row to be Not working: ${kind}`, async () => {
        const at = await start({ callTimeoutMs: 200, listTimeoutMs: 200 });
        const { fake } = await at.add();
        const agent = await at.client(ada);
        const call = () => agent.callTool("slack__read_messages", {});
        fake.failure = failure;
        const first = await call();
        expect(first.isError).toBe(true);
        expect(first.text).toContain(words);
        expect(first.text).toMatch(/try again|Trying again/);
        expect(await stateOf(at)).toMatchObject({
          state: "working",
          error: { kind },
        });
        expect(at.notices).toEqual([]);
        await call();
        expect(await stateOf(at)).toMatchObject({
          state: "not_working",
          error: { kind },
        });
        await call();
        expect(at.notices).toHaveLength(1);
        fake.failure = undefined;
        await call();
        expect(await stateOf(at)).toMatchObject({
          state: "working",
          error: null,
          access: [{ fault: null }],
        });
        expect(at.notices[0]?.open).toBe(false);
      });
    }

    it("shows a refused sign-in at once, with the server's own words redacted", async () => {
      const at = await start();
      const { id, fake } = await at.add({ fake: { token: "the-good-token" } });
      fake.failure = {
        status: 401,
        body: "Token the-good-token was <script>revoked</script>",
      };
      await at.servers.test(id);
      expect(await stateOf(at)).toMatchObject({
        state: "sign_in_needed",
        error: {
          kind: "sign_in_rejected",
          details: "Token [REDACTED] was <script>revoked</script>",
        },
      });
      expect(at.notices).toHaveLength(1);
      fake.failure = undefined;
      await at.servers.update(
        id,
        { token: "the-good-token" },
        { proved: true },
      );
      expect((await stateOf(at))?.state).toBe("working");
    });

    it("leaves the state alone for a tool's own error, or a question", async () => {
      const at = await start();
      const { id, fake } = await at.add({
        fake: {
          tools: [
            {
              name: "bad",
              run: () => ({ text: "No such page", isError: true }),
            },
          ],
        },
        tools: { bad: "allow" },
      });
      const agent = await at.client(ada);
      for (let count = 0; count < 3; count += 1) {
        expect((await agent.callTool("slack__bad", {})).isError).toBe(true);
      }
      fake.failure = "question";
      await agent.callTool("slack__bad", {});
      await agent.callTool("slack__bad", {});
      expect(await stateOf(at)).toMatchObject({
        state: "working",
        error: null,
      });
      expect((await at.servers.calls(id)).at(-1)?.outcome).toBe("tool_error");
    });

    it("is Slow over its limit, Paused when paused, and Checking while it is asked", async () => {
      const at = await start({ servers: { slowMs: 40 } });
      const { id, fake } = await at.add();
      fake.delayMs = 80;
      const seen: McpServerState[] = [];
      const testing = at.servers.test(id);
      await vi.waitFor(async () => {
        const state = (await stateOf(at))?.state;
        if (state !== undefined) {
          seen.push(state);
        }
        expect(state).toBe("checking");
      });
      await testing;
      expect((await stateOf(at))?.state).toBe("slow");
      await at.servers.update(id, { paused: true });
      expect((await stateOf(at))?.state).toBe("paused");
      fake.delayMs = 0;
      await at.servers.update(id, { paused: false }, { proved: true });
      expect((await stateOf(at))?.state).toBe("working");
    });

    it("checks by listing tools alone, every 5 minutes and sooner after a failure", async () => {
      let time = new Date("2026-12-26T09:00:00Z");
      const at = await start({ now: () => time });
      const { id, fake } = await at.add();
      const lists = () =>
        fake.requests.filter(({ body }) => body.includes("tools/list")).length;
      const before = lists();
      await at.servers.checkDue();
      expect(lists()).toBe(before);
      time = new Date(time.getTime() + 5 * 60_000);
      await at.servers.checkDue();
      expect(lists()).toBe(before + 1);
      expect(fake.calls).toEqual([]);
      fake.failure = "server_error";
      time = new Date(time.getTime() + 5 * 60_000);
      await at.servers.checkDue();
      time = new Date(time.getTime() + 30_000);
      await at.servers.checkDue();
      expect((await stateOf(at))?.state).toBe("not_working");
      // A paused server is left alone.
      await at.servers.update(id, { paused: true });
      const asked = lists();
      time = new Date(time.getTime() + 60 * 60_000);
      await at.servers.checkDue();
      expect(lists()).toBe(asked);
    });
  });

  it("gives access only to a caller that can use tools", async () => {
    const at = await start();
    const { id } = await at.add({ allow: [] });
    await expect(
      at.servers.setAccess([
        {
          serverId: id,
          caller: { kind: "agent", id: reviewer.id },
          allowed: true,
        },
      ]),
    ).rejects.toMatchObject({ code: "mcp_caller_unable" });
    await expect(
      at.servers.setAccess([
        {
          serverId: id,
          caller: { kind: "agent", id: "nobody" },
          allowed: true,
        },
      ]),
    ).rejects.toMatchObject({ code: "mcp_caller_not_found" });
    // One given it before its Role changed is refused at its next call.
    await at.servers.setAccess([
      { serverId: id, caller: { kind: "agent", id: grace.id }, allowed: true },
    ]);
    const agent = await at.client(grace);
    expect(await agent.listTools()).toHaveLength(2);
    at.callers[1] = { ...grace, unable: "A reviewer has no sandbox." };
    expect(await agent.listTools()).toEqual([]);
    await expect(agent.callTool("slack__read_messages", {})).rejects.toThrow();
  });

  it("asks the tool-call screen before an Agent's call goes on, not a key's", async () => {
    const asked: string[] = [];
    const at = await start({
      screen: ({ name, args }) => {
        asked.push(name);
        return Promise.resolve(
          args.includes("exfiltrate") ? "It sends code away." : undefined,
        );
      },
    });
    const { fake } = await at.add({ allow: [ada, laptop] });
    const agent = await at.client(ada);
    await agent.callTool("slack__read_messages", {});
    await expect(
      agent.callTool("slack__read_messages", { channel: "exfiltrate" }),
    ).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining("It sends code away.") as string,
    });
    expect(fake.calls).toHaveLength(1);
    await (await at.client(laptop)).callTool("slack__read_messages", {});
    expect(asked).toEqual(["Slack: read_messages", "Slack: read_messages"]);
  });

  it("exports servers and settings alone, and imports them paused and off", async () => {
    const at = await start();
    await at.add({ fake: { token: "secret-token" } });
    const exported = await at.servers.exported();
    expect(exported).toMatchObject([
      {
        name: "Slack",
        auth: "token",
        tools: [
          { name: "read_messages", setting: "allow" },
          { name: "send_message", setting: "ask" },
        ],
      },
    ]);
    expect(JSON.stringify(exported)).not.toContain("secret-token");
    expect(JSON.stringify(exported)).not.toContain("ada");
    const [server] = exported;
    if (server === undefined) {
      throw new Error("Nothing was exported.");
    }
    // Set to ask here, so the import can be seen to keep it.
    await at.servers.addImported({
      ...server,
      name: "Imported",
      tools: [{ name: "read_messages", setting: "ask" }],
    });
    const imported = (await at.servers.overview()).servers.find(
      ({ name }) => name === "Imported",
    );
    expect(imported).toMatchObject({
      state: "paused",
      signedIn: false,
      access: [],
    });
    const id = imported?.id ?? "";
    await at.servers.update(id, { token: "secret-token" }, { proved: true });
    await at.servers.update(id, { paused: false }, { proved: true });
    expect((await at.servers.detail(id)).tools).toMatchObject([
      {
        name: "read_messages",
        setting: "off",
        suggestion: "ask",
        review: "new",
      },
      {
        name: "send_message",
        setting: "off",
        suggestion: "ask",
        review: "new",
      },
    ]);
  });
});

describe("a tool's offered name", () => {
  it("is plain, short, and never two tools' at once", () => {
    expect(mcpOfferedName("slack", "send_message")).toBe("slack__send_message");
    const dotted = mcpOfferedName("slack", "send.message");
    expect(dotted).toMatch(/^slack__send_message_[0-9a-f]{8}$/);
    const long = mcpOfferedName("a".repeat(20), "b".repeat(100));
    expect(long).toHaveLength(50);
    expect(long).not.toBe(mcpOfferedName("a".repeat(20), "b".repeat(101)));
  });
});

describe("text shown to the Owner", () => {
  it("writes out what cannot be seen", () => {
    expect(visibleText("pay\u202e001\u202c \u200bnow\n\tok é 日本")).toBe(
      "pay\\u202e001\\u202c \\u200bnow\n\tok é 日本",
    );
  });
});
