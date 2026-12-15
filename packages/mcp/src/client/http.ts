// HttpClientTransport — Streamable-HTTP client over the minimal socket
// HTTP/1.1 stack in sock.ts. The same code is authored for Node and the
// scriptc-compiled ELF path.
//
// One socket per request (`Connection: close`). Unlike a read-to-EOF client,
// SSE POST responses are decoded incrementally so server-initiated requests
// can be answered before the final response envelope arrives.

import { Socket } from "node:net";
import type { JsonRpcRequest, JsonRpcResponse, RequestId } from "../types.ts";
import { JsonRpcError, PARSE_ERROR } from "../errors.ts";
import { HttpTransportError } from "./errors.ts";
import { SseDecoder, decodeSseEvents, type SseEvent } from "./sse.ts";
import {
  ChunkedDecoder,
  connectTarget,
  httpRequest,
  parseHttpTarget,
  type HttpTarget,
} from "./sock.ts";
import {
  ClientTransport,
  notificationFromMessage,
  responseFromMessage,
  serverRequestFromMessage,
  type NotificationHandler,
} from "./types.ts";

const SESSION_HEADER = "mcp-session-id";
const PROTOCOL_HEADER = "mcp-protocol-version";
const HEAD_END = new Uint8Array([13, 10, 13, 10]);

export interface HttpClientOpts {
  // Endpoint URL, e.g. "http://localhost:8080/mcp". May include a path.
  url: string;
  // TLS certificate verification. Default true; set false for self-signed
  // dev servers.
  rejectUnauthorized?: boolean;
  // Extra request headers (auth etc.).
  headers?: { [k: string]: string };
  // Opt-in Streamable HTTP resumability: remember SSE event ids, reconnect a
  // dropped standalone stream, and send Last-Event-ID on the replacement GET.
  resumeEvents?: boolean;
  // Delay between resume attempts. Default 1000ms.
  reconnectDelayMs?: number;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function indexOfSeq(buf: Uint8Array, seq: Uint8Array): number {
  for (let i = 0; i + seq.length <= buf.length; i++) {
    let hit = true;
    for (let j = 0; j < seq.length; j++) {
      if (buf[i + j] !== seq[j]) {
        hit = false;
        break;
      }
    }
    if (hit) {
      return i;
    }
  }
  return -1;
}

function errorFromUnknown(err: unknown): Error {
  if (typeof err === "object" && err !== null) {
    const o = err as { [k: string]: unknown };
    if (typeof o["message"] === "string") {
      return new Error(o["message"] as string);
    }
  }
  return new Error(String(err));
}

interface ParsedHead {
  status: number;
  headers: { [k: string]: unknown };
}

function parseHead(bytes: Uint8Array): ParsedHead {
  const dec = new TextDecoder();
  const lines = dec.decode(bytes).split("\r\n");
  const statusLine = lines[0];
  let status = 0;
  const sp = statusLine.indexOf(" ");
  if (sp >= 0) {
    const sp2 = statusLine.indexOf(" ", sp + 1);
    const code = sp2 < 0 ? statusLine.slice(sp + 1) : statusLine.slice(sp + 1, sp2);
    status = Number(code);
  }
  const headers: { [k: string]: unknown } = {};
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].indexOf(":");
    if (c > 0) {
      headers[lines[i].slice(0, c).toLowerCase().trim()] = lines[i].slice(c + 1).trim();
    }
  }
  return { status: status, headers: headers };
}

// Parses a response envelope out of a complete JSON or SSE body. Kept as a
// pure helper for tests and custom integrations; the transport itself uses
// incremental SSE decoding so reverse requests do not deadlock.
export function responseFromBody(
  contentType: string,
  body: string,
  wantId: RequestId,
  onNote: NotificationHandler | null,
): JsonRpcResponse | null {
  if (contentType.indexOf("text/event-stream") >= 0) {
    const events = decodeSseEvents(body);
    let found: JsonRpcResponse | null = null;
    for (let i = 0; i < events.length; i++) {
      let msg: unknown;
      try {
        msg = JSON.parse(events[i].data);
      } catch {
        continue;
      }
      const env = responseFromMessage(msg, wantId);
      if (env !== null) {
        found = env;
      } else {
        const note = notificationFromMessage(msg);
        if (note !== null && onNote !== null) {
          onNote(note);
        }
      }
    }
    return found;
  }
  const trimmed = body.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return responseFromMessage(JSON.parse(trimmed), wantId);
}

