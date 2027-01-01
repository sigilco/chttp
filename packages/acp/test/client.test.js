// AcpClient protocol behavior — runs on the tsc build (node --test).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AcpClient,
  buildClientCapabilities,
  agentSupportsLoadSession,
  agentSupportsResume,
  agentSupportsClose,
  agentSupportsSystemPromptOverride,
  agentSupportsMcpHttp,
  agentSupportsImage,
} from "../dist/esm/index.js";
import { FakeTransport, tick } from "./helpers.js";

function makeClient(transport, caps = undefined) {
  return new AcpClient({
    name: "test-client",
    version: "0.1.0",
    transport,
    capabilities: caps,
  });
}

test("initialize sends protocolVersion, clientCapabilities and clientInfo", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  const p = c.initialize();
  const req = t.last();
  assert.equal(req.method, "initialize");
  assert.equal(req.jsonrpc, "2.0");
  assert.equal(typeof req.id, "number");
  assert.equal(req.params.protocolVersion, 1);
  assert.deepEqual(req.params.clientCapabilities, {});
  assert.deepEqual(req.params.clientInfo, { name: "test-client", version: "0.1.0" });
  t.respond(req.id, {
    protocolVersion: 1,
    agentCapabilities: { loadSession: true },
    agentInfo: { name: "agent-x", version: "2.0.0" },
    authMethods: [],
  });
  const init = await p;
  assert.equal(init.protocolVersion, 1);
  assert.equal(init.agentCapabilities.loadSession, true);
  assert.equal(init.agentInfo.name, "agent-x");
  assert.deepEqual(init.authMethods, []);
});

test("initialize carries the client title when given", async () => {
  const t = new FakeTransport();
  const c = new AcpClient({
    name: "n",
    version: "1",
    title: "Nice Title",
    transport: t,
  });
  const p = c.initialize();
  assert.equal(t.last().params.clientInfo.title, "Nice Title");
  t.respond(t.last().id, { protocolVersion: 1, agentCapabilities: {} });
  await p;
});

test("initialize surfaces the negotiated capabilities and agent info", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  const p = c.initialize();
  t.respond(t.last().id, {
    protocolVersion: 1,
    agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
    agentInfo: { name: "a", version: "1", title: "A" },
  });
  await p;
  assert.equal(c.supportsLoadSession(), true);
  assert.equal(c.agentInfo().title, "A");
  assert.equal(agentSupportsImage(c.agentCapabilities()), true);
  assert.equal(agentSupportsMcpHttp(c.agentCapabilities()), false);
});

test("initialize surfaces a JSON-RPC error as a JsonRpcError", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  const p = c.initialize();
  t.respondError(t.last().id, -32601, "no initialize");
  await assert.rejects(p, (e) => e.code === -32601 && e.message === "no initialize");
});

test("newSession sends cwd and mcpServers and returns the sessionId", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  const p = c.newSession({ cwd: "/repo" });
  const req = t.last();
  assert.equal(req.method, "session/new");
  assert.deepEqual(req.params.cwd, "/repo");
  assert.deepEqual(req.params.mcpServers, []);
  t.respond(req.id, { sessionId: "sess_abc" });
  assert.equal(await p, "sess_abc");
});

test("newSession passes mcpServers, additionalDirectories and systemPrompt through", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  const servers = [{ name: "fs", command: "/bin/fs", args: ["--stdio"], env: [] }];
  const p = c.newSession({
    cwd: "/repo",
    mcpServers: servers,
    additionalDirectories: ["/shared"],
    systemPrompt: { mode: "append", content: [{ type: "text", text: "be brief" }] },
  });
  const req = t.last();
  assert.deepEqual(req.params.mcpServers, servers);
  assert.deepEqual(req.params.additionalDirectories, ["/shared"]);
  assert.deepEqual(req.params.systemPrompt.mode, "append");
  t.respond(req.id, { sessionId: "s1" });
  await p;
});

test("newSession rejects a result without a sessionId", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  const p = c.newSession({ cwd: "/repo" });
  t.respond(t.last().id, {});
  await assert.rejects(p, (e) => e.code === -32602);
});

test("loadSession refuses when the agent does not advertise loadSession", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  const p = c.initialize();
  t.respond(t.last().id, { protocolVersion: 1, agentCapabilities: {} });
  await p;
  await assert.rejects(
    c.loadSession({ sessionId: "s1", cwd: "/repo" }),
    (e) => e.code === -32601,
  );
  assert.equal(t.withMethod("session/load").length, 0);
});

