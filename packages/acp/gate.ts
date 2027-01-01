// Static coverage gate for @chttp/acp. Exercises every public surface so
// `scriptc coverage gate.ts` must report 100%. Run via scripts/scriptc-gate.sh
// after `pnpm -r build`.

import {
  AcpClient,
  StdioTransport,
  Transport,
  buildClientCapabilities,
  agentSupportsLoadSession,
  agentSupportsResume,
  agentSupportsClose,
  agentSupportsSystemPromptOverride,
  agentSupportsMcpHttp,
  agentSupportsImage,
  errorFor,
  errorResponse,
  isNotification,
  notification,
  parseBody,
  parseRequest,
  requestId,
  resultResponse,
} from "./src/index.ts";

import type {
  AcpClientOpts,
  AgentCapabilities,
  ClientCapabilities,
  ContentBlock,
  InitializeResult,
  JsonRpcRequest,
  JsonRpcResponse,
  PermissionOption,
  RequestId,
  SessionNewParams,
  SessionPromptResult,
  StopReason,
} from "./src/index.ts";

class GateTransport extends Transport {
  sent: JsonRpcRequest[] = [];
  response: JsonRpcResponse = { jsonrpc: "2.0", id: 0, result: {} };
  reverseResponses: JsonRpcResponse[] = [];
  // Signatures must match the base exactly (SC1090); field writes from
  // outside the class are also refused, hence setResponse.
  setResponse(r: JsonRpcResponse): void {
    this.response = r;
  }
  request(req: JsonRpcRequest, timeoutMs: number): Promise<JsonRpcResponse> {
    void timeoutMs;
    this.sent.push(req);
    const r = this.response;
    r.id = req.id === undefined ? 0 : req.id;
    return Promise.resolve(r);
  }
  sendResponse(res: JsonRpcResponse): void {
    this.reverseResponses.push(res);
  }
  // Delivers an inbound frame: a request (method + id) goes to the reverse
  // handler, anything else to the notification handler.
  deliver(frame: JsonRpcRequest): void {
    if (frame.method !== undefined && frame.id !== undefined) {
      this.emitReverse(frame);
      return;
    }
    this.emitNote(frame);
  }
}

function assertIs<T>(_v: T): void {}

// ---- gate entry point ----

