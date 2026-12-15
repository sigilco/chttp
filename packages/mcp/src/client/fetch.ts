// FetchClientTransport — the Node convenience tier. `fetch` handles the
// HTTP plumbing (keep-alive, TLS, proxies); the socket transport in
// http.ts exists for hosts that want the minimal ELF-oriented socket stack.
// Both lower under scriptc.

import type { JsonRpcRequest, JsonRpcResponse, RequestId } from "../types.ts";
import { JsonRpcError, PARSE_ERROR } from "../errors.ts";
import { HttpTransportError } from "./errors.ts";
import { SseDecoder } from "./sse.ts";
import {
  ClientTransport,
  notificationFromMessage,
  responseFromMessage,
  serverRequestFromMessage,
} from "./types.ts";

const SESSION_HEADER = "mcp-session-id";
const PROTOCOL_HEADER = "mcp-protocol-version";

export interface FetchClientOpts {
  url: string;
  headers?: { [k: string]: string };
  // Opt-in Streamable HTTP resumability: remember SSE event ids, reconnect a
  // dropped standalone stream, and send Last-Event-ID on the replacement GET.
  resumeEvents?: boolean;
  // Delay between resume attempts. Default 1000ms.
  reconnectDelayMs?: number;
}

export class FetchClientTransport extends ClientTransport {
  _url: string;
  _headers: { [k: string]: string };
  _sessionId: string | null;
  _protocolVersion: string | null;

  _abortFn: (() => void) | null;
  _dec: TextDecoder;
  _resumeEvents: boolean;
  _reconnectDelayMs: number;
  _lastEventId: string | null;
  _eventsWanted: boolean;
  _serverRetryMs: number | null;

  constructor(opts: FetchClientOpts) {
    super();
    this._url = opts.url;
    this._headers = opts.headers === undefined || opts.headers === null ? {} : opts.headers;
    this._sessionId = null;
    this._protocolVersion = null;
    this._abortFn = null;
    this._dec = new TextDecoder();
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
    if (this._abortFn !== null) {
      const abort = this._abortFn;
      this._abortFn = null;
      abort();
    }
  }

  request(req: JsonRpcRequest, timeoutMs: number): Promise<JsonRpcResponse> {
    const wantResponse = req.id !== undefined && req.id !== null;
    const wantId: RequestId | null = wantResponse && req.id !== undefined ? req.id : null;
    return this._postWire(req, timeoutMs, wantResponse, wantId);
  }

  respond(res: JsonRpcResponse, timeoutMs: number): Promise<void> {
    return this._respond(res, timeoutMs);
  }

  async _respond(res: JsonRpcResponse, timeoutMs: number): Promise<void> {
    await this._postWire(res, timeoutMs, false, null);
  }

  _writeHeaders(contentType: boolean, accept: string): { [k: string]: string } {
    const headers: { [k: string]: string } = { accept: accept };
    if (contentType) {
      headers["content-type"] = "application/json";
    }
    const keys = Object.keys(this._headers);
    for (let i = 0; i < keys.length; i++) {
      headers[keys[i]] = this._headers[keys[i]];
    }
    if (this._sessionId !== null) {
      headers[SESSION_HEADER] = this._sessionId;
    }
    if (this._protocolVersion !== null) {
      headers[PROTOCOL_HEADER] = this._protocolVersion;
    }
    return headers;
  }

  // One JSON-RPC message. Server-request answers and notifications expect
  // only HTTP acceptance; requests wait for their matching response envelope.
  async _postWire(
    message: unknown,
    timeoutMs: number,
    wantResponse: boolean,
    wantId: RequestId | null,
  ): Promise<JsonRpcResponse> {
    const ac = new AbortController();
    const timer = setTimeout(() => {
      ac.abort();
    }, timeoutMs);
    const res = await fetch(this._url, {
      method: "POST",
      headers: this._writeHeaders(true, "application/json, text/event-stream"),
      body: JSON.stringify(message),
      signal: ac.signal,
    });
    clearTimeout(timer);
    const sid = res.headers.get(SESSION_HEADER);
    if (sid !== null && sid !== "") {
      this._sessionId = sid;
    }
    if (!res.ok) {
      if (res.body !== null) {
        await res.body.cancel().catch(() => undefined);
      }
      throw new HttpTransportError(res.status, "MCP endpoint responded with HTTP " + res.status);
    }
    if (!wantResponse) {
      if (res.body !== null) {
        await res.body.cancel();
      }
      return { jsonrpc: "2.0", id: "", result: {} };
    }
    if (wantId === null) {
      throw new JsonRpcError(PARSE_ERROR, "request id missing");
    }
    const ctRaw = res.headers.get("content-type");
    const ctype = ctRaw === null ? "" : ctRaw;
    if (ctype.indexOf("text/event-stream") >= 0) {
      if (res.body === null) {
        throw new JsonRpcError(PARSE_ERROR, "SSE reply has no body");
      }
      const reader = res.body.getReader();
      const sse = new SseDecoder();
      // Streaming decode is per POST: concurrent requests must not share
      // partial UTF-8 state.
      const dec = new TextDecoder();
      let found: JsonRpcResponse | null = null;
      for (;;) {
        const step = await reader.read();
        if (step.done) {
          break;
        }
        const events = sse.feed(dec.decode(step.value, { stream: true }));
        for (let i = 0; i < events.length; i++) {
          const routed = await this._routeEventData(events[i].data, timeoutMs, wantId);
          if (routed !== null) {
            found = routed;
          }
        }
        if (found !== null) {
          try {
            await reader.cancel();
          } catch {
            // The response is already complete; cancellation is only cleanup.
          }
          return found;
        }
      }
      const tailText = dec.decode();
      if (tailText.length > 0) {
        sse.feed(tailText);
      }
      const tail = sse.end();
      for (let i = 0; i < tail.length; i++) {
        const routed = await this._routeEventData(tail[i].data, timeoutMs, wantId);
        if (routed !== null) {
          found = routed;
        }
      }
      if (found === null) {
        throw new JsonRpcError(PARSE_ERROR, "no response envelope in SSE reply");
      }
      return found;
    }
    const body = await res.text();
    if (res.status === 202 || body.trim().length === 0) {
      throw new JsonRpcError(PARSE_ERROR, "no response envelope in HTTP " + res.status + " reply");
    }
    const parsed = JSON.parse(body) as unknown;
    const found = responseFromMessage(parsed, wantId);
    if (found === null) {
      throw new JsonRpcError(PARSE_ERROR, "response id mismatch");
    }
    return found;
  }