// One streaming POST exchange. The class keeps response state out of loose
// function-bearing records and lets socket callbacks feed the SSE decoder as
// bytes arrive.
class StreamingPost {
  _transport: HttpClientTransport;
  _target: HttpTarget;
  _path: string;
  _body: string;
  _headers: { [k: string]: string };
  _timeoutMs: number;
  _rejectUnauthorized: boolean;
  _wantResponse: boolean;
  _wantId: RequestId | null;

  _sock: Socket | null;
  _settled: boolean;
  _resolve: ((r: JsonRpcResponse) => void) | null;
  _reject: ((e: Error) => void) | null;
  _clearTimer: (() => void) | null;
  _headBuf: Uint8Array;
  _headDone: boolean;
  _status: number;
  _headersOut: { [k: string]: unknown };
  _chunked: boolean;
  _chunker: ChunkedDecoder;
  _sse: SseDecoder;
  _dec: TextDecoder;
  _jsonBody: string;
  _found: JsonRpcResponse | null;

  constructor(
    transport: HttpClientTransport,
    target: HttpTarget,
    path: string,
    body: string,
    headers: { [k: string]: string },
    timeoutMs: number,
    rejectUnauthorized: boolean,
    wantResponse: boolean,
    wantId: RequestId | null,
  ) {
    this._transport = transport;
    this._target = target;
    this._path = path;
    this._body = body;
    this._headers = headers;
    this._timeoutMs = timeoutMs;
    this._rejectUnauthorized = rejectUnauthorized;
    this._wantResponse = wantResponse;
    this._wantId = wantId;
    this._sock = null;
    this._settled = false;
    this._resolve = null;
    this._reject = null;
    this._clearTimer = null;
    this._headBuf = new Uint8Array(0);
    this._headDone = false;
    this._status = 0;
    this._headersOut = {};
    this._chunked = false;
    this._chunker = new ChunkedDecoder();
    this._sse = new SseDecoder();
    this._dec = new TextDecoder();
    this._jsonBody = "";
    this._found = null;
  }

  run(): Promise<JsonRpcResponse> {
    return new Promise<JsonRpcResponse>((resolve, reject) => {
      this._resolve = resolve;
      this._reject = reject;
      const timer = setTimeout(() => {
        this._fail(new JsonRpcError(PARSE_ERROR, "socket read timed out"));
      }, this._timeoutMs);
      this._clearTimer = function (): void {
        clearTimeout(timer);
      };
      connectTarget(this._target, this._timeoutMs, this._rejectUnauthorized)
        .then((sock: Socket) => {
          if (this._settled) {
            sock.destroy();
            return;
          }
          this._sock = sock;
          sock.on("data", (chunk: Uint8Array) => {
            try {
              this._feed(chunk);
            } catch (e) {
              this._fail(errorFromUnknown(e));
            }
          });
          sock.on("error", (e: Error) => {
            this._fail(e);
          });
          sock.on("close", () => {
            this._closed();
          });
          this._writeRequest();
        })
        .catch((e) => {
          this._fail(errorFromUnknown(e));
        });
    });
  }

  _writeRequest(): void {
    if (this._sock === null) {
      return;
    }
    const enc = new TextEncoder();
    const payload = enc.encode(this._body);
    let head =
      "POST " +
      this._path +
      " HTTP/1.1\r\nHost: " +
      this._target.host +
      ":" +
      String(this._target.port) +
      "\r\ncontent-type: application/json\r\naccept: application/json, text/event-stream\r\ncontent-length: " +
      String(payload.length) +
      "\r\nconnection: close\r\n";
    const keys = Object.keys(this._headers);
    for (let i = 0; i < keys.length; i++) {
      head += keys[i] + ": " + this._headers[keys[i]] + "\r\n";
    }
    head += "\r\n";
    const headBytes = enc.encode(head);
    const out = new Uint8Array(headBytes.length + payload.length);
    out.set(headBytes, 0);
    out.set(payload, headBytes.length);
    this._sock.write(out);
  }

