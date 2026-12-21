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
import {
  errorFor,
  errorResponse,
  isNotification,
  parseBody,
  parseResponseValue,
} from "../jsonrpc.ts";
import {
  SUPPORTED_PROTOCOL_VERSIONS,
  Server,
  type ReverseSinkEntry,
  type SinkEntry,
} from "../server.ts";
import type {
  EventReplaySend,
  JsonRpcRequest,
  JsonRpcResponse,
  StreamableHttpOpts,
  Transport,
} from "../types.ts";
import { encodeSseEvent, encodeSseRetry } from "./sse.ts";

const JSON_CT = "application/json";
const SSE_CT = "text/event-stream; charset=utf-8";
const SESSION_HEADER = "mcp-session-id";
const PROTOCOL_HEADER = "mcp-protocol-version";

function headerVersionSupported(v: string): boolean {
  for (let i = 0; i < SUPPORTED_PROTOCOL_VERSIONS.length; i++) {
    if (SUPPORTED_PROTOCOL_VERSIONS[i] === v) {
      return true;
    }
  }
  return false;
}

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
  _reverseSink: ReverseSinkEntry;
  _closed: boolean;
  _enc: TextEncoder;
  _allowedOrigins: string[];
  _originsConfigured: boolean;
  _storeEvent: ((streamId: string, messageJson: string) => Promise<string>) | null;
  _replayEventsAfter:
    | ((lastEventId: string, send: EventReplaySend) => Promise<string | null>)
    | null;
  _retryIntervalMs: number | null;
  _queueSessionIds: string[];
  _queueJsons: string[];
  _queueEventIds: (string | null)[];
  _queueShouldStore: boolean[];
  _queueResolves: ((value: boolean) => void)[];
  _queueRejects: ((error: unknown) => void)[];
  _queueRunning: boolean;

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
    this._queueSessionIds = [];
    this._queueJsons = [];
    this._queueEventIds = [];
    this._queueShouldStore = [];
    this._queueResolves = [];
    this._queueRejects = [];
    this._queueRunning = false;
    this._closed = false;
    this._enc = new TextEncoder();
    // One sink per transport: server-side progress/log broadcasts fan out to
    // this transport's open SSE sessions.
    this._sink = server.registerSink((json: string): void => {
      this._fanout(json);
    });
    this._reverseSink = server.registerReverseChannel(
      (sessionId: string, req: JsonRpcRequest): Promise<boolean> => {
        return this._deliverServerRequest(sessionId, req);
      },
    );
    const eventStore =
      opts !== undefined && opts.eventStore !== undefined && opts.eventStore !== null
        ? opts.eventStore
        : null;
    if (eventStore === null) {
      this._storeEvent = null;
      this._replayEventsAfter = null;
    } else {
      // Store closures rather than the function-bearing user object itself;
      // function-bearing records are outside the scriptc class-field subset.
      this._storeEvent = function (streamId: string, messageJson: string): Promise<string> {
        return eventStore.storeEvent(streamId, messageJson);
      };
      this._replayEventsAfter = function (
        lastEventId: string,
        send: EventReplaySend,
      ): Promise<string | null> {
        return eventStore.replayEventsAfter(lastEventId, send);
      };
    }
    this._retryIntervalMs =
      opts !== undefined && opts.retryIntervalMs !== undefined ? opts.retryIntervalMs : null;
  }

  _findOpenSession(sessionId: string): SseSession | null {
    for (let i = 0; i < this._sessions.length; i++) {
      const s = this._sessions[i];
      if (s.id === sessionId && s.open && s.push !== null) {
        return s;
      }
    }
    return null;
  }

  _writeRawEventForId(sessionId: string, json: string, eventId: string | null): boolean {
    const session = this._findOpenSession(sessionId);
    if (session === null) {
      return false;
    }
    if (session.push !== null) {
      try {
        session.push(encodeSseEvent(json, null, eventId));
      } catch {
        this._dropSession(session);
        return false;
      }
    }
    return true;
  }

  // Serializes event writes per transport. Event-store latency otherwise
  // reorders concurrent fan-out even though each individual write is stored
  // before it is pushed. Replayed frames share the same queue with
  // shouldStore=false so replay cannot recursively duplicate its own events.
  _enqueueEvent(
    sessionId: string,
    json: string,
    eventId: string | null,
    shouldStore: boolean,
  ): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      this._queueSessionIds.push(sessionId);
      this._queueJsons.push(json);
      this._queueEventIds.push(eventId);
      this._queueShouldStore.push(shouldStore);
      this._queueResolves.push(resolve);
      this._queueRejects.push(reject);
      void this._drainEventQueue();
    });
  }

  async _drainEventQueue(): Promise<void> {
    if (this._queueRunning) {
      return;
    }
    this._queueRunning = true;
    while (this._queueSessionIds.length > 0) {
      const sessionId = this._queueSessionIds[0];
      const json = this._queueJsons[0];
      const eventId = this._queueEventIds[0];
      const shouldStore = this._queueShouldStore[0];
      const resolve = this._queueResolves[0];
      const reject = this._queueRejects[0];
      this._queueSessionIds.splice(0, 1);
      this._queueJsons.splice(0, 1);
      this._queueEventIds.splice(0, 1);
      this._queueShouldStore.splice(0, 1);
      this._queueResolves.splice(0, 1);
      this._queueRejects.splice(0, 1);
      try {
        if (shouldStore) {
          resolve(await this._writeEventForId(sessionId, json));
        } else {
          resolve(this._writeRawEventForId(sessionId, json, eventId));
        }
      } catch (e) {
        reject(e);
      }
    }
    this._queueRunning = false;
  }

  _queueEventForId(sessionId: string, json: string): Promise<boolean> {
    return this._enqueueEvent(sessionId, json, null, true);
  }

  _queueReplayForId(sessionId: string, json: string, eventId: string): Promise<boolean> {
    return this._enqueueEvent(sessionId, json, eventId, false);
  }

  // Writes one standalone-stream event. With an event store, persistence is
  // intentionally store-before-write: a disconnected client can replay the
  // event after reconnecting with Last-Event-ID, matching the reference SDK's
  // resumability ordering. Push failures are treated as a disconnect, not as
  // a store failure.
  async _writeEventForId(sessionId: string, json: string): Promise<boolean> {
    let eventId: string | null = null;
    if (this._storeEvent !== null) {
      eventId = await this._storeEvent(sessionId, json);
    }
    const session = this._findOpenSession(sessionId);
    if (session === null) {
      return eventId !== null;
    }
    let wrote = false;
    if (session.push !== null) {
      try {
        session.push(encodeSseEvent(json, null, eventId));
        wrote = true;
      } catch {
        this._dropSession(session);
      }
    }
    return eventId !== null || wrote;
  }

  _addUniqueId(ids: string[], id: string): void {
    let found = false;
    for (let i = 0; i < ids.length; i++) {
      if (ids[i] === id) {
        found = true;
      }
    }
    if (!found) {
      ids.push(id);
    }
  }

  _fanout(json: string): void {
    const ids: string[] = [];
    for (let i = 0; i < this._sessions.length; i++) {
      if (this._sessions[i].open) {
        this._addUniqueId(ids, this._sessions[i].id);
      }
    }
    // Offline initialized sessions are included only when an event store can
    // retain the event for replay; otherwise the write reports false and is
    // ignored for this notification fanout.
    if (this._storeEvent !== null) {
      for (let i = 0; i < this._activeSessionIds.length; i++) {
        this._addUniqueId(ids, this._activeSessionIds[i]);
      }
    }
    for (let i = 0; i < ids.length; i++) {
      void this._queueEventForId(ids[i], json).catch(() => undefined);
    }
  }

  async _deliverServerRequest(sessionId: string, req: JsonRpcRequest): Promise<boolean> {
    if (!this._hasHttpSession(sessionId)) {
      return false;
    }
    return this._queueEventForId(sessionId, JSON.stringify(req));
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
  // broadcasts to all open sessions on this transport. Stored delivery keeps
  // the same session scoping when resumability is enabled.
  async pushProgress(sessionId: string | null, n: JsonRpcRequest): Promise<void> {
    const json = JSON.stringify(n);
    if (sessionId !== null) {
      await this._queueEventForId(sessionId, json);
      return;
    }
    const ids: string[] = [];
    for (let i = 0; i < this._sessions.length; i++) {
      if (this._sessions[i].open) {
        this._addUniqueId(ids, this._sessions[i].id);
      }
    }
    for (let i = 0; i < ids.length; i++) {
      await this._queueEventForId(ids[i], json);
    }
  }

  async close(): Promise<void> {
    if (this._closed) {
      return;
    }
    this._closed = true;
    this._sink.open = false;
    this._reverseSink.open = false;
    const sessions: SseSession[] = [];
    for (let i = 0; i < this._sessions.length; i++) {
      sessions.push(this._sessions[i]);
    }
    for (let i = 0; i < sessions.length; i++) {
      const s = sessions[i];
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
    if (protocolVersion !== null && !headerVersionSupported(protocolVersion)) {
      // Modern clients recognise the JSON-RPC error and retry with a version
      // from `supported`; legacy clients just see a 400.
      const body = errorResponse(null, -32022, "Unsupported protocol version: " + protocolVersion, {
        supported: SUPPORTED_PROTOCOL_VERSIONS.slice(),
      });
      return new Response(JSON.stringify(body), {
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
    let wireResponse: JsonRpcResponse | null = null;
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
        if (syntactic) {
          wireResponse = parseResponseValue(raw);
        }
        if (syntactic && wireResponse !== null) {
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
      // Matching responses resolve Server.request waiters; unsolicited ones
      // are still accepted and ignored per Streamable HTTP.
      if (wireResponse !== null && sessionId !== null) {
        this._server._receiveReverseResponse(wireResponse, sessionId);
      }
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

  async _get(req: Request): Promise<Response> {
    const headerSession = this._sessionHeader(req);
    if (headerSession !== null && !this._hasHttpSession(headerSession)) {
      return this._unknownSession(headerSession);
    }
    if (!this._allowSseGet) {
      return methodNotAllowed("POST, DELETE");
    }
    // Sessionless event streams remain useful for stateless/test servers;
    // initialize-created clients send their logical id and share it here.
    const sessionId = headerSession === null ? this._makeSessionId() : headerSession;
    if (this._findOpenSession(sessionId) !== null) {
      return new Response(
        JSON.stringify({
          error: "Conflict: only one standalone SSE stream is allowed per session",
        }),
        { status: 409, headers: { "content-type": JSON_CT, [SESSION_HEADER]: sessionId } },
      );
    }
    const session = new SseSession(sessionId);
    this._sessions.push(session);
    const enc = this._enc;
    const transport = this;
    const rs = new ReadableStream<Uint8Array>({
      start(c: ReadableStreamDefaultController<Uint8Array>): void {
        session.push = function (data: string): void {
          c.enqueue(enc.encode(data));
        };
        session.end = function (): void {
          try {
            c.close();
          } catch {
            // Close is idempotent from the transport's point of view; the
            // controller may already be closed or errored by the client.
          }
          transport._dropSession(session);
        };
      },
      cancel: (): void => {
        this._dropSession(session);
      },
    });
    if (this._retryIntervalMs !== null && session.push !== null) {
      session.push(encodeSseRetry(this._retryIntervalMs));
    }

    // Resumability is opt-in through eventStore. Replays are written before
    // the response is returned; because the transport stores events as JSON
    // text, replay can copy the payload verbatim and attach the original
    // opaque event id without deserialize/serialize drift.
    const lastEventId = req.headers.get("last-event-id");
    if (lastEventId !== null && lastEventId !== "" && this._replayEventsAfter !== null) {
      const sendReplay: EventReplaySend = (eventId: string, messageJson: string): Promise<void> => {
        return this._queueReplayForId(sessionId, messageJson, eventId).then(() => undefined);
      };
      let replayStreamId: string | null = null;
      let replayFailed = false;
      try {
        replayStreamId = await this._replayEventsAfter(lastEventId, sendReplay);
      } catch {
        replayFailed = true;
      }
      if (replayFailed || replayStreamId === null || replayStreamId !== sessionId) {
        if (session.end !== null) {
          try {
            session.end();
          } catch {
            // The controller may already be closed while an error response is formed.
          }
        }
        this._dropSession(session);
        return new Response(JSON.stringify({ error: "Cannot resume from Last-Event-ID" }), {
          status: 400,
          headers: { "content-type": JSON_CT, [SESSION_HEADER]: sessionId },
        });
      }
    }

    return new Response(rs, {
      status: 200,
      headers: {
        "content-type": SSE_CT,
        "cache-control": "no-cache, no-transform",
        "x-accel-buffering": "no",
        [SESSION_HEADER]: sessionId,
      },
    });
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