test("loadSession sends sessionId, cwd and mcpServers when supported", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  const p = c.initialize();
  t.respond(t.last().id, { protocolVersion: 1, agentCapabilities: { loadSession: true } });
  await p;
  const lp = c.loadSession({ sessionId: "s1", cwd: "/repo", mcpServers: [] });
  const req = t.last();
  assert.equal(req.method, "session/load");
  assert.equal(req.params.sessionId, "s1");
  assert.equal(req.params.cwd, "/repo");
  t.respond(req.id, {});
  await lp;
});

test("resumeSession and closeSession hit the documented methods", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  const p = c.initialize();
  t.respond(t.last().id, { protocolVersion: 1, agentCapabilities: {} });
  await p;
  const rp = c.resumeSession({ sessionId: "s1", cwd: "/repo" });
  assert.equal(t.last().method, "session/resume");
  t.respond(t.last().id, {});
  await rp;
  const cp = c.closeSession("s1");
  assert.equal(t.last().method, "session/close");
  assert.equal(t.last().params.sessionId, "s1");
  t.respond(t.last().id, {});
  await cp;
});

test("prompt sends the content blocks and returns the stopReason", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  const p = c.prompt("s1", [{ type: "text", text: "hello" }]);
  const req = t.last();
  assert.equal(req.method, "session/prompt");
  assert.equal(req.params.sessionId, "s1");
  assert.deepEqual(req.params.prompt, [{ type: "text", text: "hello" }]);
  t.respond(req.id, { stopReason: "end_turn" });
  const out = await p;
  assert.equal(out.stopReason, "end_turn");
});

test("prompt defaults the stopReason to end_turn when the agent omits it", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  const p = c.prompt("s1", [{ type: "text", text: "hi" }]);
  t.respond(t.last().id, {});
  assert.equal((await p).stopReason, "end_turn");
});

test("prompt surfaces an error envelope", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  const p = c.prompt("s1", [{ type: "text", text: "hi" }]);
  t.respondError(t.last().id, -32000, "auth required");
  await assert.rejects(p, (e) => e.code === -32000);
});

test("cancel sends a notification (no id) and never awaits a response", () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  assert.equal(c.cancel("s1"), true);
  const req = t.last();
  assert.equal(req.method, "session/cancel");
  assert.equal(req.id, undefined);
  assert.deepEqual(req.params, { sessionId: "s1" });
});

test("session/update notifications reach the update handler with session id", () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  const seen = [];
  c.onUpdate((sessionId, update) => seen.push([sessionId, update]));
  t.deliver({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "s1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } },
    },
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0], "s1");
  assert.equal(seen[0][1].sessionUpdate, "agent_message_chunk");
});

test("every notification reaches the generic notification handler", () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  const seen = [];
  c.onNotification((n) => seen.push(n.method));
  t.deliver({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: {} } });
  t.deliver({ jsonrpc: "2.0", method: "auth/status_update", params: {} });
  assert.deepEqual(seen, ["session/update", "auth/status_update"]);
});

test("a reverse-request without a handler answers -32601", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  t.deliver({
    jsonrpc: "2.0",
    id: 99,
    method: "session/request_permission",
    params: { sessionId: "s1", toolCall: { toolCallId: "c1" }, options: [] },
  });
  await tick();
  assert.equal(t.answered.length, 1);
  assert.equal(t.answered[0].id, 99);
  assert.equal(t.answered[0].error.code, -32601);
});

test("the permission handler answers the agent with the selected outcome", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  c.onPermissionRequest((params) => {
    assert.equal(params.sessionId, "s1");
    return { outcome: { outcome: "selected", optionId: params.options[0].optionId } };
  });
  t.deliver({
    jsonrpc: "2.0",
    id: 7,
    method: "session/request_permission",
    params: {
      sessionId: "s1",
      toolCall: { toolCallId: "c1" },
      options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" }],
    },
  });
  await tick();
  assert.equal(t.answered.length, 1);
  assert.deepEqual(t.answered[0].result, { outcome: { outcome: "selected", optionId: "allow-once" } });
});

test("a reverse-request handler may be async", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  c.onFsReadTextFile(async (params) => {
    assert.equal(params.path, "/a.txt");
    return { content: "hello" };
  });
  t.deliver({
    jsonrpc: "2.0",
    id: 11,
    method: "fs/read_text_file",
    params: { sessionId: "s1", path: "/a.txt" },
  });
  await tick(5);
  assert.deepEqual(t.answered[0].result, { content: "hello" });
});