  _feed(chunk: Uint8Array): void {
    if (this._settled) {
      return;
    }
    if (!this._headDone) {
      this._headBuf = concatBytes(this._headBuf, chunk);
      const idx = indexOfSeq(this._headBuf, HEAD_END);
      if (idx < 0) {
        return;
      }
      const head = parseHead(this._headBuf.slice(0, idx));
      const rest = this._headBuf.slice(idx + 4);
      this._headBuf = new Uint8Array(0);
      this._headDone = true;
      this._status = head.status;
      this._headersOut = head.headers;
      this._transport._captureSession(head.headers);
      if (this._status >= 400) {
        this._fail(
          new HttpTransportError(this._status, "MCP endpoint responded with HTTP " + this._status),
        );
        return;
      }
      const te = head.headers["transfer-encoding"];
      this._chunked = typeof te === "string" && te.toLowerCase().indexOf("chunked") >= 0;
      if (!this._wantResponse) {
        this._succeed({ jsonrpc: "2.0", id: "", result: {} });
        return;
      }
      if (rest.length > 0) {
        this._bodyBytes(rest);
      }
      return;
    }
    this._bodyBytes(chunk);
  }

  _bodyBytes(bytes: Uint8Array): void {
    if (!this._wantResponse || this._settled) {
      return;
    }
    const pieces: Uint8Array[] = [];
    if (this._chunked) {
      const decoded = this._chunker.feed(bytes);
      for (let i = 0; i < decoded.length; i++) {
        pieces.push(decoded[i]);
      }
    } else {
      pieces.push(bytes);
    }
    const ct = this._headersOut["content-type"];
    const isSse = typeof ct === "string" && ct.indexOf("text/event-stream") >= 0;
    for (let i = 0; i < pieces.length; i++) {
      const text = this._dec.decode(pieces[i], { stream: true });
      if (isSse) {
        const events = this._sse.feed(text);
        void this._processEvents(events).catch((e) => {
          this._fail(errorFromUnknown(e));
        });
      } else {
        this._jsonBody += text;
      }
    }
  }

  async _processEvents(events: SseEvent[]): Promise<void> {
    if (this._wantId === null) {
      return;
    }
    for (let i = 0; i < events.length; i++) {
      const routed = await this._transport._routeEventData(
        events[i].data,
        this._timeoutMs,
        this._wantId,
      );
      if (routed !== null) {
        this._found = routed;
        this._succeed(routed);
        return;
      }
    }
  }

  _closed(): void {
    if (this._settled) {
      return;
    }
    if (!this._wantResponse) {
      this._succeed({ jsonrpc: "2.0", id: "", result: {} });
      return;
    }
    if (!this._headDone) {
      this._fail(new JsonRpcError(PARSE_ERROR, "socket closed before response headers"));
      return;
    }
    const tailText = this._dec.decode();
    const ct = this._headersOut["content-type"];
    const isSse = typeof ct === "string" && ct.indexOf("text/event-stream") >= 0;
    if (isSse) {
      if (tailText.length > 0) {
        this._sse.feed(tailText);
      }
      const tail = this._sse.end();
      void this._processEvents(tail)
        .then(() => {
          if (this._found !== null) {
            this._succeed(this._found);
          } else {
            this._fail(new JsonRpcError(PARSE_ERROR, "no response envelope in SSE reply"));
          }
        })
        .catch((e) => {
          this._fail(errorFromUnknown(e));
        });
      return;
    }
    if (tailText.length > 0) {
      this._jsonBody += tailText;
    }
    const trimmed = this._jsonBody.trim();
    if (trimmed.length === 0) {
      this._fail(
        new JsonRpcError(
          PARSE_ERROR,
          "no response envelope in HTTP " + String(this._status) + " reply",
        ),
      );
      return;
    }
    try {
      const env = responseFromMessage(JSON.parse(trimmed), this._wantId);
      if (env === null) {
        this._fail(new JsonRpcError(PARSE_ERROR, "response id mismatch"));
        return;
      }
      this._succeed(env);
    } catch (e) {
      this._fail(errorFromUnknown(e));
    }
  }

