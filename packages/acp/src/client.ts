// AcpClient — the ACP client behind `@chttp/acp`.
//
//   import { AcpClient, StdioTransport } from "@chttp/acp";
//   const client = new AcpClient({
//     name: "my-client", version: "0.1.0",
//     transport: new StdioTransport({ command: "my-agent" }),
//   });
//   await client.initialize();
//   const sid = await client.newSession({ cwd: "/repo", mcpServers: [] });
//   const turn = await client.prompt(sid, [{ type: "text", text: "hi" }]);
//
// ACP is bidirectional: the agent may call back into the client
// (session/request_permission, fs/read_text_file, terminal/*,
// elicitation/create). Those arrive as reverse-requests and are answered here.
//
// Handlers erase to `=> unknown` on purpose (scriptc subset): a declared
// `Promise<T>` return records `(u, u) => Promise<erased T>` on the stored
// function, and a user handler returning `Promise<string>` has no lowering
// into `Promise<unknown>`. Handlers are typed `=> unknown`; the dispatcher
// awaits the unknown result and validates the shape at runtime.

import { JsonRpcError } from "./errors.ts";
import { errorResponse, notification, resultResponse } from "./jsonrpc.ts";
import { Transport } from "./transport.ts";
import type {
  AgentCapabilities,
  AgentInfo,
  ClientCapabilities,
  ContentBlock,
  ElicitationCreateParams,
  ElicitationCreateResult,
  ElicitationHandler,
  FsReadHandler,
  FsReadTextFileParams,
  FsReadTextFileResult,
  FsWriteHandler,
  FsWriteTextFileParams,
  FsWriteTextFileResult,
  InitializeResult,
  JsonRpcRequest,
  JsonRpcResponse,
  McpServer,
  PermissionHandler,
  RequestId,
  SessionCancelParams,
  SessionCloseParams,
  SessionLoadParams,
  SessionNewParams,
  SessionNewResult,
  SessionPromptParams,
  SessionPromptResult,
  SessionRequestPermissionParams,
  SessionRequestPermissionResult,
  StopReason,
  SystemPrompt,
  TerminalCreateHandler,
  TerminalCreateParams,
  TerminalCreateResult,
  TerminalKillHandler,
  TerminalKillParams,
  TerminalKillResult,
  TerminalOutputHandler,
  TerminalOutputParams,
  TerminalOutputResult,
  TerminalReleaseHandler,
  TerminalReleaseParams,
  TerminalReleaseResult,
  TerminalWaitForExitHandler,
  TerminalWaitForExitParams,
  TerminalWaitForExitResult,
} from "./types.ts";

