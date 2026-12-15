# Transports

## StreamableHttpTransport

```ts
const transport = new StreamableHttpTransport(server);
const route = StreamableHttpTransport.route(server, opts); // -> (req) => Promise<Response>
```

- `POST` — JSON-RPC request body → `200` JSON-RPC response, `202` + empty body for notifications and response-only control posts, `400` + `-32700`/`-32600` envelope for malformed input, `413` over `maxBodyBytes` (default 1 MB).
- `GET` — opens the standard standalone SSE stream carrying `notifications/progress` and `notifications/message`. `allowSseGet: false` → `405`. The legacy `?stream=progress` query remains accepted for compatibility.
- `DELETE` — terminates an initialize-created `Mcp-Session-Id` (`202`), closes its open SSE streams, and returns `404` for an unknown id. Stateless requests without a session header remain supported.
- Other methods → `405` with `Allow: POST, GET, DELETE`.
- `Mcp-Session-Id` is created on `initialize`, stable while the session is live, and validated when supplied. Generated ids are enforced as non-empty visible ASCII. The server does not yet originate server-to-client requests, so response-only posts are accepted but ignored (see [streamable-http-coverage.md](streamable-http-coverage.md)).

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
