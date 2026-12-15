// node --test suite for @chttp/mcp/client (tsc build output).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  MemoryEventStore,
  Server,
  StreamableHttpTransport,
  progressNotification,
} from "../dist/esm/index.js";
import {
  Client,
  ClientToolError,
  ClientValidationError,
  ClientTransport,
  FetchClientTransport,
  HttpClientTransport,
  StdioClientTransport,
  SseDecoder,
  decodeSseEvents,
  dechunk,
  ChunkedDecoder,
  parseHttpResponse,
  parseHttpTarget,
  toolDef,
  resourceDef,
  promptDef,
  JsonRpcError,
} from "../dist/esm/client/index.js";
import { echoSchema, objectSchema, emit } from "./helpers.js";

// In-memory transport: captures requests, answers from a queue.
class MemTransport extends ClientTransport {
  sent = [];
  queue = [];
  eventsOpened = 0;
  responses = [];
  push(res) {
    this.queue.push(res);
  }
  request(req) {
    this.sent.push(req);
    const r = this.queue.shift() ?? { jsonrpc: "2.0", id: req.id ?? 0, result: {} };
    return Promise.resolve({ ...r, id: req.id ?? r.id });
  }
  respond(res) {
    this.responses.push(res);
    return Promise.resolve();
  }
  openEvents() {
    this.eventsOpened += 1;
    return Promise.resolve();
  }
}

const initResult = {
  protocolVersion: "2025-06-18",
  capabilities: { tools: {}, resources: {}, prompts: {} },
  serverInfo: { name: "mem", version: "1.0" },
};

test("connect performs initialize + notifications/initialized", async () => {
  const t = new MemTransport();
  t.push({ jsonrpc: "2.0", id: 1, result: initResult });
  const c = new Client({ name: "t", version: "0", transport: t });
  const init = await c.connect();
  assert.equal(init.serverInfo.name, "mem");
  assert.equal(t.sent[0].method, "initialize");
  assert.equal(t.sent[1].method, "notifications/initialized");
  assert.equal(t.eventsOpened, 0);
  await c[Symbol.asyncDispose]();
});

test("call() validates args and result through the def's schemas", async () => {
  const t = new MemTransport();
  t.push({ jsonrpc: "2.0", id: 1, result: initResult });
  const c = new Client({ name: "t", version: "0", transport: t });
  await c.connect();

  const sum = toolDef("sum", objectSchema(["a"]), objectSchema(["total"]));
  t.push({ jsonrpc: "2.0", id: 2, result: { content: [], structuredContent: { total: 3 } } });
  const out = await c.call(sum, { a: 1 });
  assert.equal(out.total, 3);
  const params = t.sent[2].params;
  assert.equal(params.name, "sum");

  await assert.rejects(c.call(sum, {}), ClientValidationError);

  t.push({ jsonrpc: "2.0", id: 4, result: { content: [], structuredContent: {} } });
  await assert.rejects(c.call(sum, { a: 1 }), ClientValidationError);
});

test("callTool returns content/structuredContent/isError", async () => {
  const t = new MemTransport();
  t.push({ jsonrpc: "2.0", id: 1, result: initResult });
  const c = new Client({ name: "t", version: "0", transport: t });
  await c.connect();
  t.push({
    jsonrpc: "2.0",
    id: 2,
    result: { content: [{ type: "text", text: "hi" }], isError: true },
  });
  const res = await c.callTool("x", {});
  assert.equal(res.content[0].text, "hi");
  assert.equal(res.isError, true);
});

test("callToolRaw preserves extension fields and callTool preserves _meta", async () => {
  const t = new MemTransport();
  t.push({ jsonrpc: "2.0", id: 1, result: initResult });
  const c = new Client({ name: "t", version: "0", transport: t });
  await c.connect();
  const wireResult = {
    content: [],
    _meta: { trace: "abc" },
    "x-acp-extension": { relay: true },
  };
  t.push({ jsonrpc: "2.0", id: 2, result: wireResult });
  assert.deepEqual(await c.callToolRaw("x", {}), wireResult);
  t.push({ jsonrpc: "2.0", id: 3, result: wireResult });
  const normalized = await c.callTool("x", {});
  assert.deepEqual(normalized._meta, { trace: "abc" });
  assert.equal(normalized["x-acp-extension"], undefined);
});

