// StreamableHttpTransport — POST flow, SSE GET flow, error responses,
// content negotiation, session header. Exercised at the Request/Response
// level (undici globals on Node 22+) plus one real node:http roundtrip.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { MemoryEventStore, Server, StreamableHttpTransport, tool } from "../dist/esm/index.js";
import { echoSchema, emit } from "./helpers.js";

function makeServer() {
  const s = new Server({ name: "http-test", version: "0.1.0", emitJsonSchema: emit });
  tool(s, "add", echoSchema(), async (input) => String(input.a + input.b));
  return s;
}

const REQ = (method, body, query, headers) =>
  new Request("http://localhost/mcp" + (query ?? ""), {
    method,
    ...(body
      ? { headers: { "content-type": "application/json", ...(headers ?? {}) }, body }
      : headers
        ? { headers }
        : {}),
  });

test("POST initialize -> 200 JSON-RPC response + Mcp-Session-Id", async () => {
  const route = StreamableHttpTransport.route(makeServer());
  const res = await route(
    REQ("POST", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })),
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /application\/json/);
  assert.ok(res.headers.get("mcp-session-id"));
  const body = await res.json();
  assert.equal(body.result.serverInfo.name, "http-test");
});

test("POST tools/call -> wrapped result on the wire", async () => {
  const route = StreamableHttpTransport.route(makeServer());
  const res = await route(
    REQ(
      "POST",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "add", arguments: { a: 1, b: 2 } },
      }),
    ),
  );
  const body = await res.json();
  assert.deepEqual(body.result, { content: [{ type: "text", text: "3" }] });
});

test("POST notification without a session stays stateless -> 202 Accepted, no body", async () => {
  const route = StreamableHttpTransport.route(makeServer());
  const res = await route(
    REQ("POST", JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })),
  );
  assert.equal(res.status, 202);
  assert.equal(await res.text(), "");
  assert.equal(res.headers.get("mcp-session-id"), null);
});

test("initialize session id is stable, validated, and DELETE terminates it", async () => {
  const route = StreamableHttpTransport.route(makeServer());
  const init = await route(
    REQ("POST", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })),
  );
  const sid = init.headers.get("mcp-session-id");
  assert.ok(sid);

  const note = await route(
    REQ(
      "POST",
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      undefined,
      { "mcp-session-id": sid },
    ),
  );
  assert.equal(note.status, 202);
  assert.equal(note.headers.get("mcp-session-id"), sid);

  const stream = await route(REQ("GET", null, "?stream=progress", { "mcp-session-id": sid }));
  assert.equal(stream.status, 200);
  assert.equal(stream.headers.get("mcp-session-id"), sid);
  await stream.body.cancel();

  const bogus = await route(
    REQ("POST", JSON.stringify({ jsonrpc: "2.0", id: 9, method: "ping", params: {} }), undefined, {
      "mcp-session-id": "missing",
    }),
  );
  assert.equal(bogus.status, 404);

  const missingDelete = await route(
    REQ("DELETE", null, undefined, { "mcp-session-id": "missing" }),
  );
  assert.equal(missingDelete.status, 404);
  const del = await route(REQ("DELETE", null, undefined, { "mcp-session-id": sid }));
  assert.equal(del.status, 202);
  const after = await route(
    REQ("POST", JSON.stringify({ jsonrpc: "2.0", id: 10, method: "ping", params: {} }), undefined, {
      "mcp-session-id": sid,
    }),
  );
  assert.equal(after.status, 404);
});

test("POST response-only control message -> 202 Accepted", async () => {
  const route = StreamableHttpTransport.route(makeServer());
  const res = await route(
    REQ("POST", JSON.stringify({ jsonrpc: "2.0", id: "server-req-1", result: {} })),
  );
  assert.equal(res.status, 202);
  assert.equal(await res.text(), "");
});

test("POST malformed JSON -> 400 with -32700 envelope on id null", async () => {
  const route = StreamableHttpTransport.route(makeServer());
  const res = await route(REQ("POST", "{definitely not json"));
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error.code, -32700);
  assert.equal(body.id, null);
});

test("POST array body (batch) -> 400 -32600", async () => {
  const route = StreamableHttpTransport.route(makeServer());
  const res = await route(REQ("POST", '[{"jsonrpc":"2.0","id":1,"method":"ping"}]'));
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error.code, -32600);
});