  // Routes one SSE data payload. Server requests are answered recursively
  // through POST; notifications go to handlers; a matching response is
  // returned to the in-flight request loop.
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

  async _routeStreamEventData(data: string, timeoutMs: number): Promise<void> {
    let msg: unknown;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    const serverReq = serverRequestFromMessage(msg);
    if (serverReq !== null) {
      await this._answerServerRequest(serverReq, timeoutMs);
      return;
    }
    const note = notificationFromMessage(msg);
    if (note !== null) {
      this.emitNote(note);
    }
  }

  openEvents(timeoutMs: number): Promise<void> {
    this._eventsWanted = true;
    return this._openEvents(timeoutMs);
  }

  _eventHeaders(): { [k: string]: string } {
    const headers = this._writeHeaders(false, "text/event-stream");
    if (this._lastEventId !== null) {
      headers["last-event-id"] = this._lastEventId;
    }
    return headers;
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
      if (!this._eventsWanted || this._abortFn !== null || this._sessionId === null) {
        return;
      }
      this._openEvents(timeoutMs).catch(() => {
        this._scheduleEventsReconnect(timeoutMs);
      });
    }, delayMs);
  }

  async _openEvents(timeoutMs: number): Promise<void> {
    if (this._abortFn !== null) {
      return;
    }
    const ac = new AbortController();
    let aborted = false;
    this._abortFn = function (): void {
      aborted = true;
      ac.abort();
    };
    let res: Response;
    try {
      res = await fetch(this._url, {
        method: "GET",
        headers: this._eventHeaders(),
        signal: ac.signal,
      });
    } catch (e) {
      if (!aborted) {
        this._abortFn = null;
      }
      throw e;
    }
    if (!res.ok || res.body === null) {
      this._abortFn = null;
      if (res.status === 404) {
        this._emitSessionExpired();
      }
      if (res.status === 400 && this._lastEventId !== null) {
        // A stale or evicted cursor cannot become valid by retrying it. Drop
        // it so the resume scheduler's next attempt reopens a fresh stream.
        this._lastEventId = null;
      }
      throw new JsonRpcError(PARSE_ERROR, "events stream refused: HTTP " + res.status);
    }
    const reader = res.body.getReader();
    const sse = new SseDecoder();
    const dec = this._dec;
    // Detached pump: resolves once headers are accepted, then feeds events
    // to handlers until close() aborts or the server ends the stream.
    const pump = async (): Promise<void> => {
      try {
        for (;;) {
          const step = await reader.read();
          if (step.done) {
            break;
          }
          const events = sse.feed(dec.decode(step.value, { stream: true }));
          this._noteSseRetry(sse);
          for (let i = 0; i < events.length; i++) {
            if (events[i].id !== null) {
              this._lastEventId = events[i].id;
            }
            await this._routeStreamEventData(events[i].data, timeoutMs);
          }
        }
        const tailText = dec.decode();
        if (tailText.length > 0) {
          sse.feed(tailText);
          this._noteSseRetry(sse);
        }
        const tail = sse.end();
        this._noteSseRetry(sse);
        for (let i = 0; i < tail.length; i++) {
          if (tail[i].id !== null) {
            this._lastEventId = tail[i].id;
          }
          await this._routeStreamEventData(tail[i].data, timeoutMs);
        }
      } catch {
        // Abort-driven teardown lands here.
      }
      if (!aborted && this._abortFn !== null) {
        this._abortFn = null;
        this._scheduleEventsReconnect(timeoutMs);
      }
    };
    void pump();
  }

  close(): Promise<void> {
    return this._close();
  }

  async _close(): Promise<void> {
    this._eventsWanted = false;
    this._lastEventId = null;
    this._serverRetryMs = null;
    if (this._abortFn !== null) {
      this._abortFn();
      this._abortFn = null;
    }
    if (this._sessionId !== null) {
      try {
        const res = await fetch(this._url, {
          method: "DELETE",
          headers: this._writeHeaders(false, "*/*"),
        });
        if (res.body !== null) {
          await res.body.cancel();
        }
      } catch {
        // Session termination is best-effort; servers may answer 405.
      }
      this._sessionId = null;
    }
  }
}