test("JSON-RPC errors pass through as JsonRpcError", async () => {
  const t = new MemTransport();
  t.push({ jsonrpc: "2.0", id: 1, result: initResult });
  const c = new Client({ name: "t", version: "0", transport: t });
  await c.connect();
  t.push({ jsonrpc: "2.0", id: 2, error: { code: -32601, message: "no such tool" } });
  await assert.rejects(
    c.callTool("missing", {}),
    (e) => e instanceof JsonRpcError && e.code === -32601,
  );
});

test("listTools/listResources/listPrompts map result arrays", async () => {
  const t = new MemTransport();
  t.push({ jsonrpc: "2.0", id: 1, result: initResult });
  const c = new Client({ name: "t", version: "0", transport: t });
  await c.connect();
  t.push({
    jsonrpc: "2.0",
    id: 2,
    result: { tools: [{ name: "a", inputSchema: { type: "object" } }] },
  });
  assert.deepEqual(
    (await c.listTools()).map((x) => x.name),
    ["a"],
  );
  t.push({ jsonrpc: "2.0", id: 3, result: { resources: [{ uri: "u://1" }] } });
  assert.equal((await c.listResources())[0].uri, "u://1");
  t.push({ jsonrpc: "2.0", id: 4, result: { prompts: [{ name: "p", arguments: [] }] } });
  assert.equal((await c.listPrompts())[0].name, "p");
});

test("unhandled server ping gets a result; unknown methods get Method not found", async () => {
  const t = new MemTransport();
  await t._answerServerRequest({ jsonrpc: "2.0", id: "p", method: "ping" }, 1000);
  assert.deepEqual(t.responses[0], { jsonrpc: "2.0", id: "p", result: {} });
  await t._answerServerRequest({ jsonrpc: "2.0", id: "x", method: "custom/unknown" }, 1000);
  assert.equal(t.responses[1].error.code, -32601);
});

test("notification + progress handlers route, openEvents runs when subscribed", async () => {
  const t = new MemTransport();
  t.push({ jsonrpc: "2.0", id: 1, result: initResult });
  const c = new Client({ name: "t", version: "0", transport: t });
  const seen = [];
  const prog = [];
  c.onNotification((n) => seen.push(n.method));
  c.onProgress((n) => prog.push(n));
  await c.connect();
  assert.equal(t.eventsOpened, 1);
  t.emitNote({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } });
  t.emitNote({ jsonrpc: "2.0", method: "notifications/message", params: {} });
  assert.equal(prog.length, 1);
  assert.deepEqual(seen, ["notifications/message"]);
  await c.close();
});

test("resource/prompt defs validate output through def.output", async () => {
  const t = new MemTransport();
  t.push({ jsonrpc: "2.0", id: 1, result: initResult });
  const c = new Client({ name: "t", version: "0", transport: t });
  await c.connect();
  const rd = resourceDef("mcp://r", echoSchema());
  t.push({ jsonrpc: "2.0", id: 2, result: { contents: [{ uri: "mcp://r", data: 1 }] } });
  const contents = await c.readResource(rd);
  assert.equal(contents[0].data, 1);
  const badRd = resourceDef("mcp://r", {
    "~standard": {
      version: 1,
      vendor: "t",
      validate: (v) => (Array.isArray(v) ? { issues: [{ message: "want object" }] } : { value: v }),
    },
  });
  t.push({ jsonrpc: "2.0", id: 3, result: { contents: [] } });
  await assert.rejects(c.readResource(badRd), ClientValidationError);
  const pd = promptDef("g", [], objectSchema(["messages"]));
  t.push({ jsonrpc: "2.0", id: 4, result: { messages: [{ role: "user", content: {} }] } });
  const pr = await c.getPrompt(pd, {});
  assert.equal(pr.messages[0].role, "user");
});