test("body over maxBodyBytes -> 413", async () => {
  const route = StreamableHttpTransport.route(makeServer(), { maxBodyBytes: 16 });
  const res = await route(REQ("POST", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })));
  assert.equal(res.status, 413);
});

test("bare GET -> SSE response with session header", async () => {
  const route = StreamableHttpTransport.route(makeServer());
  const res = await route(REQ("GET"));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/event-stream/);
  assert.ok(res.headers.get("mcp-session-id"));
  await res.body.cancel();
});

test("legacy GET ?stream=progress remains accepted", async () => {
  const route = StreamableHttpTransport.route(makeServer());
  const res = await route(REQ("GET", null, "?stream=progress"));
  assert.equal(res.status, 200);
  await res.body.cancel();
});

test("Origin validation permits loopback, rejects DNS-rebinding origins, and honors allowlists", async () => {
  const route = StreamableHttpTransport.route(makeServer());
  const post = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: {} });
  const local = await route(REQ("POST", post, "", { origin: "http://localhost:8787" }));
  assert.equal(local.status, 200);
  const evil = await route(REQ("POST", post, "", { origin: "http://localhost.evil.example" }));
  assert.equal(evil.status, 403);
  const ipv6 = await route(REQ("GET", null, "", { origin: "http://[::1]:8787" }));
  assert.equal(ipv6.status, 200);
  await ipv6.body.cancel();

  const explicit = StreamableHttpTransport.route(makeServer(), {
    allowedOrigins: ["https://console.example.com"],
  });
  const allowed = await explicit(REQ("POST", post, "", { origin: "https://console.example.com" }));
  assert.equal(allowed.status, 200);
  const denied = await explicit(REQ("POST", post, "", { origin: "http://localhost" }));
  assert.equal(denied.status, 403);

  const rejectAll = StreamableHttpTransport.route(makeServer(), { allowedOrigins: [] });
  const rejected = await rejectAll(REQ("POST", post, "", { origin: "http://localhost" }));
  assert.equal(rejected.status, 403);
});

test("custom session ids must be visible ASCII", async () => {
  const route = StreamableHttpTransport.route(makeServer(), { sessionId: () => "bad id" });
  const init = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  await assert.rejects(route(REQ("POST", init)), /visible ASCII/);
  await assert.rejects(route(REQ("GET")), /visible ASCII/);
});

test("unsupported MCP-Protocol-Version is rejected; the implemented version is accepted", async () => {
  const route = StreamableHttpTransport.route(makeServer());
  const post = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: {} });
  const bad = await route(REQ("POST", post, "", { "mcp-protocol-version": "1999-01-01" }));
  assert.equal(bad.status, 400);
  const good = await route(REQ("POST", post, "", { "mcp-protocol-version": "2025-06-18" }));
  assert.equal(good.status, 200);
  const badGet = await route(REQ("GET", null, "", { "mcp-protocol-version": "bogus" }));
  assert.equal(badGet.status, 400);
});

test("the modern version header is accepted; a rejected version names the supported ones", async () => {
  const route = StreamableHttpTransport.route(makeServer());
  const post = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover" });
  const ok = await route(REQ("POST", post, "", { "mcp-protocol-version": "2026-07-28" }));
  assert.equal(ok.status, 200);
  const bad = await route(REQ("POST", post, "", { "mcp-protocol-version": "1999-01-01" }));
  const body = await bad.json();
  assert.equal(bad.status, 400);
  assert.equal(body.error.code, -32022);
  assert.deepEqual(body.error.data.supported, ["2026-07-28", "2025-06-18"]);
});

test("GET with allowSseGet: false -> 405", async () => {
  const route = StreamableHttpTransport.route(makeServer(), { allowSseGet: false });
  const res = await route(REQ("GET", null, "?stream=progress"));
  assert.equal(res.status, 405);
});

test("DELETE without a session id -> 400; other methods -> 405 with Allow", async () => {
  const route = StreamableHttpTransport.route(makeServer());
  const del = await route(REQ("DELETE"));
  assert.equal(del.status, 400);
  const put = await route(REQ("PUT", "{}"));
  assert.equal(put.status, 405);
  assert.match(put.headers.get("allow"), /POST/);
});

