// Public client types for @chttp/mcp/client.
//
// Descriptors are the type-safety story in place of a typed RPC proxy
// (scriptc can't lower dynamic interception): a ToolDef carries the
// schemas, `call` infers I/O through StandardSchemaV1's type-level
// InferInput/InferOutput, and the same descriptors can drive server-side
// registration (`tool(server, def, handler)`).

import { INTERNAL_ERROR, METHOD_NOT_FOUND } from "../errors.ts";
import type {
  CallToolResult,
  GetPromptResult,
  JsonRpcRequest,
  JsonRpcResponse,
  PromptArgument,
  PromptDef,
  ResourceContents,
  ResourceDef,
  StandardSchemaV1,
  ToolDef,
} from "../types.ts";

export type { GetPromptResult, PromptDef, ResourceDef, ToolDef } from "../types.ts";

// Infers a descriptor's runtime types from the schemas it carries.
// Schemas absent from the def degrade to the untyped arm (unknown input,
// raw CallToolResult output).
export type StdInput<S> = S extends StandardSchemaV1 ? StandardSchemaV1.InferInput<S> : unknown;
export type StdOutput<S> = S extends StandardSchemaV1
  ? StandardSchemaV1.InferOutput<S>
  : CallToolResult;
// Descriptor output: schema-driven when present, the raw result shape when
// the def carries no output schema.
export type DefOut<S, Fallback> = S extends StandardSchemaV1
  ? StandardSchemaV1.InferOutput<S>
  : Fallback;

// Builds a ToolDef inferring I/O from the given Standard Schema validators.
// `toolDef("add", v.object({...}), v.object({...}))` gives `call` a fully
// typed signature; `toolDef("ping")` stays unknown -> CallToolResult.
export function toolDef<
  I extends StandardSchemaV1 | null = null,
  O extends StandardSchemaV1 | null = null,
>(name: string, input?: I, output?: O): ToolDef<StdInput<I>, DefOut<O, CallToolResult>> {
  const d: ToolDef<StdInput<I>, DefOut<O, CallToolResult>> = { name: name };
  if (input !== undefined && input !== null) {
    d.input = input;
  }
  if (output !== undefined && output !== null) {
    d.output = output;
  }
  return d;
}

export function resourceDef<O extends StandardSchemaV1 | null = null>(
  uri: string,
  output?: O,
  opts?: { name?: string; mimeType?: string },
): ResourceDef<DefOut<O, ResourceContents[]>> {
  const d: ResourceDef<DefOut<O, ResourceContents[]>> = { uri: uri };
  if (output !== undefined && output !== null) {
    d.output = output;
  }
  if (opts !== undefined && opts.name !== undefined) {
    d.name = opts.name;
  }
  if (opts !== undefined && opts.mimeType !== undefined) {
    d.mimeType = opts.mimeType;
  }
  return d;
}

export function promptDef<O extends StandardSchemaV1 | null = null>(
  name: string,
  args?: PromptArgument[],
  output?: O,
): PromptDef<DefOut<O, GetPromptResult>> {
  const d: PromptDef<DefOut<O, GetPromptResult>> = { name: name };
  if (args !== undefined) {
    d.args = args;
  }
  if (output !== undefined && output !== null) {
    d.output = output;
  }
  return d;
}

// The result of a successful initialize handshake, stored on the client.
export interface InitializeResult {
  protocolVersion: string;
  capabilities: { [k: string]: unknown };
  serverInfo: { name: string; version: string };
  instructions?: string;
}

// List-result element shapes (parsed shallowly — schema fields pass
// through as opaque records).
export interface ToolInfo {
  name: string;
  description?: string;
  inputSchema: { [k: string]: unknown };
  outputSchema?: { [k: string]: unknown };
}