test("tool isError surfaces ClientToolError from call()", async () => {
  const t = new MemTransport();
  t.push({ jsonrpc: "2.0", id: 1, result: initResult });
  const c = new Client({ name: "t", version: "0", transport: t });
  await c.connect();
  t.push({
    jsonrpc: "2.0",
    id: 2,
    result: { content: [{ type: "text", text: "tool blew up" }], isError: true },
  });
  await assert.rejects(
    c.call(toolDef("boom", echoSchema(), echoSchema()), {}),
    (e) => e instanceof ClientToolError && e.message.includes("tool blew up"),
  );
});

// ---------- pure helpers ----------

test("SseDecoder parses frames incrementally", () => {
  const d = new SseDecoder();
  const ev = d.feed("data: a\ndata: b\n\n: comment\nevent: e\nid: 9\ndata: x\n\n");
  assert.equal(ev.length, 2);
  assert.equal(ev[0].data, "a\nb");
  assert.equal(ev[1].event, "e");
  assert.equal(ev[1].id, "9");
  assert.equal(d.retryMs(), null);
  assert.equal(d.feed("retry: 25\n\n").length, 0);
  assert.equal(d.retryMs(), 25);
  assert.equal(decodeSseEvents("data: z\n\n").length, 1);
});

test("parseHttpResponse reads status/headers/body + dechunk", () => {
  const raw = new TextEncoder().encode(
    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nx-a: b\r\n\r\n{}",
  );
  const res = parseHttpResponse(raw);
  assert.equal(res.status, 200);
  assert.equal(res.headers["content-type"], "application/json");
  assert.equal(res.body, "{}");
  const chunked = parseHttpResponse(
    new TextEncoder().encode(
      "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n4\r\nabcd\r\n0\r\n\r\n",
    ),
  );
  assert.equal(chunked.body, "abcd");
  assert.equal(
    new TextDecoder().decode(dechunk(new TextEncoder().encode("2\r\nhi\r\n0\r\n\r\n"))),
    "hi",
  );
  const incremental = new ChunkedDecoder();
  assert.equal(incremental.feed(new TextEncoder().encode("5\r\nhe")).length, 0);
  const parts = incremental.feed(new TextEncoder().encode("llo\r\n0\r\n\r\n"));
  assert.equal(new TextDecoder().decode(parts[0]), "hello");
  assert.equal(incremental.done(), true);
});

test("parseHttpTarget splits url into host/port/path/tls", () => {
  const t = parseHttpTarget("http://example.com:8080/mcp?x=1");
  assert.deepEqual([t.host, t.port, t.path, t.tls], ["example.com", 8080, "/mcp?x=1", false]);
  assert.equal(parseHttpTarget("https://e.com/").port, 443);
  assert.throws(() => parseHttpTarget("ftp://e.com/"));
});

// ---------- real transports against a real MCP server ----------