function isRecord(v: unknown): boolean {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function strField(o: { [k: string]: unknown }, k: string): string | null {
  const v = o[k];
  return typeof v === "string" ? v : null;
}

function strOr(v: string | null, d: string): string {
  return v === null ? d : v;
}

// The current protocol version this client speaks.
export const PROTOCOL_VERSION = 1;

export interface AcpClientOpts {
  name: string;
  version: string;
  title?: string;
  transport: Transport;
  // Sent verbatim in initialize.params.clientCapabilities.
  capabilities?: ClientCapabilities;
  // Request timeout in ms applied to outgoing requests. Default 30000.
  timeoutMs?: number;
  // Per-call timeout override for long-running turns (session/prompt).
  promptTimeoutMs?: number;
}

export type UpdateHandler = (sessionId: string, update: { [k: string]: unknown }) => void;

export class AcpClient {
  _name: string;
  _version: string;
  _title: string | null;
  _transport: Transport;
  _capsJson: string;
  _timeoutMs: number;
  _promptTimeoutMs: number;
  _nextId: number;
  _connected: boolean;
  _init: InitializeResult | null;
  _agentCaps: AgentCapabilities;
  _agentInfo: AgentInfo | null;
  _notifHandlers: ((n: JsonRpcRequest) => void)[];
  _updateHandlers: UpdateHandler[];

  // Reverse-request handler slots. Function-bearing records can't live in
  // class fields under the subset, so each handler is a class member of a
  // known function type (a class member always can).
  _permHandler: ((p: SessionRequestPermissionParams) => unknown) | null;
  _fsReadHandler: ((p: FsReadTextFileParams) => unknown) | null;
  _fsWriteHandler: ((p: FsWriteTextFileParams) => unknown) | null;
  _termCreateHandler: ((p: TerminalCreateParams) => unknown) | null;
  _termOutputHandler: ((p: TerminalOutputParams) => unknown) | null;
  _termWaitHandler: ((p: TerminalWaitForExitParams) => unknown) | null;
  _termKillHandler: ((p: TerminalKillParams) => unknown) | null;
  _termReleaseHandler: ((p: TerminalReleaseParams) => unknown) | null;
  _elicitationHandler: ((p: ElicitationCreateParams) => unknown) | null;

  constructor(opts: AcpClientOpts) {
    this._name = String(opts.name);
    this._version = String(opts.version);
    this._title = opts.title === undefined ? null : String(opts.title);
    this._transport = opts.transport;
    this._capsJson = JSON.stringify(opts.capabilities === undefined ? {} : opts.capabilities);
    this._timeoutMs = opts.timeoutMs === undefined ? 30000 : opts.timeoutMs;
    this._promptTimeoutMs = opts.promptTimeoutMs === undefined ? 3600000 : opts.promptTimeoutMs;
    this._nextId = 1;
    this._connected = false;
    this._init = null;
    this._agentCaps = {};
    this._agentInfo = null;
    this._notifHandlers = [];
    this._updateHandlers = [];
    this._permHandler = null;
    this._fsReadHandler = null;
    this._fsWriteHandler = null;
    this._termCreateHandler = null;
    this._termOutputHandler = null;
    this._termWaitHandler = null;
    this._termKillHandler = null;
    this._termReleaseHandler = null;
    this._elicitationHandler = null;
    this._transport.setOnNotification((n: JsonRpcRequest): void => {
      this._routeNotification(n);
    });
    this._transport.setOnReverseRequest((r: JsonRpcRequest): void => {
      this._routeReverse(r);
    });
  }

  // ---------- handshake ----------

  async initialize(): Promise<InitializeResult> {
    const params: { [k: string]: unknown } = {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: JSON.parse(this._capsJson),
    };
    const info: { [k: string]: unknown } = { name: this._name, version: this._version };
    if (this._title !== null) {
      info["title"] = this._title;
    }
    params["clientInfo"] = info;
    const res = await this._request("initialize", params, this._timeoutMs);
    this._init = this._readInit(res);
    this._agentCaps = this._init.agentCapabilities;
    this._agentInfo = this._init.agentInfo === undefined ? null : this._init.agentInfo;
    this._connected = true;
    return this._init;
  }

  _readInit(res: unknown): InitializeResult {
    const o = isRecord(res) ? (res as { [k: string]: unknown }) : {};
    const caps = isRecord(o["agentCapabilities"])
      ? (o["agentCapabilities"] as AgentCapabilities)
      : {};
    const out: InitializeResult = {
      protocolVersion: typeof o["protocolVersion"] === "number" ? (o["protocolVersion"] as number) : 0,
      agentCapabilities: caps,
    };
    const ai = isRecord(o["agentInfo"]) ? (o["agentInfo"] as { [k: string]: unknown }) : null;
    if (ai !== null) {
      const info: AgentInfo = {
        name: strOr(strField(ai, "name"), ""),
        version: strOr(strField(ai, "version"), ""),
      };
      const t = strField(ai, "title");
      if (t !== null) {
        info.title = t;
      }
      out.agentInfo = info;
    }
    if (Array.isArray(o["authMethods"])) {
      out.authMethods = o["authMethods"] as unknown[];
    }
    return out;
  }

  initializeResult(): InitializeResult | null {
    return this._init;
  }

  agentCapabilities(): AgentCapabilities {
    return this._agentCaps;
  }

  agentInfo(): AgentInfo | null {
    return this._agentInfo;
  }

  // Whether the agent advertised loadSession (session/load is available).
  supportsLoadSession(): boolean {
    return this._agentCaps.loadSession === true;
  }

  // ---------- wire ----------

  _newId(): RequestId {
    const id = this._nextId;
    this._nextId += 1;
    return id;
  }

  async _request(
    method: string,
    params: { [k: string]: unknown },
    timeoutMs: number,
  ): Promise<unknown> {
    const req: JsonRpcRequest = {
      jsonrpc: "2.0",
      id: this._newId(),
      method: method,
      params: params,
    };
    const res = await this._transport.request(req, timeoutMs);
    this._throwIfError(res);
    return res.result === undefined ? null : res.result;
  }

  _throwIfError(res: JsonRpcResponse): void {
    const e = res.error;
    if (e !== undefined && e !== null) {
      throw new JsonRpcError(e.code, e.message);
    }
  }

  notify(method: string, params: { [k: string]: unknown }): void {
    const req: JsonRpcRequest = notification(method, params);
    void this._transport.request(req, this._timeoutMs);
  }

  // ---------- sessions ----------

  async newSession(
    opts: { cwd: string; mcpServers?: McpServer[]; additionalDirectories?: string[]; systemPrompt?: SystemPrompt },
  ): Promise<string> {
    const params: { [k: string]: unknown } = {
      cwd: opts.cwd,
      mcpServers: opts.mcpServers === undefined ? [] : opts.mcpServers,
    };
    if (opts.additionalDirectories !== undefined) {
      params["additionalDirectories"] = opts.additionalDirectories;
    }
    if (opts.systemPrompt !== undefined) {
      params["systemPrompt"] = opts.systemPrompt;
    }
    const res = await this._request("session/new", params, this._timeoutMs);
    const o = isRecord(res) ? (res as { [k: string]: unknown }) : {};
    const sid = strField(o, "sessionId");
    if (sid === null) {
      throw new JsonRpcError(-32602, "session/new: no sessionId in result");
    }
    return sid;
  }

  async loadSession(opts: {
    sessionId: string;
    cwd: string;
    mcpServers?: McpServer[];
    additionalDirectories?: string[];
    systemPrompt?: SystemPrompt;
  }): Promise<void> {
    if (!this.supportsLoadSession()) {
      throw new JsonRpcError(-32601, "session/load: agent does not advertise loadSession");
    }
    const params: { [k: string]: unknown } = {
      sessionId: opts.sessionId,
      cwd: opts.cwd,
      mcpServers: opts.mcpServers === undefined ? [] : opts.mcpServers,
    };
    if (opts.additionalDirectories !== undefined) {
      params["additionalDirectories"] = opts.additionalDirectories;
    }
    if (opts.systemPrompt !== undefined) {
      params["systemPrompt"] = opts.systemPrompt;
    }
    await this._request("session/load", params, this._timeoutMs);
  }

  async resumeSession(opts: {
    sessionId: string;
    cwd: string;
    mcpServers?: McpServer[];
    additionalDirectories?: string[];
    systemPrompt?: SystemPrompt;
  }): Promise<void> {
    const params: { [k: string]: unknown } = {
      sessionId: opts.sessionId,
      cwd: opts.cwd,
      mcpServers: opts.mcpServers === undefined ? [] : opts.mcpServers,
    };
    if (opts.additionalDirectories !== undefined) {
      params["additionalDirectories"] = opts.additionalDirectories;
    }
    if (opts.systemPrompt !== undefined) {
      params["systemPrompt"] = opts.systemPrompt;
    }
    await this._request("session/resume", params, this._timeoutMs);
  }

  async closeSession(sessionId: string): Promise<void> {
    const params: { [k: string]: unknown } = { sessionId: sessionId };
    await this._request("session/close", params, this._timeoutMs);
  }

  // ---------- prompt turns ----------

  async prompt(sessionId: string, content: ContentBlock[]): Promise<SessionPromptResult> {
    const params: { [k: string]: unknown } = {
      sessionId: sessionId,
      prompt: content,
    };
    const res = await this._request("session/prompt", params, this._promptTimeoutMs);
    const o = isRecord(res) ? (res as { [k: string]: unknown }) : {};
    const sr = strField(o, "stopReason");
    const out: SessionPromptResult = {
      stopReason: (sr === null ? "end_turn" : sr) as StopReason,
    };
    return out;
  }

  // Best-effort cancellation notification. ACP's session/cancel is a
  // notification, so it takes no response.
  cancel(sessionId: string): boolean {
    try {
      this.notify("session/cancel", { sessionId: sessionId });
      return true;
    } catch {
      return false;
    }
  }

  // ---------- notification hooks ----------

  _routeNotification(n: JsonRpcRequest): void {
    if (n.method === "session/update") {
      const p = isRecord(n.params) ? (n.params as { [k: string]: unknown }) : {};
      const sid = strField(p, "sessionId");
      const up = isRecord(p["update"]) ? (p["update"] as { [k: string]: unknown }) : null;
      if (up !== null) {
        for (let i = 0; i < this._updateHandlers.length; i++) {
          this._updateHandlers[i](strOr(sid, ""), up);
        }
      }
    }
    for (let i = 0; i < this._notifHandlers.length; i++) {
      this._notifHandlers[i](n);
    }
  }

  // Every inbound notification (any method).
  onNotification(h: (n: JsonRpcRequest) => void): this {
    this._notifHandlers.push(h);
    return this;
  }

  // Only session/update notifications, with the session id and the raw
  // `update` payload.
  onUpdate(h: UpdateHandler): this {
    this._updateHandlers.push(h);
    return this;
  }

  // ---------- reverse-request handlers ----------

  onPermissionRequest(h: (p: SessionRequestPermissionParams) => unknown): this {
    this._permHandler = h;
    return this;
  }

  onFsReadTextFile(h: (p: FsReadTextFileParams) => unknown): this {
    this._fsReadHandler = h;
    return this;
  }

  onFsWriteTextFile(h: (p: FsWriteTextFileParams) => unknown): this {
    this._fsWriteHandler = h;
    return this;
  }

  onTerminalCreate(h: (p: TerminalCreateParams) => unknown): this {
    this._termCreateHandler = h;
    return this;
  }

  onTerminalOutput(h: (p: TerminalOutputParams) => unknown): this {
    this._termOutputHandler = h;
    return this;
  }

  onTerminalWaitForExit(h: (p: TerminalWaitForExitParams) => unknown): this {
    this._termWaitHandler = h;
    return this;
  }

  onTerminalKill(h: (p: TerminalKillParams) => unknown): this {
    this._termKillHandler = h;
    return this;
  }

  onTerminalRelease(h: (p: TerminalReleaseParams) => unknown): this {
    this._termReleaseHandler = h;
    return this;
  }

  onElicitation(h: (p: ElicitationCreateParams) => unknown): this {
    this._elicitationHandler = h;
    return this;
  }

  // Dispatches an agent -> client request to its handler and answers the
  // agent with the result or a JSON-RPC error. The dispatch runs inside a
  // per-call closure; class-field reads inside that closure must capture the
  // field into a local first (scriptc lowers `this._x` inside a nested arrow
  // to an unknown receiver).
  _routeReverse(req: JsonRpcRequest): void {
    const id = req.id;
    if (id === undefined || id === null) {
      return;
    }
    const method = req.method;
    const params = isRecord(req.params) ? (req.params as { [k: string]: unknown }) : {};
    const transport = this._transport;
    const handler = this._handlerFor(method);
    if (handler === null) {
      transport.sendResponse(errorResponse(id, -32601, "method not found: " + method));
      return;
    }
    const run = async (): Promise<void> => {
      try {
        const out = await handler(params);
        transport.sendResponse(resultResponse(id, out === undefined ? null : out));
      } catch (e) {
        let msg = String(e);
        if (typeof e === "object" && e !== null) {
          const m = (e as { [k: string]: unknown })["message"];
          if (typeof m === "string") {
            msg = m;
          }
        }
        transport.sendResponse(errorResponse(id, -32603, msg));
      }
    };
    void run();
  }

  _handlerFor(method: string): ((p: { [k: string]: unknown }) => unknown) | null {
    if (method === "session/request_permission") {
      const h = this._permHandler;
      return h === null ? null : (p: { [k: string]: unknown }) => h(p as unknown as SessionRequestPermissionParams);
    }
    if (method === "fs/read_text_file") {
      const h = this._fsReadHandler;
      return h === null ? null : (p: { [k: string]: unknown }) => h(p as unknown as FsReadTextFileParams);
    }
    if (method === "fs/write_text_file") {
      const h = this._fsWriteHandler;
      return h === null ? null : (p: { [k: string]: unknown }) => h(p as unknown as FsWriteTextFileParams);
    }
    if (method === "terminal/create") {
      const h = this._termCreateHandler;
      return h === null ? null : (p: { [k: string]: unknown }) => h(p as unknown as TerminalCreateParams);
    }
    if (method === "terminal/output") {
      const h = this._termOutputHandler;
      return h === null ? null : (p: { [k: string]: unknown }) => h(p as unknown as TerminalOutputParams);
    }
    if (method === "terminal/wait_for_exit") {
      const h = this._termWaitHandler;
      return h === null ? null : (p: { [k: string]: unknown }) => h(p as unknown as TerminalWaitForExitParams);
    }
    if (method === "terminal/kill") {
      const h = this._termKillHandler;
      return h === null ? null : (p: { [k: string]: unknown }) => h(p as unknown as TerminalKillParams);
    }
    if (method === "terminal/release") {
      const h = this._termReleaseHandler;
      return h === null ? null : (p: { [k: string]: unknown }) => h(p as unknown as TerminalReleaseParams);
    }
    if (method === "elicitation/create") {
      const h = this._elicitationHandler;
      return h === null ? null : (p: { [k: string]: unknown }) => h(p as unknown as ElicitationCreateParams);
    }
    return null;
  }

  // ---------- lifecycle ----------

  async close(): Promise<void> {
    this._connected = false;
    await this._transport.close();
  }
}

// Structural aliases so callers can name the handler types without importing
// the internal parameter interfaces by hand.
export type {
  ElicitationHandler,
  FsReadHandler,
  FsWriteHandler,
  PermissionHandler,
  SessionCancelParams,
  SessionCloseParams,
  SessionLoadParams,
  SessionNewParams,
  SessionNewResult,
  SessionPromptParams,
  SessionRequestPermissionResult,
  TerminalCreateResult,
  TerminalOutputResult,
  TerminalWaitForExitResult,
  TerminalKillResult,
  TerminalReleaseResult,
  FsReadTextFileResult,
  FsWriteTextFileResult,
  ElicitationCreateResult,
};