export interface ResourceInfo {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface PromptInfo {
  name: string;
  description?: string;
  arguments?: PromptArgument[];
}

export interface ClientOpts {
  name: string;
  version: string;
  transport: ClientTransport;
  // Sent verbatim in initialize.params.capabilities.
  capabilities?: { [k: string]: unknown };
  // Request timeout in ms applied where the transport supports it
  // (socket connect/read; stdio reads). Default 30000.
  timeoutMs?: number;
}

// Notification handler: receives parsed server -> client requests without
// an id (notifications/progress, notifications/message, ...).
export type NotificationHandler = (n: JsonRpcRequest) => void;

// Server-initiated request handler. The handler returns the JSON-RPC
// response payload; transports write it back on the same logical channel
// (stdio stdin, or another Streamable HTTP POST). Throwing a JsonRpcError
// preserves its code; any other throw becomes -32603 Internal error.
export type ServerRequestHandler = (n: JsonRpcRequest) => Promise<JsonRpcResponse>;

function isRecord(v: unknown): boolean {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function hasKey(v: unknown, key: string): boolean {
  return isRecord(v) && Object.prototype.hasOwnProperty.call(v, key);
}

// Classifies inbound wire values without casting first. A cast into a named
// interface is a runtime shape assertion under scriptc, so required keys are
// validated through an index record before the typed value is produced.
export function serverRequestFromMessage(msg: unknown): JsonRpcRequest | null {
  if (!isRecord(msg)) {
    return null;
  }
  const o = msg as { [k: string]: unknown };
  if (o["jsonrpc"] !== "2.0" || typeof o["method"] !== "string") {
    return null;
  }
  const id = o["id"];
  if (typeof id !== "number" && typeof id !== "string") {
    return null;
  }
  return msg as JsonRpcRequest;
}

export function notificationFromMessage(msg: unknown): JsonRpcRequest | null {
  if (!isRecord(msg)) {
    return null;
  }
  const o = msg as { [k: string]: unknown };
  if (o["jsonrpc"] !== "2.0" || typeof o["method"] !== "string") {
    return null;
  }
  if (hasKey(msg, "id") && o["id"] !== null) {
    return null;
  }
  return msg as JsonRpcRequest;
}

// Validates any response envelope, independent of the caller's pending id.
export function responseEnvelopeFromMessage(msg: unknown): JsonRpcResponse | null {
  if (!isRecord(msg)) {
    return null;
  }
  const o = msg as { [k: string]: unknown };
  if (o["jsonrpc"] !== "2.0") {
    return null;
  }
  const id = o["id"];
  if (id !== null && typeof id !== "number" && typeof id !== "string") {
    return null;
  }
  if (!hasKey(msg, "result") && !hasKey(msg, "error")) {
    return null;
  }
  return msg as JsonRpcResponse;
}

export function responseFromMessage(msg: unknown, wantId: unknown): JsonRpcResponse | null {
  if (!isRecord(msg)) {
    return null;
  }
  const o = msg as { [k: string]: unknown };
  if (o["jsonrpc"] !== "2.0" || o["id"] !== wantId) {
    return null;
  }
  if (!hasKey(msg, "result") && !hasKey(msg, "error")) {
    return null;
  }
  return msg as JsonRpcResponse;
}

function thrownErrorResponse(id: unknown, err: unknown): JsonRpcResponse {
  let code = INTERNAL_ERROR;
  let message = String(err);
  if (isRecord(err)) {
    const o = err as { [k: string]: unknown };
    if (typeof o["code"] === "number") {
      code = o["code"] as number;
    }
    if (typeof o["message"] === "string") {
      message = o["message"] as string;
    }
  }
  return {
    jsonrpc: "2.0",
    id: typeof id === "number" || typeof id === "string" ? id : null,
    error: { code: code, message: message },
  };
}

// Transport contract. Declared as a base CLASS (not an interface): the
// client stores one as a field, and a function-bearing record can't live
// in a class field under the subset — a class member always can.
export class ClientTransport {
  _note: NotificationHandler | null = null;
  _serverRequest: ServerRequestHandler | null = null;
  _sessionExpired: (() => void) | null = null;

  // Sends one request and resolves its matching response envelope.
  // Transports deliver notifications through the handler installed by
  // setOnNotification (inline in the response stream, or the GET stream).
  request(req: JsonRpcRequest, timeoutMs: number): Promise<JsonRpcResponse> {
    void req;
    void timeoutMs;
    return Promise.reject(new Error("ClientTransport.request not implemented"));
  }

  // Sends a response to a server-initiated request. HTTP transports post it
  // back to the endpoint; stdio writes it to the child stdin. No-op-shaped
  // transports may reject because unsolicited server traffic cannot exist
  // there in practice.
  respond(res: JsonRpcResponse, timeoutMs: number): Promise<void> {
    void res;
    void timeoutMs;
    return Promise.reject(new Error("ClientTransport.respond not implemented"));
  }

  // MCP 2025-06-18 echoes the negotiated protocol version on subsequent
  // Streamable HTTP requests. Transports that do not use HTTP ignore this.
  setProtocolVersion(version: string): void {
    void version;
  }

  // Drops HTTP session/protocol state after the server reports 404. Stdio
  // and in-memory transports have no such state.
  clearSession(): void {}

  // Installed by Client. HTTP transports report a session-scoped 404 here;
  // the client owns reinitialization because only it knows the initialize
  // capabilities and clientInfo payload.
  setOnSessionExpired(h: () => void): void {
    this._sessionExpired = h;
  }

  _emitSessionExpired(): void {
    if (this._sessionExpired !== null) {
      this._sessionExpired();
    }
  }

  // Installed by users (normally through Client.onServerRequest) for
  // server-initiated requests. Without a handler the transport answers ping
  // successfully and other methods with -32601 rather than hanging the server.
  setOnServerRequest(h: ServerRequestHandler): void {
    this._serverRequest = h;
  }

  // Answers one validated server request and normalizes the reply envelope.
  // The request id always wins over a mismatched handler-provided id.
  async _answerServerRequest(req: JsonRpcRequest, timeoutMs: number): Promise<void> {
    const id = req.id === undefined || req.id === null ? null : req.id;
    let reply: JsonRpcResponse | null = null;
    if (this._serverRequest !== null) {
      try {
        reply = await this._serverRequest(req);
      } catch (e) {
        reply = thrownErrorResponse(id, e);
      }
    }
    const out: JsonRpcResponse = { jsonrpc: "2.0", id: id };
    if (reply !== null && reply.error !== undefined && reply.error !== null) {
      out.error = reply.error;
    } else if (reply !== null) {
      out.result = reply.result === undefined ? null : reply.result;
    } else if (req.method === "ping") {
      out.result = {};
    } else {
      out.error = { code: METHOD_NOT_FOUND, message: "Method not found" };
    }
    await this.respond(out, timeoutMs);
  }

  // Opens a long-lived notification channel (HTTP transports: the
  // standalone GET SSE feed). No-op by default; stdio has no separate
  // channel — notifications arrive on the same stream.
  openEvents(timeoutMs: number): Promise<void> {
    void timeoutMs;
    return Promise.resolve();
  }

  // Installed by Client.connect; every inbound notification lands here.
  setOnNotification(h: NotificationHandler): void {
    this._note = h;
  }

  // Delivers a notification to the installed handler (no-op before one
  // is set — the Client wires it in its constructor).
  emitNote(n: JsonRpcRequest): void {
    if (this._note !== null) {
      this._note(n);
    }
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}
