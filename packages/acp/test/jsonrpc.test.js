// JSON-RPC 2.0 envelope parsing — runs on the tsc build (node --test).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  errorFor,
  errorResponse,
  isNotification,
  notification,
  parseBody,
  parseRequest,
  requestId,
  resultResponse,
} from "../dist/esm/index.js";

test("parseBody accepts a well-formed request", () => {
  const r = parseBody('{"jsonrpc":"2.0","id":1,"method":"ping"}');
  assert.equal(r.jsonrpc, "2.0");
  assert.equal(r.id, 1);
  assert.equal(r.method, "ping");
});

test("parseBody keeps string ids and params", () => {
  const r = parseBody(
    '{"jsonrpc":"2.0","id":"abc-1","method":"session/prompt","params":{"sessionId":"s1"}}',
  );
  assert.equal(r.id, "abc-1");
  assert.deepEqual(r.params, { sessionId: "s1" });
});

test("notification: no id", () => {
  const r = parseBody('{"jsonrpc":"2.0","method":"session/cancel"}');
  assert.equal(isNotification(r), true);
  assert.equal(requestId(r), null);
});

test("id: null is treated as a notification", () => {
  const r = parseBody('{"jsonrpc":"2.0","id":null,"method":"session/cancel"}');
  assert.equal(isNotification(r), true);
});

test("parseBody rejects malformed JSON with -32700", () => {
  try {
    parseBody("{not json");
    assert.fail("should throw");
  } catch (e) {
    assert.equal(e.code, -32700);
  }
});

test("parseRequest rejects non-2.0, missing method, bad id, non-object params", () => {
  const bad = [
    '{"jsonrpc":"1.0","id":1,"method":"ping"}',
    '{"jsonrpc":"2.0","id":1}',
    '{"jsonrpc":"2.0","id":1,"method":""}',
    '{"jsonrpc":"2.0","id":1,"method":42}',
    '{"jsonrpc":"2.0","id":true,"method":"ping"}',
    '{"jsonrpc":"2.0","id":[1],"method":"ping"}',
    '{"jsonrpc":"2.0","id":1,"method":"ping","params":[1,2]}',
    '{"jsonrpc":"2.0","id":1,"method":"ping","params":5}',
  ];
  for (const raw of bad) {
    assert.throws(
      () => parseBody(raw),
      (e) => e.code === -32600 || e.code === -32602,
      `expected a protocol error for ${raw}`,
    );
  }
});

test("parseRequest rejects a non-object envelope", () => {
  assert.throws(() => parseRequest(42), (e) => e.code === -32600);
  assert.throws(() => parseRequest([1, 2]), (e) => e.code === -32600);
  assert.throws(() => parseRequest(null), (e) => e.code === -32600);
});

test("resultResponse carries the result verbatim", () => {
  assert.deepEqual(resultResponse(7, { ok: true }), {
    jsonrpc: "2.0",
    id: 7,
    result: { ok: true },
  });
});

test("resultResponse maps undefined to null", () => {
  assert.deepEqual(resultResponse(7, undefined), { jsonrpc: "2.0", id: 7, result: null });
});

test("errorResponse carries code, message and optional data", () => {
  const r = errorResponse(3, -32601, "nope");
  assert.equal(r.jsonrpc, "2.0");
  assert.equal(r.id, 3);
  assert.deepEqual(r.error, { code: -32601, message: "nope" });
  const withData = errorResponse(3, -32002, "gone", { sessionId: "s1" });
  assert.deepEqual(withData.error, { code: -32002, message: "gone", data: { sessionId: "s1" } });
});

test("errorFor maps a JsonRpcError to its code", () => {
  try {
    parseBody("{bad");
  } catch (e) {
    const r = errorFor(null, e);
    assert.equal(r.error.code, -32700);
  }
});

test("errorFor maps an arbitrary error to -32603", () => {
  const r = errorFor(null, new Error("boom"));
  assert.equal(r.error.code, -32603);
  assert.equal(r.error.message, "boom");
});

test("notification builds a request without an id", () => {
  const n = notification("session/cancel", { sessionId: "s1" });
  assert.equal(n.jsonrpc, "2.0");
  assert.equal(n.method, "session/cancel");
  assert.equal(n.id, undefined);
  assert.deepEqual(n.params, { sessionId: "s1" });
});