  _finishOpen(): void {
    if (this._clearTimer !== null) {
      this._clearTimer();
      this._clearTimer = null;
    }
    if (this._sock !== null) {
      this._sock.destroy();
      this._sock = null;
    }
  }

  _succeed(res: JsonRpcResponse): void {
    if (this._settled) {
      return;
    }
    this._settled = true;
    const resolve = this._resolve;
    this._finishOpen();
    if (resolve !== null) {
      resolve(res);
    }
  }

  _fail(e: Error): void {
    if (this._settled) {
      return;
    }
    this._settled = true;
    const reject = this._reject;
    this._finishOpen();
    if (reject !== null) {
      reject(e);
    }
  }
}

export class HttpClientTransport extends ClientTransport {
  _target: HttpTarget;
  _baseHeaders: { [k: string]: string };
  _sessionId: string | null;
  _protocolVersion: string | null;
  _rejectUnauthorized: boolean;

  _eventsSock: Socket | null;
  _eventsOpen: boolean;
  _resumeEvents: boolean;
  _reconnectDelayMs: number;
  _lastEventId: string | null;
  _eventsWanted: boolean;
  _serverRetryMs: number | null;

  constructor(opts: HttpClientOpts) {
    super();
    this._target = parseHttpTarget(opts.url);
    this._baseHeaders = opts.headers === undefined || opts.headers === null ? {} : opts.headers;
    this._sessionId = null;
    this._protocolVersion = null;
    this._rejectUnauthorized =
      opts.rejectUnauthorized === undefined ? true : opts.rejectUnauthorized;
    this._eventsSock = null;
    this._eventsOpen = false;
    this._resumeEvents = opts.resumeEvents === true;
    this._reconnectDelayMs =
      opts.reconnectDelayMs === undefined ? 1000 : Math.max(1, Math.floor(opts.reconnectDelayMs));
    this._lastEventId = null;
    this._eventsWanted = false;
    this._serverRetryMs = null;
  }

  sessionId(): string | null {
    return this._sessionId;
  }

  setProtocolVersion(version: string): void {
    this._protocolVersion = version;
  }

  clearSession(): void {
    this._sessionId = null;
    this._protocolVersion = null;
    this._lastEventId = null;
    this._eventsWanted = false;
    this._serverRetryMs = null;
    this._eventsOpen = false;
    if (this._eventsSock !== null) {
      this._eventsSock.destroy();
      this._eventsSock = null;
    }
  }

  _captureSession(headers: { [k: string]: unknown }): void {
    const sid = headers[SESSION_HEADER];
    if (typeof sid === "string" && sid.length > 0) {
      this._sessionId = sid;
    }
  }

  _writeHeaders(): { [k: string]: string } {
    const headers: { [k: string]: string } = {};
    const keys = Object.keys(this._baseHeaders);
    for (let i = 0; i < keys.length; i++) {
      headers[keys[i]] = this._baseHeaders[keys[i]];
    }
    if (this._sessionId !== null) {
      headers[SESSION_HEADER] = this._sessionId;
    }
    if (this._protocolVersion !== null) {
      headers[PROTOCOL_HEADER] = this._protocolVersion;
    }
    return headers;
  }

  // Overrides must be non-async (async overrides hit the vtable fence,
  // SC1090); the work lives in the streaming exchange.
  request(req: JsonRpcRequest, timeoutMs: number): Promise<JsonRpcResponse> {
    const wantResponse = req.id !== undefined && req.id !== null;
    const wantId: RequestId | null = wantResponse && req.id !== undefined ? req.id : null;
    const post = new StreamingPost(
      this,
      this._target,
      this._target.path,
      JSON.stringify(req),
      this._writeHeaders(),
      timeoutMs,
      this._rejectUnauthorized,
      wantResponse,
      wantId,
    );
    return post.run();
  }

