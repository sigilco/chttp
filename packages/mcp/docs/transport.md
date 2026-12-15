# Transports

## StreamableHttpTransport

```ts
const transport = new StreamableHttpTransport(server);
const route = StreamableHttpTransport.route(server, opts); // -> (req) => Promise<Response>
```

- `POST` — JSON-RPC request body → `200` JSON-RPC response, `202` + empty body for notifications and response-only control posts, `400` + `-32700`/`-32600` envelope for malformed input, `413` over `maxBodyBytes` (default 1 MB).
- `GET` — opens the standard standalone SSE stream carrying server notifications and server-initiated requests. `allowSseGet: false` → `405`. The legacy `?stream=progress` query remains accepted for compatibility.
- `DELETE` — terminates an initialize-created `Mcp-Session-Id` (`202`), closes its open SSE streams, and returns `404` for an unknown id. Stateless requests without a session header remain supported.
- Other methods → `405` with `Allow: POST, GET, DELETE`.
- `Mcp-Session-Id` is created on `initialize`, stable while the session is live, and validated when supplied. Generated ids are enforced as non-empty visible ASCII.
- Server-initiated requests are written to the session's standalone SSE stream and correlated with the client's response-only POST. A response for an unknown or cross-session id is still acknowledged with `202` and ignored, as required for control-plane posts.

## Server-initiated requests

```ts
const result = await server.request(
  sessionId,
  "roots/list",
  {},
  { timeoutMs: 5000 },
);
```

`server.request` allocates a JSON-RPC id, sends the request through every open reverse-capable transport until one accepts it, and resolves with the client's `result`. Error envelopes reject as `JsonRpcError`; the default timeout is 30 seconds. The method throws when no transport can reach the session.

The HTTP transport accepts a session when it is initialized, even if its SSE stream is temporarily disconnected. With no event store the request must write to a live stream. With an event store it can be retained while disconnected and replayed after reconnect.

## SSE resumability

Resumability is opt-in:

```ts
import { MemoryEventStore, StreamableHttpTransport } from "@chttp/mcp";

const transport = new StreamableHttpTransport(server, {
  eventStore: new MemoryEventStore(1024),
  retryIntervalMs: 1000,
});
```

`EventStore` is the durable seam:

```ts
interface EventStore {
  storeEvent(streamId: string, messageJson: string): Promise<string>;
  replayEventsAfter(
    lastEventId: string,
    send: (eventId: string, messageJson: string) => Promise<void>,
  ): Promise<string | null>;
}
```

Messages are canonical JSON text and event ids are opaque strings. The transport stores an event before writing it, so a disconnect during the write cannot lose a stored frame. A reconnecting client sends `Last-Event-ID`; the store replays later events for that stream and returns the stream id. Replay for a different session, an unknown cursor, or a cursor evicted by the store is rejected with `400`. `MemoryEventStore` is bounded and process-local; production stores can use the same interface for durable or replicated storage.

`retryIntervalMs` emits an SSE `retry:` field when a stream opens. The package's fetch and socket clients use that server guidance for their reconnect delay when `resumeEvents: true`; otherwise `reconnectDelayMs` applies (default 1000 ms).

Only one standalone SSE stream may be open for a session at a time. A concurrent `GET` for the same session receives `409`.

For DNS-rebinding protection, a present `Origin` header is validated before the method dispatch. The default allows only loopback HTTP(S) origins (`localhost`, `127.0.0.1`, `[::1]`, any port); non-browser clients without `Origin` pass. Non-local deployments pass `allowedOrigins: ["https://exact-origin.example"]` — exact matches only, and an empty array rejects every origin.

A supplied `MCP-Protocol-Version` must be `2025-06-18`; unsupported values get `400`. As allowed for backwards compatibility, requests without the header are still accepted.

- The transport only _consumes_ `url`/`method`/`headers`/`body`; it does not construct `Request` itself. Request construction is the host edge, keeping the transport small under scriptc.

## StdioTransport

```ts
const transport = new StdioTransport(server);
await transport.serve(); // resolves when stdin closes and in-flight requests have answered
```

Line-delimited JSON-RPC, the MCP stdio shape: one message per stdin line, one response line on stdout per request, nothing for notifications. Malformed JSON answers `-32700` and a bad envelope `-32600`, both on `id: null`; a handler failure answers on the request id. Requests run concurrently, so responses can arrive out of order (match on `id`). `ctx.progress(...)` and `ctx.log(...)` notifications are written to stdout as their own lines. stdout carries protocol frames only; log to stderr.

`handleLine(line)` is the pure core (line in, line out or `null`) for tests and custom wiring. `serve()` is the readline glue, which lowers under scriptc (`process.stdin.on("data")` does not).

## Progress fan-out

`ctx.progress(...)` and `ctx.log(...)` inside a handler serialize through `progressNotification`/`logNotification` and fan out to every sink registered on the server via `registerSink`. `StreamableHttpTransport` registers one such sink and routes frames to open SSE sessions: `pushProgress(sessionId, n)` targets a session, `pushProgress(null, n)` broadcasts. Progress is a side channel — the `tools/call` response itself never carries it.

## SSE encoder

`encodeSseEvent(data, event, id)`, `encodeSseComment(text)`, `encodeSseRetry(ms)` produce spec-shaped frames (`data:` lines split on `\n`/`\r\n`/`\r`, `event:`/`id:`/`retry:` fields, comments as `: text`). Newlines in `event`/`id` are stripped to one line (header-injection guard).

## The `Transport` interface

```ts
interface Transport {
  handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null>;
  pushProgress?(sessionId: string | null, notification: JsonRpcRequest): Promise<void>;
  close?(): Promise<void>;
}
```

`StdioTransport` and `StreamableHttpTransport` implement it. Example: [`examples/integrations/mcp-stdio/`](../../examples/integrations/mcp-stdio/). `StreamableHttpTransport` also implements `AsyncDisposable` (`await using` closes all sessions + the sink).