async function withHttpServer(server, fn) {
  const srv = createServer(async (req, res) => {
    if (req.method === "DELETE") {
      res.writeHead(202);
      res.end();
      return;
    }
    if (req.method === "GET") {
      const body = ["data: " + JSON.stringify(progressNotification("t", 1, 2, null)), "", ""].join(
        "\n",
      );
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "transfer-encoding": "chunked",
      });
      res.write(body.slice(0, 9));
      setTimeout(() => {
        res.end(body.slice(9));
      }, 10);
      return;
    }
    let buf = "";
    req.on("data", (c) => (buf += c));
    req.on("end", async () => {
      const parsed = JSON.parse(buf);
      const out = await server.handleRequest(parsed);
      if (out === null) {
        res.writeHead(202);
        res.end();
        return;
      }
      res.writeHead(200, {
        "content-type": "application/json",
        "mcp-session-id": "sid-9",
      });
      res.end(JSON.stringify(out));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}/mcp`;
  try {
    await fn(url);
  } finally {
    srv.close();
  }
}

function echoServer() {
  const s = new Server({ name: "http-e2e", version: "1", emitJsonSchema: emit });
  s.tool("echo", echoSchema(), async (input) => ({ echoed: input }));
  s.resource("mcp://hi", async (uri) => ({
    contents: [{ uri, mimeType: "text/plain", text: "hi" }],
  }));
  return s;
}

for (const [label, make] of [
  ["fetch", (url) => new FetchClientTransport({ url })],
  ["net/tls http", (url) => new HttpClientTransport({ url })],
]) {
  test(`e2e over ${label}: initialize, call, resource, progress stream`, async () => {
    await withHttpServer(echoServer(), async (url) => {
      const tr = make(url);
      const c = new Client({ name: "e2e", version: "0", transport: tr });
      let progress = 0;
      c.onProgress(() => progress++);
      const init = await c.connect();
      assert.equal(init.serverInfo.name, "http-e2e");
      assert.equal(tr.sessionId(), "sid-9");
      const out = await c.callTool("echo", { n: 5 });
      assert.deepEqual(out.structuredContent, { echoed: { n: 5 } });
      const contents = await c.readResource("mcp://hi");
      assert.equal(contents[0].text, "hi");
      // connect() already opened the events stream because the progress
      // handler was registered first.
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(progress, 1);
      await c.close();
    });
  });
}

async function withInteractiveReverseServer(fn) {
  const seen = [];
  let pending = null;
  const sse = (msg) => "data: " + JSON.stringify(msg) + "\n\n";
  const srv = createServer((req, res) => {
    if (req.method === "DELETE") {
      seen.push({
        method: "DELETE",
        proto: req.headers["mcp-protocol-version"],
        sid: req.headers["mcp-session-id"],
      });
      res.writeHead(202);
      res.end();
      return;
    }
    if (req.method === "GET") {
      // This fixture exercises reverse delivery on POST response streams and
      // deliberately does not implement the optional standalone GET stream.
      res.writeHead(405);
      res.end();
      return;
    }
    let buf = "";
    req.on("data", (c) => (buf += c));
    req.on("end", () => {
      const msg = JSON.parse(buf);
      seen.push({
        method: req.method,
        rpc: msg.method,
        id: msg.id,
        proto: req.headers["mcp-protocol-version"],
        sid: req.headers["mcp-session-id"],
      });
      if (msg.method === "initialize") {
        res.writeHead(200, {
          "content-type": "application/json",
          "mcp-session-id": "sess-reverse",
        });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: initResult }));
        return;
      }
      if (msg.method === "notifications/initialized") {
        res.writeHead(202);
        res.end();
        return;
      }
      if (msg.method === "tools/call") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        res.write(sse({ jsonrpc: "2.0", id: "srv-reverse-1", method: "ping", params: {} }));
        pending = { res, id: msg.id };
        return;
      }
      if (msg.id === "srv-reverse-1" && msg.result !== undefined) {
        res.writeHead(202);
        res.end();
        if (pending !== null) {
          pending.res.write(
            sse({
              jsonrpc: "2.0",
              id: pending.id,
              result: { content: [{ type: "text", text: "reverse-ok" }] },
            }),
          );
          pending.res.end();
          pending = null;
        }
        return;
      }
      res.writeHead(400);
      res.end();
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}/mcp`;
  try {
    await fn(url, seen);
  } finally {
    srv.close();
  }
}

async function withExpiringSessionServer(fn) {
  const seen = [];
  let initializeCount = 0;
  const srv = createServer((req, res) => {
    if (req.method === "DELETE") {
      res.writeHead(202);
      res.end();
      return;
    }
    let buf = "";
    req.on("data", (c) => (buf += c));
    req.on("end", () => {
      const msg = JSON.parse(buf);
      const sid = req.headers["mcp-session-id"];
      seen.push({ rpc: msg.method, id: msg.id, sid });
      if (msg.method === "initialize") {
        initializeCount += 1;
        res.writeHead(200, {
          "content-type": "application/json",
          "mcp-session-id": "sid-" + initializeCount,
        });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: initResult }));
        return;
      }
      if (msg.method === "notifications/initialized") {
        res.writeHead(202);
        res.end();
        return;
      }
      if (msg.method === "tools/call" && sid === "sid-1") {
        res.writeHead(404);
        res.end();
        return;
      }
      if (msg.method === "tools/call" && sid === "sid-2") {
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "sid-2" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { content: [{ type: "text", text: "recovered" }] },
          }),
        );
        return;
      }
      res.writeHead(400);
      res.end();
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}/mcp`;
  try {
    await fn(url, seen);
  } finally {
    srv.close();
  }
}

for (const [label, make] of [
  ["fetch", (url) => new FetchClientTransport({ url })],
  ["net/tls http", (url) => new HttpClientTransport({ url })],
]) {
  test(`HTTP 404 starts a new session and retries once over ${label}`, async () => {
    await withExpiringSessionServer(async (url, seen) => {
      const tr = make(url);
      const c = new Client({ name: "recover-e2e", version: "0", transport: tr });
      await c.connect();
      const out = await c.callTool("x", {});
      assert.equal(out.content[0].text, "recovered");
      await c.close();
      assert.equal(seen.filter((x) => x.rpc === "initialize").length, 2);
      assert.equal(seen.filter((x) => x.rpc === "tools/call").length, 2);
      assert.equal(seen.filter((x) => x.rpc === "tools/call")[1].sid, "sid-2");
    });
  });
}

for (const [label, make] of [
  ["fetch", (url) => new FetchClientTransport({ url })],
  ["net/tls http", (url) => new HttpClientTransport({ url })],
]) {
  test(`interactive server-initiated requests over ${label}`, async () => {
    await withInteractiveReverseServer(async (url, seen) => {
      const tr = make(url);
      const c = new Client({ name: "reverse-e2e", version: "0", transport: tr });
      c.onServerRequest(async (req) => {
        assert.equal(req.method, "ping");
        return { jsonrpc: "2.0", id: req.id, result: {} };
      });
      await c.connect();
      const out = await c.callTool("needs-client", {});
      assert.equal(out.content[0].text, "reverse-ok");
      await c.close();
      const toolPost = seen.find((x) => x.rpc === "tools/call");
      const reversePost = seen.find((x) => x.id === "srv-reverse-1" && !x.rpc);
      const deletePost = seen.find((x) => x.method === "DELETE");
      assert.equal(toolPost.proto, "2025-06-18");
      assert.equal(toolPost.sid, "sess-reverse");
      assert.equal(reversePost.proto, "2025-06-18");
      assert.equal(reversePost.sid, "sess-reverse");
      assert.equal(deletePost.proto, "2025-06-18");
      assert.equal(deletePost.sid, "sess-reverse");
    });
  });
}

async function waitUntil(check, timeoutMs) {
  const start = Date.now();
  for (;;) {
    if (check()) {
      return;
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error("timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function withStreamingMcpServer(transport, fn) {
  const gets = [];
  const posts = [];
  const srv = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    if (req.method === "GET") {
      gets.push({ lastEventId: req.headers["last-event-id"] ?? null });
    }
    if (req.method === "POST") {
      try {
        const msg = JSON.parse(Buffer.concat(chunks).toString());
        posts.push({ rpc: msg.method, id: msg.id });
      } catch {
        posts.push({ rpc: null, id: null });
      }
    }
    const web = new Request("http://x" + req.url, {
      method: req.method,
      headers: req.headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks),
    });
    const out = await transport.handle(web);
    res.statusCode = out.status;
    out.headers.forEach((v, k) => res.setHeader(k, v));
    // SSE clients (correctly) wait for response headers; without an explicit
    // flush node:http holds them until the first event byte.
    res.flushHeaders();
    if (!out.body) {
      res.end();
      return;
    }
    const reader = out.body.getReader();
    try {
      for (;;) {
        const step = await reader.read();
        if (step.done) {
          break;
        }
        res.write(Buffer.from(step.value));
      }
    } catch {
      // Client disconnects end the pump; response teardown is best-effort.
    }
    res.end();
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}/mcp`;
  try {
    await fn(url, gets, posts);
  } finally {
    srv.close();
  }
}

