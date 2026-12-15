// StreamableHttpTransport: JSON-RPC 2.0 over HTTP POST, SSE for progress.
//
// Mounts into a chttp app (or any Web-standards host) as a route:
//
//   app.post("/mcp", StreamableHttpTransport.route(server));
//   app.get("/mcp", StreamableHttpTransport.route(server));   // SSE progress
//
// The route handler consumes only Request fields (method/url/headers/body);
// constructing the Request remains the host edge. The ELF smoke still drives
// Server.handleRequest + the SSE encoder directly (test/elf.test.sh).
//
// v1 is partial spec, honest about it (docs/streamable-http-coverage.md):
// POST returns a single JSON-RPC response, GET opens the standalone SSE
// stream, initialize-created sessions are tracked/validated/deletable, and
// stateless requests remain supported. No resumability, event ids,
// Last-Event-ID replay, or distributed session store.

import { randomUUID } from "node:crypto";
import { errorFor, isNotification, parseBody, parseResponseValue } from "../jsonrpc.ts";
import { PROTOCOL_VERSION, Server, type SinkEntry } from "../server.ts";
import type { JsonRpcRequest, JsonRpcResponse, StreamableHttpOpts, Transport } from "../types.ts";
import { encodeSseEvent } from "./sse.ts";

const JSON_CT = "application/json";
const SSE_CT = "text/event-stream; charset=utf-8";
const SESSION_HEADER = "mcp-session-id";
const PROTOCOL_HEADER = "mcp-protocol-version";

// One open SSE connection. `push`/`end` are installed by the stream's
// start()/cancel() callbacks — function fields because the controller type
// doesn't lower as a class field under scriptc.
export class SseSession {
  id: string;
  push: ((data: string) => void) | null;
  end: (() => void) | null;
  open: boolean;
  constructor(id: string) {
    this.id = id;
    this.push = null;
    this.end = null;
    this.open = true;
  }
}

function jsonResponse(r: JsonRpcResponse, status: number, sessionId: string | null): Response {
  const headers: { [k: string]: string } = { "content-type": JSON_CT };
  if (sessionId !== null) {
    headers[SESSION_HEADER] = sessionId;
  }
  return new Response(JSON.stringify(r), {
    status: status,
    headers: headers,
  });
}

function emptyResponse(status: number, sessionId: string | null): Response {
  const headers: { [k: string]: string } = {};
  if (sessionId !== null) {
    headers[SESSION_HEADER] = sessionId;
  }
  return new Response(null, {
    status: status,
    headers: headers,
  });
}