  respond(res: JsonRpcResponse, timeoutMs: number): Promise<void> {
    return this._respond(res, timeoutMs);
  }

  async _respond(res: JsonRpcResponse, timeoutMs: number): Promise<void> {
    const post = new StreamingPost(
      this,
      this._target,
      this._target.path,
      JSON.stringify(res),
      this._writeHeaders(),
      timeoutMs,
      this._rejectUnauthorized,
      false,
      null,
    );
    await post.run();
  }

  // Routes one SSE data payload shared by POST response streams and the GET
  // events stream. Matching responses return; other traffic is handled here.
  async _routeEventData(
    data: string,
    timeoutMs: number,
    wantId: RequestId,
  ): Promise<JsonRpcResponse | null> {
    let msg: unknown;
    try {
      msg = JSON.parse(data);
    } catch {
      return null;
    }
    const serverReq = serverRequestFromMessage(msg);
    if (serverReq !== null) {
      await this._answerServerRequest(serverReq, timeoutMs);
      return null;
    }
    const note = notificationFromMessage(msg);
    if (note !== null) {
      this.emitNote(note);
      return null;
    }
    return responseFromMessage(msg, wantId);
  }

  async _routeStreamEvents(events: SseEvent[], timeoutMs: number): Promise<void> {
    for (let i = 0; i < events.length; i++) {
      if (events[i].id !== null) {
        this._lastEventId = events[i].id;
      }
      let msg: unknown;
      try {
        msg = JSON.parse(events[i].data);
      } catch {
        continue;
      }
      const serverReq = serverRequestFromMessage(msg);
      if (serverReq !== null) {
        await this._answerServerRequest(serverReq, timeoutMs);
        continue;
      }
      const note = notificationFromMessage(msg);
      if (note !== null) {
        this.emitNote(note);
      }
    }
  }

  // Long-lived standalone GET stream: a second socket feeding an
  // incremental SSE decoder.
  openEvents(timeoutMs: number): Promise<void> {
    this._eventsWanted = true;
    return this._openEvents(timeoutMs);
  }

  _noteSseRetry(sse: SseDecoder): void {
    const retry = sse.retryMs();
    if (retry !== null) {
      this._serverRetryMs = retry;
    }
  }

  _scheduleEventsReconnect(timeoutMs: number): void {
    if (!this._resumeEvents || !this._eventsWanted) {
      return;
    }
    const delayMs = this._serverRetryMs === null ? this._reconnectDelayMs : this._serverRetryMs;
    setTimeout(() => {
      if (!this._eventsWanted || this._eventsOpen || this._sessionId === null) {
        return;
      }
      this._openEvents(timeoutMs).catch(() => {
        this._scheduleEventsReconnect(timeoutMs);
      });
    }, delayMs);
  }

