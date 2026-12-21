// MCP 2026-07-28 (modern, stateless) behavior, served alongside the legacy
// 2025-06-18 initialize handshake (dual-era).
// Reference: https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Server,
  tool,
  MODERN_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "../dist/esm/index.js";
import { echoSchema, emit, rpc } from "./helpers.js";

const V = "io.modelcontextprotocol/protocolVersion";
const modern = (method, params = {}, id = 1) =>
  rpc(method, { ...params, _meta: { [V]: "2026-07-28" } }, id);

function server() {
  const s = new Server({
    name: "ex",
    version: "1.2.3",
    instructions: "be nice",
    emitJsonSchema: emit,
  });
  tool(s, "echo", echoSchema(), async () => "hi", { description: "d" });
  return s;
}

test("exports the version constants", () => {
  assert.equal(MODERN_PROTOCOL_VERSION, "2026-07-28");
  assert.deepEqual(SUPPORTED_PROTOCOL_VERSIONS, ["2026-07-28", "2025-06-18"]);
});

test("server/discover works with and without per-request meta", async () => {
  for (const req of [rpc("server/discover", {}, 1), modern("server/discover")]) {
    const res = await server().handleRequest(req);
    assert.deepEqual(res.result.supportedVersions, ["2026-07-28", "2025-06-18"]);
    assert.deepEqual(res.result.capabilities.tools, {});
    assert.equal(res.result.instructions, "be nice");
    assert.equal(res.result.resultType, "complete");
    assert.equal(typeof res.result.ttlMs, "number");
    assert.equal(res.result.cacheScope, "private");
    assert.deepEqual(res.result._meta["io.modelcontextprotocol/serverInfo"], {
      name: "ex",
      version: "1.2.3",
    });
  }
});

test("modern tools/list carries resultType, cache fields and server info", async () => {
  const res = await server().handleRequest(modern("tools/list"));
  assert.equal(res.result.tools[0].name, "echo");
  assert.equal(res.result.resultType, "complete");
  assert.equal(res.result.ttlMs, 0);
  assert.equal(res.result.cacheScope, "private");
  assert.equal(res.result._meta["io.modelcontextprotocol/serverInfo"].name, "ex");
});

test("modern tools/call result has resultType complete", async () => {
  const res = await server().handleRequest(modern("tools/call", { name: "echo", arguments: {} }));
  assert.equal(res.result.resultType, "complete");
  assert.deepEqual(res.result.content, [{ type: "text", text: "hi" }]);
});

test("legacy requests are unchanged (no resultType, no cache fields)", async () => {
  const res = await server().handleRequest(rpc("tools/list", {}, 1));
  assert.equal(res.result.resultType, undefined);
  assert.equal(res.result.ttlMs, undefined);
});

test("unsupported per-request version returns -32022 with supported list", async () => {
  const res = await server().handleRequest(rpc("tools/list", { _meta: { [V]: "2099-01-01" } }, 7));
  assert.equal(res.error.code, -32022);
  assert.deepEqual(res.error.data.supported, ["2026-07-28", "2025-06-18"]);
  assert.equal(res.id, 7);
});

test("modern mode drops initialize, ping and logging/setLevel", async () => {
  for (const m of ["initialize", "ping", "logging/setLevel"]) {
    const res = await server().handleRequest(modern(m, { level: "info" }));
    assert.equal(res.error.code, -32601, m);
  }
});

test("legacy ping and initialize still work", async () => {
  const s = server();
  assert.deepEqual((await s.handleRequest(rpc("ping", {}, 1))).result, {});
  const init = await s.handleRequest(rpc("initialize", { protocolVersion: "2025-06-18" }, 2));
  assert.equal(init.result.protocolVersion, "2025-06-18");
});

test("cacheTtlMs and cacheScope options flow into list results", async () => {
  const s = new Server({
    name: "ex",
    version: "1",
    emitJsonSchema: emit,
    cacheTtlMs: 5000,
    cacheScope: "public",
  });
  tool(s, "echo", echoSchema(), async () => "hi");
  const res = await s.handleRequest(modern("tools/list"));
  assert.equal(res.result.ttlMs, 5000);
  assert.equal(res.result.cacheScope, "public");
});

const pinned = (spec) => {
  const s = new Server({ name: "ex", version: "1", emitJsonSchema: emit, spec });
  tool(s, "echo", echoSchema(), async () => "hi");
  return s;
};

test("spec: '2025-06-18' serves legacy only and rejects modern requests", async () => {
  const s = pinned("2025-06-18");
  const ok = await s.handleRequest(rpc("initialize", {}, 1));
  assert.equal(ok.result.protocolVersion, "2025-06-18");
  const res = await s.handleRequest(modern("tools/list"));
  assert.equal(res.error.code, -32022);
  assert.deepEqual(res.error.data.supported, ["2025-06-18"]);
});

test("spec: '2026-07-28' serves modern only and rejects untagged requests", async () => {
  const s = pinned("2026-07-28");
  const ok = await s.handleRequest(modern("tools/list"));
  assert.equal(ok.result.resultType, "complete");
  const disc = await s.handleRequest(rpc("server/discover", {}, 2));
  assert.deepEqual(disc.result.supportedVersions, ["2026-07-28"]);
  const legacy = await s.handleRequest(rpc("initialize", {}, 1));
  assert.equal(legacy.error.code, -32022);
});

test("spec accepts a list and rejects an empty one", () => {
  const s = pinned(["2025-06-18", "2026-07-28"]);
  assert.ok(s);
  assert.throws(() => pinned([]), /no supported revision/);
});