test("progress events during tools/call reach an open SSE session", async () => {
  const server = makeServer();
  server.tool("slow", echoSchema(), async (_i, ctx) => {
    await ctx.progress(0.5, 1);
    return "done";
  });
  const transport = new StreamableHttpTransport(server);
  const route = StreamableHttpTransport.route(server);
  // Open an SSE session on a second transport (progress fans out through the
  // server-level sink registry, not a single transport instance).
  const sse = await route(REQ("GET", null, "?stream=progress"));
  const reader = sse.body.getReader();
  const call = transport.handleRequest({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "slow", arguments: {}, _meta: { progressToken: "tok-1" } },
  });
  const chunk = await reader.read();
  const text = new TextDecoder().decode(chunk.value);
  assert.match(text, /^data: /);
  const n = JSON.parse(text.slice(5).trim());
  assert.equal(n.method, "notifications/progress");
  assert.equal(n.params.progress, 0.5);
  assert.equal(n.params.total, 1);
  assert.equal(n.params.progressToken, "tok-1");
  const res = await call;
  assert.equal(res.result.content[0].text, "done");
  await reader.cancel();
});

test("pushProgress targets a session id or broadcasts", async () => {
  const transport = new StreamableHttpTransport(makeServer());
  // Bare session objects stand in for open streams.
  const a = { id: "a", push: null, end: null, open: true, frames: [] };
  const b = { id: "b", push: null, end: null, open: true, frames: [] };
  a.push = (f) => a.frames.push(f);
  b.push = (f) => b.frames.push(f);
  transport._sessions.push(a, b);
  await transport.pushProgress(null, {
    jsonrpc: "2.0",
    method: "notifications/progress",
    params: { progress: 1 },
  });
  assert.equal(a.frames.length, 1);
  assert.equal(b.frames.length, 1);
  await transport.pushProgress("a", {
    jsonrpc: "2.0",
    method: "notifications/progress",
    params: { progress: 2 },
  });
  assert.equal(a.frames.length, 2);
  assert.equal(b.frames.length, 1);
});

test("close() ends sessions and stops the fan-out", async () => {
  const server = makeServer();
  const transport = new StreamableHttpTransport(server);
  let ended = false;
  const s = { id: "x", push: () => {}, end: () => (ended = true), open: true };
  transport._sessions.push(s);
  await transport.close();
  assert.equal(ended, true);
  assert.equal(s.open, false);
  assert.equal(transport._sink.open, false);
});

async function initSession(transport) {
  const init = await transport.handle(
    REQ("POST", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })),
  );
  assert.equal(init.status, 200);
  return init.headers.get("mcp-session-id");
}

async function readSseFrame(reader) {
  const step = await reader.read();
  assert.equal(step.done, false);
  return new TextDecoder().decode(step.value);
}

function parseSseFrame(frame) {
  const id = frame.match(/^id: (.+)$/m)?.[1] ?? null;
  const data = frame.match(/^data: (.+)$/m)?.[1] ?? "";
  return { id, message: JSON.parse(data) };
}

test("server-initiated requests stream to the client and correlate its POSTed response", async () => {
  const server = makeServer();
  const transport = new StreamableHttpTransport(server, { eventStore: new MemoryEventStore() });
  const sid = await initSession(transport);
  const stream = await transport.handle(REQ("GET", null, "", { "mcp-session-id": sid }));
  assert.equal(stream.status, 200);
  const reader = stream.body.getReader();

  const pending = server.request(sid, "ping", {}, { timeoutMs: 1000 });
  const frame = parseSseFrame(await readSseFrame(reader));
  assert.ok(frame.id);
  assert.equal(frame.message.method, "ping");
  assert.equal(typeof frame.message.id, "string");

  const answer = await transport.handle(
    REQ(
      "POST",
      JSON.stringify({ jsonrpc: "2.0", id: frame.message.id, result: { pong: true } }),
      "",
      { "mcp-session-id": sid },
    ),
  );
  assert.equal(answer.status, 202);
  assert.deepEqual(await pending, { pong: true });
  await reader.cancel();
});

