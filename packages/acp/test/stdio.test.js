// StdioTransport — newline-delimited JSON-RPC over a real child process.
// Runs on the tsc build (node --test).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpClient, StdioTransport } from "../dist/esm/index.js";

// Writes a tiny agent script that answers initialize / session/new /
// session/prompt and emits a session/update notification.
function writeAgent(dir, name, body) {
  const file = join(dir, name);
  writeFileSync(file, body);
  return file;
}

const AGENT_SOURCE = `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true },
      agentInfo: { name: "stub-agent", version: "0.0.1" },
    }});
  } else if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess_stub" }});
  } else if (msg.method === "session/prompt") {
    send({ jsonrpc: "2.0", method: "session/update", params: {
      sessionId: msg.params.sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } },
    }});
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" }});
  } else if (msg.method === "boom") {
    send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "nope" }});
  } else {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  }
});
function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
`;

test("stdio transport drives a real agent child process", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acp-stdio-"));
  const agent = writeAgent(dir, "agent.cjs", AGENT_SOURCE);
  const transport = new StdioTransport({ command: process.execPath, args: [agent] });
  const client = new AcpClient({ name: "c", version: "1", transport });

  const init = await client.initialize();
  assert.equal(init.agentInfo.name, "stub-agent");
  assert.equal(client.supportsLoadSession(), true);

  const sid = await client.newSession({ cwd: dir });
  assert.equal(sid, "sess_stub");

  const updates = [];
  client.onUpdate((sessionId, update) => updates.push([sessionId, update]));

  const turn = await client.prompt(sid, [{ type: "text", text: "hello" }]);
  assert.equal(turn.stopReason, "end_turn");
  assert.equal(updates.length, 1);
  assert.equal(updates[0][0], "sess_stub");
  assert.equal(updates[0][1].sessionUpdate, "agent_message_chunk");

  await client.close();
});

test("stdio transport surfaces a JSON-RPC error envelope", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acp-stdio-"));
  const agent = writeAgent(dir, "agent.cjs", AGENT_SOURCE);
  const transport = new StdioTransport({ command: process.execPath, args: [agent] });
  const client = new AcpClient({ name: "c", version: "1", transport });
  await assert.rejects(
    client._request("boom", {}, 5000),
    (e) => e.code === -32601,
  );
  await client.close();
});

test("stdio transport reassembles fragmented lines and skips non-JSON noise", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acp-stdio-"));
  // Writes a response in two chunks with noise in between.
  const agent = writeAgent(
    dir,
    "frag.cjs",
    `
process.stdout.write("starting up\\n");
process.stdout.write('{"jsonrpc":"2.0","id":1,');
setTimeout(() => {
  process.stdout.write('"result":{"sessionId":"s1"}}\\n');
  process.stdout.write("trailing noise\\n");
}, 30);
`,
  );
  const transport = new StdioTransport({ command: process.execPath, args: [agent] });
  const res = await transport.request(
    { jsonrpc: "2.0", id: 1, method: "session/new", params: {} },
    5000,
  );
  assert.equal(res.result.sessionId, "s1");
  await transport.close();
});

test("stdio transport fails pending requests when the agent dies", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acp-stdio-"));
  const agent = writeAgent(
    dir,
    "die.cjs",
    `
process.stdout.write('{"jsonrpc":"2.0","id":1,"result":{}}\\n');
setTimeout(() => process.exit(3), 20);
`,
  );
  const transport = new StdioTransport({ command: process.execPath, args: [agent] });
  await transport.request({ jsonrpc: "2.0", id: 1, method: "ping", params: {} }, 5000);
  await assert.rejects(
    transport.request({ jsonrpc: "2.0", id: 2, method: "ping", params: {} }, 5000),
    (e) => e.code === -32603,
  );
  await transport.close();
});

test("stdio transport times out a pending request", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acp-stdio-"));
  const agent = writeAgent(dir, "slow.cjs", "setTimeout(() => {}, 10000);");
  const transport = new StdioTransport({ command: process.execPath, args: [agent] });
  await assert.rejects(
    transport.request({ jsonrpc: "2.0", id: 1, method: "ping", params: {} }, 60),
    (e) => e.code === -32603,
  );
  await transport.close();
});