export async function main(): Promise<string> {
  // 1) JSON-RPC envelope helpers.
  const parsed = parseRequest({ jsonrpc: "2.0", id: 7, method: "ping" });
  const idv = requestId(parsed);
  assertIs<RequestId | null>(idv);
  const notif = isNotification({ jsonrpc: "2.0", method: "notifications/initialized" });
  const e1 = errorResponse(idv, -32601, "nf", { hint: "x" });
  const e2 = errorFor(idv, new Error("boom"));
  const r1 = resultResponse(1, { ok: true });
  const n1 = notification("session/cancel", { sessionId: "s1" });

  // 2) Client initialization and session lifecycle.
  const gate = new GateTransport();
  gate.setResponse({
    jsonrpc: "2.0",
    id: 1,
    result: {
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: true, audio: true, embeddedContext: true },
        sessionCapabilities: {
          resume: {},
          close: {},
          systemPrompt: { mode: { override: {} } },
        },
        mcpCapabilities: { http: true },
      },
      agentInfo: { name: "gate-agent", version: "0.1.0" },
    },
  });
  const client = new AcpClient({
    name: "gate-client",
    version: "0.1.0",
    transport: gate,
  });
  const init = await client.initialize();
  assertIs<InitializeResult>(init);

  const sid = await client.newSession({ cwd: "/repo", mcpServers: [] });
  assertIs<string>(sid);

  // 3) Prompt turn with stopReason.
  gate.setResponse({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } });
  const turn = await client.prompt(sid, [{ type: "text", text: "hi" }]);
  assertIs<SessionPromptResult>(turn);

  // 4) Capability queries.
  assertIs<boolean>(agentSupportsLoadSession(client.agentCapabilities()));
  assertIs<boolean>(agentSupportsResume(client.agentCapabilities()));
  assertIs<boolean>(agentSupportsClose(client.agentCapabilities()));
  assertIs<boolean>(agentSupportsSystemPromptOverride(client.agentCapabilities()));
  assertIs<boolean>(agentSupportsMcpHttp(client.agentCapabilities()));
  assertIs<boolean>(agentSupportsImage(client.agentCapabilities()));

  // 5) Reverse-request dispatch: session/request_permission.
  let permSeen = "";
  client.onPermissionRequest((p) => {
    permSeen = p.sessionId;
    return { outcome: { outcome: "selected", optionId: p.options[0].optionId } };
  });
  gate.deliver({
    jsonrpc: "2.0",
    id: 99,
    method: "session/request_permission",
    params: {
      sessionId: "s1",
      toolCall: { toolCallId: "c1" },
      options: [{ optionId: "allow-once", name: "Allow", kind: "allow_once" }],
    },
  });
  // Await the async dispatch.
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 5);
  });
  assertIs<string>(permSeen);

  // 6) Reverse-request dispatch: fs/read_text_file.
  let fsPath = "";
  client.onFsReadTextFile((p) => {
    fsPath = p.path;
    return { content: "ok" };
  });
  gate.deliver({
    jsonrpc: "2.0",
    id: 100,
    method: "fs/read_text_file",
    params: { sessionId: "s1", path: "/a.txt" },
  });
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 5);
  });
  assertIs<string>(fsPath);

  // 7) Reverse-request dispatch: terminal handlers.
  client.onTerminalCreate((p) => ({ terminalId: "t1" }));
  client.onTerminalOutput((p) => ({ output: "x", truncated: false }));
  client.onTerminalWaitForExit((p) => ({ exitCode: 0, signal: null }));
  client.onTerminalKill((p) => ({}));
  client.onTerminalRelease((p) => ({}));
  gate.deliver({ jsonrpc: "2.0", id: 101, method: "terminal/create", params: { command: "ls" } });
  gate.deliver({ jsonrpc: "2.0", id: 102, method: "terminal/output", params: { terminalId: "t" } });
  gate.deliver({ jsonrpc: "2.0", id: 103, method: "terminal/wait_for_exit", params: { terminalId: "t" } });
  gate.deliver({ jsonrpc: "2.0", id: 104, method: "terminal/kill", params: { terminalId: "t" } });
  gate.deliver({ jsonrpc: "2.0", id: 105, method: "terminal/release", params: { terminalId: "t" } });
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 5);
  });

  // 8) Elicitation handler.
  client.onElicitation((p) => ({ action: "accept", content: { ok: true } }));
  gate.deliver({
    jsonrpc: "2.0",
    id: 106,
    method: "elicitation/create",
    params: { sessionId: "s1", mode: "form", message: "?" },
  });
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 5);
  });

  // 9) buildClientCapabilities and notifications.
  const caps = buildClientCapabilities({
    fs: { readTextFile: true },
    terminal: true,
    elicitation: { form: true },
  });
  assertIs<ClientCapabilities>(caps);

  let seenNotif = "";
  client.onNotification((n) => {
    seenNotif = n.method;
  });
  gate.deliver({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: {} } });
  assertIs<string>(seenNotif);

  // 10) Transport constructor + close.
  const stdioT = new StdioTransport({ command: "echo", args: ["x"] });
  await stdioT.close();

  // Return a string concatenation of everything to prove the code path
  // executed (scriptc coverage reads the returned string length).
  return (
    JSON.stringify(parsed) +
    JSON.stringify(e1) +
    JSON.stringify(e2) +
    JSON.stringify(r1) +
    JSON.stringify(n1) +
    JSON.stringify(init) +
    sid +
    JSON.stringify(turn) +
    String(notif) +
    JSON.stringify(caps) +
    permSeen +
    fsPath
  );
}