for (const [label, make] of [
  ["fetch", (url) => new FetchClientTransport({ url, resumeEvents: true, reconnectDelayMs: 10 })],
  [
    "net/tls http",
    (url) => new HttpClientTransport({ url, resumeEvents: true, reconnectDelayMs: 10 }),
  ],
]) {
  test(`server reverse requests survive standalone SSE reconnect over ${label}`, async () => {
    const server = new Server({ name: "resume-e2e", version: "1", emitJsonSchema: emit });
    const store = new MemoryEventStore();
    const transport = new StreamableHttpTransport(server, {
      eventStore: store,
      retryIntervalMs: 20,
    });
    await withStreamingMcpServer(transport, async (url, gets) => {
      const tr = make(url);
      const c = new Client({ name: "resume-c", version: "0", transport: tr });
      c.onServerRequest(async (n) => {
        if (n.method === "roots/list") {
          return { jsonrpc: "2.0", id: n.id, result: { roots: [] } };
        }
        return { jsonrpc: "2.0", id: n.id, result: {} };
      });
      await c.connect();
      await waitUntil(() => tr._serverRetryMs === 20, 500);
      const sid = tr.sessionId();
      assert.equal(typeof sid, "string");
      assert.deepEqual(await server.request(sid, "ping", {}, { timeoutMs: 1000 }), {});
      assert.equal(store._ids.length, 1);
      const firstEventId = store._ids[0];

      transport._sessions[0].end();
      await waitUntil(() => transport._sessions.length === 1, 500);
      assert.equal(gets.length >= 2, true);
      assert.equal(gets[1].lastEventId, firstEventId);

      assert.deepEqual(await server.request(sid, "roots/list", {}, { timeoutMs: 1000 }), {
        roots: [],
      });
      await c.close();
    });
  });

  test(`an expired standalone SSE session starts a new initialize session over ${label}`, async () => {
    const server = new Server({ name: "srv", version: "1" });
    const transport = new StreamableHttpTransport(server, {
      eventStore: new MemoryEventStore(),
      retryIntervalMs: 20,
    });
    await withStreamingMcpServer(transport, async (url, gets, posts) => {
      const tr = make(url);
      const c = new Client({ name: "expire-c", version: "0", transport: tr });
      c.onServerRequest(async (n) => ({ jsonrpc: "2.0", id: n.id, result: {} }));
      await c.connect();
      const firstSid = tr.sessionId();
      assert.equal(typeof firstSid, "string");

      transport._dropHttpSession(firstSid);
      await waitUntil(() => {
        const initializes = posts.filter((p) => p.rpc === "initialize");
        return initializes.length === 2 && tr.sessionId() !== firstSid;
      }, 1000);
      await waitUntil(() => gets.length >= 3, 1000);
      assert.equal(tr.sessionId() !== null, true);
      await c.close();
    });
  });
}