function loopbackOrigin(origin: string): boolean {
  const lower = origin.toLowerCase();
  let rest: string | null = null;
  if (lower.slice(0, 7) === "http://") {
    rest = lower.slice(7);
  } else if (lower.slice(0, 8) === "https://") {
    rest = lower.slice(8);
  }
  if (rest === null) {
    return false;
  }
  const slash = rest.indexOf("/");
  const hostport = slash >= 0 ? rest.slice(0, slash) : rest;
  if (hostport.length === 0 || hostport.indexOf("@") >= 0) {
    return false;
  }
  let host = "";
  if (hostport.slice(0, 1) === "[") {
    const close = hostport.indexOf("]");
    if (close < 0) {
      return false;
    }
    host = hostport.slice(1, close);
  } else {
    const colon = hostport.indexOf(":");
    host = colon >= 0 ? hostport.slice(0, colon) : hostport;
  }
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

function validSessionId(id: string): boolean {
  if (id.length === 0) {
    return false;
  }
  for (let i = 0; i < id.length; i++) {
    const c = id.charCodeAt(i);
    if (c < 33 || c > 126) {
      return false;
    }
  }
  return true;
}

function methodNotAllowed(allow: string): Response {
  return new Response(JSON.stringify({ error: "Method Not Allowed" }), {
    status: 405,
    headers: { "content-type": JSON_CT, allow: allow },
  });
}

export class StreamableHttpTransport implements Transport, AsyncDisposable {
  _server: Server;
  _endpoint: string;
  _allowSseGet: boolean;
  _sessionId: () => string;
  _maxBodyBytes: number;
  _sessions: SseSession[];
  // Logical HTTP session ids created by initialize. Streams reference these
  // ids; sessionless stateless calls remain supported when no header is sent.
  _activeSessionIds: string[];
  _sink: SinkEntry;
  _closed: boolean;
  _enc: TextEncoder;
  _allowedOrigins: string[];
  _originsConfigured: boolean;

  constructor(server: Server, opts?: StreamableHttpOpts) {
    this._server = server;
    this._endpoint = opts !== undefined && opts.endpoint !== undefined ? opts.endpoint : "/mcp";
    this._allowSseGet =
      opts !== undefined && opts.allowSseGet !== undefined ? opts.allowSseGet : true;
    // Library functions can't be stored as values — wrap randomUUID.
    this._sessionId =
      opts !== undefined && opts.sessionId !== undefined
        ? opts.sessionId
        : function (): string {
            return randomUUID();
          };
    this._maxBodyBytes =
      opts !== undefined && opts.maxBodyBytes !== undefined ? opts.maxBodyBytes : 1048576;
    this._allowedOrigins = [];
    this._originsConfigured = opts !== undefined && opts.allowedOrigins !== undefined;
    if (this._originsConfigured && opts !== undefined && opts.allowedOrigins !== undefined) {
      const allowed = opts.allowedOrigins;
      for (let i = 0; i < allowed.length; i++) {
        this._allowedOrigins.push(allowed[i]);
      }
    }
    this._sessions = [];
    this._activeSessionIds = [];
    this._closed = false;
    this._enc = new TextEncoder();
    // One sink per transport: server-side progress/log broadcasts fan out to
    // this transport's open SSE sessions.
    this._sink = server.registerSink((json: string): void => {
      this._fanout(json);
    });
  }

  _fanout(json: string): void {
    const frame = encodeSseEvent(json, null, null);
    for (let i = 0; i < this._sessions.length; i++) {
      const s = this._sessions[i];
      if (s.open && s.push !== null) {
        s.push(frame);
      }
    }
  }

  _makeSessionId(): string {
    const id = this._sessionId();
    if (!validSessionId(id)) {
      throw new Error("MCP session ids must be non-empty visible ASCII (0x21-0x7e)");
    }
    return id;
  }

  _newHttpSession(): string {
    const id = this._makeSessionId();
    this._activeSessionIds.push(id);
    return id;
  }

  _hasHttpSession(id: string): boolean {
    for (let i = 0; i < this._activeSessionIds.length; i++) {
      if (this._activeSessionIds[i] === id) {
        return true;
      }
    }
    return false;
  }

  _dropHttpSession(id: string): boolean {
    for (let i = 0; i < this._activeSessionIds.length; i++) {
      if (this._activeSessionIds[i] === id) {
        this._activeSessionIds.splice(i, 1);
        for (let j = this._sessions.length - 1; j >= 0; j--) {
          const stream = this._sessions[j];
          if (stream.id === id) {
            if (stream.end !== null) {
              try {
                stream.end();
              } catch {
                // A client-cancelled stream may already be closing.
              }
            }
            this._dropSession(stream);
          }
        }
        return true;
      }
    }
    return false;
  }

  _sessionHeader(req: Request): string | null {
    const value = req.headers.get(SESSION_HEADER);
    return value === null || value === "" ? null : value;
  }

  _unknownSession(sessionId: string): Response {
    return new Response(JSON.stringify({ error: "Session not found" }), {
      status: 404,
      headers: { "content-type": JSON_CT, [SESSION_HEADER]: sessionId },
    });
  }

  async handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    return this._server.handleRequest(req);
  }

  // Transport-seam progress push: sessionId targets one session, null
  // broadcasts to all open sessions on this transport.
  async pushProgress(sessionId: string | null, n: JsonRpcRequest): Promise<void> {
    const frame = encodeSseEvent(JSON.stringify(n), null, null);
    for (let i = 0; i < this._sessions.length; i++) {
      const s = this._sessions[i];
      if (s.open && s.push !== null && (sessionId === null || s.id === sessionId)) {
        s.push(frame);
      }
    }
  }

  async close(): Promise<void> {
    if (this._closed) {
      return;
    }
    this._closed = true;
    this._sink.open = false;
    for (let i = 0; i < this._sessions.length; i++) {
      const s = this._sessions[i];
      s.open = false;
      if (s.end !== null) {
        s.end();
      }
      s.push = null;
      s.end = null;
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }

  // The common case: app.post("/mcp", StreamableHttpTransport.route(server)).
  // One transport per route() call; progress still reaches SSE sessions on
  // sibling transports because the broadcast registry lives on the Server.
  static route(server: Server, opts?: StreamableHttpOpts): (req: Request) => Promise<Response> {
    const t = new StreamableHttpTransport(server, opts);
    return function (req: Request): Promise<Response> {
      return t.handle(req);
    };
  }

  _originAllowed(req: Request): boolean {
    const origin = req.headers.get("origin");
    if (origin === null) {
      return true;
    }
    if (this._originsConfigured) {
      for (let i = 0; i < this._allowedOrigins.length; i++) {
        if (this._allowedOrigins[i] === origin) {
          return true;
        }
      }
      return false;
    }
    return loopbackOrigin(origin);
  }

  async handle(req: Request): Promise<Response> {
    if (!this._originAllowed(req)) {
      return new Response(JSON.stringify({ error: "Origin not allowed" }), {
        status: 403,
        headers: { "content-type": JSON_CT },
      });
    }
    const protocolVersion = req.headers.get(PROTOCOL_HEADER);
    if (protocolVersion !== null && protocolVersion !== PROTOCOL_VERSION) {
      return new Response(JSON.stringify({ error: "Unsupported MCP protocol version" }), {
        status: 400,
        headers: { "content-type": JSON_CT },
      });
    }
    const method = String(req.method).toUpperCase();
    if (method === "POST") {
      return this._post(req);
    }
    if (method === "GET") {
      return this._get(req);
    }
    if (method === "DELETE") {
      return this._delete(req);
    }
    return methodNotAllowed("POST, GET, DELETE");
  }

  async _post(req: Request): Promise<Response> {
    const body = await req.text();
    const byteLen = this._enc.encode(body).length;
    let rpcReq: JsonRpcRequest | null = null;
    let parseError: unknown = null;
    let responseOnlyPost = false;
    if (byteLen <= this._maxBodyBytes) {
      let raw: unknown = null;
      let syntactic = true;
      try {
        raw = JSON.parse(body);
      } catch {
        syntactic = false;
      }
      try {
        if (syntactic && parseResponseValue(raw) !== null) {
          responseOnlyPost = true;
        } else {
          rpcReq = parseBody(body);
        }
      } catch (e) {
        parseError = e;
      }
    }
    const headerSession = this._sessionHeader(req);
    if (headerSession !== null && !this._hasHttpSession(headerSession)) {
      return this._unknownSession(headerSession);
    }
    let sessionId: string | null = headerSession;
    if (
      sessionId === null &&
      rpcReq !== null &&
      rpcReq.method === "initialize" &&
      byteLen <= this._maxBodyBytes
    ) {
      sessionId = this._newHttpSession();
    }
    if (byteLen > this._maxBodyBytes) {
      const headers: { [k: string]: string } = { "content-type": JSON_CT };
      if (sessionId !== null) {
        headers[SESSION_HEADER] = sessionId;
      }
      return new Response(JSON.stringify({ error: "Payload Too Large" }), {
        status: 413,
        headers: headers,
      });
    }
    if (responseOnlyPost) {
      // Reverse-channel responses are control-plane input, not invocations.
      // This server does not yet originate server-to-client requests, so an
      // unsolicited response is accepted and ignored per Streamable HTTP.
      return emptyResponse(202, sessionId);
    }
    if (rpcReq === null) {
      return jsonResponse(errorFor(null, parseError), 400, sessionId);
    }
    const res = await this.handleRequest(rpcReq);
    if (res === null || isNotification(rpcReq)) {
      // Notifications and response-only posts get 202 Accepted, no body.
      return emptyResponse(202, sessionId);
    }
    return jsonResponse(res, 200, sessionId);
  }

  _delete(req: Request): Promise<Response> {
    const sessionId = this._sessionHeader(req);
    if (sessionId === null) {
      return Promise.resolve(
        new Response(JSON.stringify({ error: "Expected " + SESSION_HEADER }), {
          status: 400,
          headers: { "content-type": JSON_CT },
        }),
      );
    }
    if (!this._dropHttpSession(sessionId)) {
      return Promise.resolve(this._unknownSession(sessionId));
    }
    return Promise.resolve(emptyResponse(202, sessionId));
  }

  _get(req: Request): Promise<Response> {
    const headerSession = this._sessionHeader(req);
    if (headerSession !== null && !this._hasHttpSession(headerSession)) {
      return Promise.resolve(this._unknownSession(headerSession));
    }
    // Sessionless event streams remain useful for stateless/test servers;
    // initialize-created clients send their logical id and share it here.
    const sessionId = headerSession === null ? this._makeSessionId() : headerSession;
    if (!this._allowSseGet) {
      return Promise.resolve(methodNotAllowed("POST, DELETE"));
    }
    const session = new SseSession(sessionId);
    this._sessions.push(session);
    const enc = this._enc;
    const rs = new ReadableStream<Uint8Array>({
      start(c: ReadableStreamDefaultController<Uint8Array>): void {
        session.push = function (data: string): void {
          c.enqueue(enc.encode(data));
        };
        session.end = function (): void {
          c.close();
        };
      },
      cancel: (): void => {
        this._dropSession(session);
      },
    });
    return Promise.resolve(
      new Response(rs, {
        status: 200,
        headers: {
          "content-type": SSE_CT,
          "cache-control": "no-cache, no-transform",
          "x-accel-buffering": "no",
          [SESSION_HEADER]: sessionId,
        },
      }),
    );
  }

  _dropSession(session: SseSession): void {
    session.open = false;
    session.push = null;
    session.end = null;
    for (let i = 0; i < this._sessions.length; i++) {
      if (this._sessions[i] === session) {
        this._sessions.splice(i, 1);
        return;
      }
    }
  }
}