test("eventStore replays a missed server request after Last-Event-ID and rejects bad resume cursors", async () => {
  const server = makeServer();
  const store = new MemoryEventStore();
  const transport = new StreamableHttpTransport(server, { eventStore: store });
  const sid = await initSession(transport);
  const firstStream = await transport.handle(REQ("GET", null, "", { "mcp-session-id": sid }));
  const firstReader = firstStream.body.getReader();

  const firstPending = server.request(sid, "ping", {}, { timeoutMs: 1000 });
  const first = parseSseFrame(await readSseFrame(firstReader));
  await transport.handle(
    REQ("POST", JSON.stringify({ jsonrpc: "2.0", id: first.message.id, result: {} }), "", {
      "mcp-session-id": sid,
    }),
  );
  await firstPending;
  await firstReader.cancel();

  const secondPending = server.request(sid, "roots/list", {}, { timeoutMs: 1000 });
  // Let the asynchronous store-before-write publish before reconnecting.
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(store._ids.length, 2);

  const bad = await transport.handle(
    REQ("GET", null, "", { "mcp-session-id": sid, "last-event-id": "unknown-event" }),
  );
  assert.equal(bad.status, 400);

  const resumed = await transport.handle(
    REQ("GET", null, "", { "mcp-session-id": sid, "last-event-id": first.id }),
  );
  assert.equal(resumed.status, 200);
  const resumedReader = resumed.body.getReader();
  const replayed = parseSseFrame(await readSseFrame(resumedReader));
  assert.notEqual(replayed.id, first.id);
  assert.equal(replayed.message.method, "roots/list");
  await transport.handle(
    REQ(
      "POST",
      JSON.stringify({ jsonrpc: "2.0", id: replayed.message.id, result: { roots: [] } }),
      "",
      { "mcp-session-id": sid },
    ),
  );
  assert.deepEqual(await secondPending, { roots: [] });
  await resumedReader.cancel();
});

test("event writes stay stream-ordered when store latency varies", async () => {
  const server = makeServer();
  const backing = new MemoryEventStore();
  const store = {
    storeEvent: async (streamId, messageJson) => {
      if (messageJson.includes("first")) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return backing.storeEvent(streamId, messageJson);
    },
    replayEventsAfter: (lastEventId, send) => backing.replayEventsAfter(lastEventId, send),
  };
  const transport = new StreamableHttpTransport(server, { eventStore: store });
  const sid = await initSession(transport);
  const stream = await transport.handle(REQ("GET", null, "", { "mcp-session-id": sid }));
  const reader = stream.body.getReader();

  server._broadcast({
    jsonrpc: "2.0",
    method: "notifications/message",
    params: { text: "first" },
  });
  server._broadcast({
    jsonrpc: "2.0",
    method: "notifications/message",
    params: { text: "second" },
  });

  const first = parseSseFrame(await readSseFrame(reader));
  const second = parseSseFrame(await readSseFrame(reader));
  assert.equal(first.message.params.text, "first");
  assert.equal(second.message.params.text, "second");
  await reader.cancel();
});

test("a failed live write reports undelivered unless the event was stored", async () => {
  const transport = new StreamableHttpTransport(makeServer());
  const sid = await initSession(transport);
  const throwing = {
    id: sid,
    open: true,
    push: () => {
      throw new Error("client disconnected");
    },
    end: null,
  };
  transport._sessions.push(throwing);
  assert.equal(await transport._writeEventForId(sid, "{}"), false);
  assert.equal(transport._sessions.includes(throwing), false);

  const stored = new StreamableHttpTransport(makeServer(), { eventStore: new MemoryEventStore() });
  const storedSid = await initSession(stored);
  const storedThrowing = {
    id: storedSid,
    open: true,
    push: () => {
      throw new Error("client disconnected");
    },
    end: null,
  };
  stored._sessions.push(storedThrowing);
  assert.equal(await stored._writeEventForId(storedSid, "{}"), true);
});

test("a second concurrent standalone SSE stream for the same session is a conflict", async () => {
  const transport = new StreamableHttpTransport(makeServer());
  const sid = await initSession(transport);
  const first = await transport.handle(REQ("GET", null, "", { "mcp-session-id": sid }));
  assert.equal(first.status, 200);
  const second = await transport.handle(REQ("GET", null, "", { "mcp-session-id": sid }));
  assert.equal(second.status, 409);
  await first.body.cancel();
});

test("end-to-end over a real node:http server", async () => {
  const route = StreamableHttpTransport.route(makeServer());
  const srv = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const web = new Request("http://x" + req.url, {
      method: req.method,
      headers: req.headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks),
    });
    const out = await route(web);
    res.statusCode = out.status;
    out.headers.forEach((v, k) => res.setHeader(k, v));
    res.end(Buffer.from(await out.arrayBuffer()));
  });
  await new Promise((r) => srv.listen(0, r));
  const port = srv.address().port;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.deepEqual(body.result, {});
  } finally {
    srv.close();
  }
});
