// ELF smoke entry for @chttp/acp — built by `scriptc build` in
// test/elf.test.sh (not by tsc). Drives a full ACP session against a
// loopback agent implemented with node:net inside the same binary:
// initialize, session/new, session/prompt (with a session/update
// notification and a reverse-request), session/cancel.
//
// The point of the smoke is the artifact: the compiled ELF must speak
// newline-delimited JSON-RPC 2.0 over real pipes, correlate responses,
// dispatch reverse-requests and answer them.

import { createServer, Socket } from "node:net";
import { AcpClient, StdioTransport } from "../src/index.ts";
import type { JsonRpcRequest } from "../src/index.ts";

const dec = new TextDecoder();

// A loopback ACP agent: one JSON-RPC request per line.
const agent = createServer((s: Socket) => {
  let buf = "";
  s.on("data", (chunk: Uint8Array) => {
    buf += dec.decode(chunk);
    for (;;) {
      const nl = buf.indexOf("\n");
      if (nl < 0) {
        return;
      }
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (line.trim().length === 0) {
        continue;
      }
      let msg: JsonRpcRequest;
      try {
        msg = JSON.parse(line) as JsonRpcRequest;
      } catch {
        continue;
      }
      const id = msg.id;
      if (id === undefined || id === null) {
        // A notification (session/cancel) — no answer.
        continue;
      }
      if (msg.method === "initialize") {
        write(s, {
          jsonrpc: "2.0",
          id: id,
          result: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true },
            agentInfo: { name: "elf-agent", version: "0.0.1" },
          },
        });
      } else if (msg.method === "session/new") {
        write(s, { jsonrpc: "2.0", id: id, result: { sessionId: "sess_elf" } });
      } else if (msg.method === "session/prompt") {
        // A session/update notification, then a reverse-request, then the
        // prompt response.
        write(s, {
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: "sess_elf",
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "hello from the elf" },
            },
          },
        });
        write(s, {
          jsonrpc: "2.0",
          id: 9001,
          method: "session/request_permission",
          params: {
            sessionId: "sess_elf",
            toolCall: { toolCallId: "call_1" },
            options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" }],
          },
        });
        write(s, { jsonrpc: "2.0", id: id, result: { stopReason: "end_turn" } });
      } else {
        write(s, { jsonrpc: "2.0", id: id, result: {} });
      }
    }
  });
});

function write(s: Socket, obj: { [k: string]: unknown }): void {
  s.write(JSON.stringify(obj) + "\n");
}

// net.Server#address() has no lowering (its result union defeats the record
// check), so bind a fixed port and walk forward on EADDRINUSE.
let bound = false;
function tryListen(port: number): void {
  agent.once("error", function (): void {
    if (bound || port >= 18390) {
      console.log("FAIL: no free port");
      return;
    }
    tryListen(port + 1);
  });
  agent.listen(port, "127.0.0.1", function (): void {
    bound = true;
    runClient(port);
  });
}

function runClient(port: number): void {
  void (async function (): Promise<void> {
    // The compiled ELF has no `node` in its process.execPath, so the shell
    // driver passes the node binary (argv[2]) and the agent script
    // (argv[3]) explicitly.
    const nodeBin = process.argv.length > 2 ? process.argv[2] : "node";
    const agentScript = process.argv.length > 3 ? process.argv[3] : "";
    const transport = new StdioTransport({
      command: nodeBin,
      args: [agentScript],
      env: { ACP_PORT: String(port), PATH: process.env["PATH"] === undefined ? "" : process.env["PATH"] },
    });
    const client = new AcpClient({
      name: "elf-client",
      version: "0.1.0",
      transport: transport,
      capabilities: { fs: { readTextFile: true } },
    });

    let updateText = "";
    client.onUpdate((sessionId, update) => {
      const content = update["content"] as { text?: string } | undefined;
      if (content !== undefined && content.text !== undefined) {
        updateText = sessionId + ":" + content.text;
      }
    });

    let permissionOutcome = "";
    client.onPermissionRequest((p) => {
      permissionOutcome = p.options[0].optionId;
      return { outcome: { outcome: "selected", optionId: p.options[0].optionId } };
    });

    const init = await client.initialize();
    console.log("agent:", init.agentInfo === undefined ? "" : init.agentInfo.name);
    console.log("loadSession:", client.supportsLoadSession());

    const sid = await client.newSession({ cwd: "/tmp" });
    console.log("session:", sid);

    const turn = await client.prompt(sid, [{ type: "text", text: "hi" }]);
    console.log("stopReason:", turn.stopReason);
    console.log("update:", updateText);
    console.log("permission:", permissionOutcome);

    client.cancel(sid);
    console.log("cancel: sent");

    await client.close();
    agent.close();
    console.log("elf-acp-smoke OK");
  })().catch((e: unknown) => {
    console.log("FAIL:", String(e));
    agent.close();
  });
}

tryListen(18360);