test("fetch events stream network failure clears the in-flight state", async () => {
  const probe = createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const tr = new FetchClientTransport({
    url: `http://127.0.0.1:${port}/mcp`,
    resumeEvents: true,
    reconnectDelayMs: 10,
  });
  tr._eventsWanted = true;
  await assert.rejects(tr._openEvents(200));
  assert.equal(tr._abortFn, null);
});

for (const [label, make] of [
  ["fetch", (url) => new FetchClientTransport({ url })],
  ["net/tls http", (url) => new HttpClientTransport({ url })],
]) {
  test(`a rejected resume cursor is dropped before the next reconnect over ${label}`, async () => {
    const srv = createServer((req, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    try {
      const tr = make(`http://127.0.0.1:${srv.address().port}/mcp`);
      tr._lastEventId = "stale-cursor";
      await assert.rejects(tr._openEvents(1000));
      assert.equal(tr._lastEventId, null);
    } finally {
      srv.close();
    }
  });
}

test("stdio transport answers server-initiated requests", async () => {
  const script = `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
rl.on("line", (l) => {
  const req = JSON.parse(l);
  if (req.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: {
      protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "stdio-rev", version: "1" } } }) + "\\n");
  } else if (req.method === "tools/call") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: "srv-1", method: "ping", params: {} }) + "\\n");
  } else if (req.id === "srv-1") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 2, result: {
      content: [{ type: "text", text: "stdio-reverse-ok" }] } }) + "\\n");
  }
});`;
  const tr = new StdioClientTransport({
    command: process.execPath,
    args: ["--input-type=module", "-e", script],
  });
  const c = new Client({ name: "stdio-rev-c", version: "0", transport: tr });
  c.onServerRequest(async (req) => ({ jsonrpc: "2.0", id: req.id, result: {} }));
  try {
    await c.connect();
    const out = await c.callTool("x", {});
    assert.equal(out.content[0].text, "stdio-reverse-ok");
  } finally {
    await c.close();
  }
});

test("stdio transport round-trips through a spawned node server", async () => {
  const script = `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
rl.on("line", (l) => {
  const req = JSON.parse(l);
  if (req.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      serverInfo: { name: "stdio-srv", version: "1" } } }) + "\\n");
  } else if (req.method === "tools/call") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: {
      content: [{ type: "text", text: "ok" }], structuredContent: { pong: req.params.arguments.x } } }) + "\\n");
  } else {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: {} }) + "\\n");
  }
});`;
  const tr = new StdioClientTransport({
    command: process.execPath,
    args: ["--input-type=module", "-e", script],
  });
  const c = new Client({ name: "stdio-c", version: "0", transport: tr });
  try {
    const init = await c.connect();
    assert.equal(init.serverInfo.name, "stdio-srv");
    const out = await c.callTool("p", { x: 42 });
    assert.deepEqual(out.structuredContent, { pong: 42 });
  } finally {
    await c.close();
  }
});

test("stdio request timeout rejects pending calls", async () => {
  const tr = new StdioClientTransport({
    command: process.execPath,
    args: ["-e", "setInterval(()=>{},1e9)"],
    timeoutMs: 200,
  });
  const c = new Client({ name: "t", version: "0", transport: tr, timeoutMs: 200 });
  await assert.rejects(c.connect(), /timed out|timeout/i);
  await c.close();
});

test("stdio transport [Symbol.asyncDispose] kills the spawned child", async () => {
  const tr = new StdioClientTransport({
    command: process.execPath,
    args: ["-e", "setInterval(()=>{},1e9); process.stdout.write('ready\\n');"],
  });
  // Spawn and wait until the child is up before disposing.
  await tr.request({ jsonrpc: "2.0", id: 1, method: "x" }, 5000).catch(() => {});
  const proc = tr._proc;
  assert.ok(proc, "child process spawned");
  assert.equal(proc.killed, false);
  const exited = new Promise((resolve) => proc.on("exit", resolve));
  await tr[Symbol.asyncDispose]();
  await exited;
  assert.equal(tr._proc, null);
});

test("await using disposes the stdio transport", async () => {
  let tr;
  {
    await using _t = new StdioClientTransport({
      command: process.execPath,
      args: ["-e", "setInterval(()=>{},1e9)"],
    });
    tr = _t;
    await tr.request({ jsonrpc: "2.0", id: 1, method: "x" }, 5000).catch(() => {});
  }
  assert.equal(tr._proc, null);
});