test("a throwing reverse-request handler answers -32603", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  c.onTerminalCreate(() => {
    throw new Error("no terminal");
  });
  t.deliver({
    jsonrpc: "2.0",
    id: 12,
    method: "terminal/create",
    params: { sessionId: "s1", command: "ls" },
  });
  await tick();
  assert.equal(t.answered[0].error.code, -32603);
  assert.equal(t.answered[0].error.message, "no terminal");
});

test("the terminal handlers route to their own slots", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  c.onTerminalCreate(() => ({ terminalId: "term-1" }));
  c.onTerminalOutput(() => ({ output: "out", truncated: false }));
  c.onTerminalWaitForExit(() => ({ exitCode: 0, signal: null }));
  c.onTerminalKill(() => ({}));
  c.onTerminalRelease(() => ({}));

  t.deliver({ jsonrpc: "2.0", id: 1, method: "terminal/create", params: { command: "ls" } });
  t.deliver({ jsonrpc: "2.0", id: 2, method: "terminal/output", params: { terminalId: "t" } });
  t.deliver({ jsonrpc: "2.0", id: 3, method: "terminal/wait_for_exit", params: { terminalId: "t" } });
  t.deliver({ jsonrpc: "2.0", id: 4, method: "terminal/kill", params: { terminalId: "t" } });
  t.deliver({ jsonrpc: "2.0", id: 5, method: "terminal/release", params: { terminalId: "t" } });
  await tick(5);
  assert.deepEqual(t.answered[0].result, { terminalId: "term-1" });
  assert.deepEqual(t.answered[1].result, { output: "out", truncated: false });
  assert.deepEqual(t.answered[2].result, { exitCode: 0, signal: null });
  assert.deepEqual(t.answered[3].result, {});
  assert.deepEqual(t.answered[4].result, {});
});

test("the elicitation handler answers elicitation/create", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  c.onElicitation((params) => {
    assert.equal(params.mode, "form");
    return { action: "accept", content: { strategy: "balanced" } };
  });
  t.deliver({
    jsonrpc: "2.0",
    id: 21,
    method: "elicitation/create",
    params: { sessionId: "s1", mode: "form", message: "how?" },
  });
  await tick(5);
  assert.deepEqual(t.answered[0].result, {
    action: "accept",
    content: { strategy: "balanced" },
  });
});

test("request ids increase monotonically", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  const p1 = c.initialize();
  const id1 = t.last().id;
  t.respond(id1, { protocolVersion: 1, agentCapabilities: {} });
  await p1;
  const p2 = c.newSession({ cwd: "/repo" });
  const id2 = t.last().id;
  assert.equal(id2, id1 + 1);
  t.respond(id2, { sessionId: "s1" });
  await p2;
});

test("close closes the transport", async () => {
  const t = new FakeTransport();
  const c = makeClient(t);
  await c.close();
  assert.equal(t.closed, true);
});

test("buildClientCapabilities only advertises what was opted into", () => {
  const empty = buildClientCapabilities({});
  assert.deepEqual(empty, {});
  assert.equal(empty.fs, undefined);
  assert.equal(empty.terminal, undefined);

  const full = buildClientCapabilities({
    fs: { readTextFile: true, writeTextFile: true },
    terminal: true,
    authTerminal: true,
    elicitation: { form: true, url: true },
    plan: true,
    notices: true,
    compaction: true,
    subagents: true,
  });
  assert.deepEqual(full.fs, { readTextFile: true, writeTextFile: true });
  assert.equal(full.terminal, true);
  assert.deepEqual(full.auth, { terminal: true });
  assert.deepEqual(full.elicitation, { form: {}, url: {} });
  assert.deepEqual(full.plan, {});
  assert.deepEqual(full.session, { notices: {}, compaction: {} });
  assert.deepEqual(full.subagents, {});
});

test("buildClientCapabilities omits disabled fs flags but keeps the fs object", () => {
  const caps = buildClientCapabilities({ fs: { readTextFile: true } });
  assert.deepEqual(caps.fs, { readTextFile: true });
  assert.equal(caps.fs.writeTextFile, undefined);
});

test("agent capability readers follow the capability-object semantics", () => {
  const caps = {
    sessionCapabilities: {
      resume: {},
      close: {},
      systemPrompt: { mode: { override: {} } },
    },
    mcpCapabilities: { http: true },
  };
  assert.equal(agentSupportsResume(caps), true);
  assert.equal(agentSupportsClose(caps), true);
  assert.equal(agentSupportsSystemPromptOverride(caps), true);
  assert.equal(agentSupportsMcpHttp(caps), true);
  assert.equal(agentSupportsLoadSession(caps), false);
});