  async _openEvents(timeoutMs: number): Promise<void> {
    if (this._eventsOpen) {
      return;
    }
    this._eventsOpen = true;
    let sock: Socket;
    try {
      sock = await connectTarget(this._target, timeoutMs, this._rejectUnauthorized);
    } catch (e) {
      this._eventsOpen = false;
      throw e;
    }
    this._eventsSock = sock;
    const enc = new TextEncoder();
    let head =
      "GET " +
      this._target.path +
      " HTTP/1.1\r\nHost: " +
      this._target.host +
      ":" +
      String(this._target.port) +
      "\r\naccept: text/event-stream\r\n";
    const extra = this._writeHeaders();
    if (this._lastEventId !== null) {
      extra["last-event-id"] = this._lastEventId;
    }
    const keys = Object.keys(extra);
    for (let i = 0; i < keys.length; i++) {
      head += keys[i] + ": " + extra[keys[i]] + "\r\n";
    }
    head += "\r\n";
    sock.write(enc.encode(head));

    const sse = new SseDecoder();
    const bodyDec = new TextDecoder();
    const chunker = new ChunkedDecoder();
    let headBuf: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
    let headDone = false;
    let headAccepted = false;
    let chunked = false;
    let resolveHead: (() => void) | null = null;
    let rejectHead: ((e: Error) => void) | null = null;
    const headReady = new Promise<void>((resolve, reject) => {
      resolveHead = resolve;
      rejectHead = reject;
    });
    const finishHead = (): void => {
      if (resolveHead !== null) {
        resolveHead();
        resolveHead = null;
        rejectHead = null;
      }
    };
    const failHead = (e: Error): void => {
      if (rejectHead !== null) {
        rejectHead(e);
        resolveHead = null;
        rejectHead = null;
      }
    };
    const feedSseText = (text: string): void => {
      if (text.length > 0) {
        const events = sse.feed(text);
        this._noteSseRetry(sse);
        void this._routeStreamEvents(events, timeoutMs).catch(() => undefined);
      }
    };
    let streamFinished = false;
    const finishEvents = (destroySocket: boolean): void => {
      if (streamFinished) {
        return;
      }
      streamFinished = true;
      if (!headDone) {
        failHead(new JsonRpcError(PARSE_ERROR, "events socket closed before response headers"));
      }
      this._eventsOpen = false;
      if (this._eventsSock === sock) {
        this._eventsSock = null;
      }
      feedSseText(bodyDec.decode());
      const tail = sse.end();
      this._noteSseRetry(sse);
      void this._routeStreamEvents(tail, timeoutMs).catch(() => undefined);
      if (headAccepted) {
        this._scheduleEventsReconnect(timeoutMs);
      }
      if (destroySocket) {
        sock.destroy();
      }
    };
    const feedBodyBytes = (bytes: Uint8Array): void => {
      if (chunked) {
        const pieces = chunker.feed(bytes);
        for (let i = 0; i < pieces.length; i++) {
          feedSseText(bodyDec.decode(pieces[i], { stream: true }));
        }
        if (chunker.done()) {
          finishEvents(true);
        }
      } else {
        feedSseText(bodyDec.decode(bytes, { stream: true }));
      }
    };
    sock.on("data", (chunk: Uint8Array) => {
      if (!headDone) {
        headBuf = concatBytes(headBuf, chunk);
        const idx = indexOfSeq(headBuf, HEAD_END);
        if (idx < 0) {
          return;
        }
        const head = parseHead(headBuf.slice(0, idx));
        const rest = headBuf.slice(idx + 4);
        headBuf = new Uint8Array(0);
        headDone = true;
        this._captureSession(head.headers);
        if (head.status < 200 || head.status >= 300) {
          if (head.status === 404) {
            this._emitSessionExpired();
          }
          if (head.status === 400 && this._lastEventId !== null) {
            // A stale or evicted cursor cannot become valid by retrying it.
            this._lastEventId = null;
          }
          failHead(
            new HttpTransportError(head.status, "events stream refused: HTTP " + head.status),
          );
          sock.destroy();
          return;
        }
        headAccepted = true;
        finishHead();
        const te = head.headers["transfer-encoding"];
        chunked = typeof te === "string" && te.toLowerCase().indexOf("chunked") >= 0;
        if (rest.length > 0) {
          feedBodyBytes(rest);
        }
        return;
      }
      feedBodyBytes(chunk);
    });
    sock.on("error", (e: Error) => {
      if (!headDone) {
        failHead(e);
      }
    });
    sock.on("close", () => {
      finishEvents(false);
    });
    await headReady;
  }

  close(): Promise<void> {
    return this._close();
  }

  async _close(): Promise<void> {
    this._eventsWanted = false;
    this._lastEventId = null;
    this._serverRetryMs = null;
    this._eventsOpen = false;
    if (this._eventsSock !== null) {
      this._eventsSock.destroy();
      this._eventsSock = null;
    }
    if (this._sessionId !== null) {
      try {
        await httpRequest(
          this._target,
          "DELETE",
          this._target.path,
          null,
          this._writeHeaders(),
          5000,
          this._rejectUnauthorized,
        );
      } catch {
        // Session termination is best-effort; servers may answer 405.
      }
      this._sessionId = null;
    }
  }
}
