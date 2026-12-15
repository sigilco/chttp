# Client — `@chttp/mcp/client`

A typed MCP client for the same JSON-RPC 2.0 surface the server package
implements. Type-safety comes from schema-first descriptors, not codegen:
a `ToolDef<I,O>` pairs a name with optional `StandardSchemaV1` validators
for its input and output, and `client.call(def, args)` validates both
sides through the `schema["~standard"].validate` seam.

```ts
import { Client, FetchClientTransport, toolDef } from "@chttp/mcp/client";
import * as v from "@chttp/val";

const addTodo = toolDef(
  "add_todo",
  v.object({ text: v.string() }),
  v.object({ id: v.string() }),
);

const client = new Client({
  name: "my-app",
  version: "1.0.0",
  transport: new FetchClientTransport({ url: "https://mcp.example.com/" }),
});

await client.connect();
const out = await client.call(addTodo, { text: "ship it" }); // -> { id: string }
```

## Descriptors

`toolDef(name, input?, output?)`, `resourceDef(uri, output?, opts?)`, and
`promptDef(name, args?, output?)` build the records. The same `ToolDef`
registers on the server — `server.toolDef(def, handler)` or the `tool()`
helper's descriptor overload — so one definition drives both sides:

```ts
server.toolDef(addTodo, async (input) => {
  const row = db.insert(input.text);
  return { id: row.id }; // validated against def.output
});
```

## Client surface

- `connect()` — `initialize` + `notifications/initialized`, returns the
  server's `InitializeResult`. Opens the notification stream when
  `onNotification`/`onProgress` handlers are registered.
- `call(def, args)` — validate args → `tools/call` → reject on
  `isError` (`ClientToolError`) → validate `structuredContent ?? result`.
- `callTool(name, args)` — the untyped escape hatch, returns the normalized
  `CallToolResult` (`content`, `structuredContent`, `isError`, `_meta`).
- `callToolRaw(name, args)` — returns the `tools/call` result record
  untouched, preserving MCP extension fields for relays such as ACP.
- `listTools`/`listResources`/`listPrompts`, `readResource(uri | def)`,
  `getPrompt(name | def, args)`, `ping`, `setLogLevel`.
- `onNotification(h)` / `onProgress(h)` — progress notifications route to
  the progress handlers; everything else lands on `onNotification`.
- `onServerRequest(h)` — answers server-initiated JSON-RPC requests (for
  example `ping`, `roots/list`, `sampling/createMessage`, or
  `elicitation/create`). Without a handler the transport answers standard
  `ping` successfully and other methods with `-32601` rather than leaving
  the server waiting.
- `close()` / `Symbol.asyncDispose()` — try/finally, no `using`
  (engines floor). Streamable HTTP transports also send best-effort session
  `DELETE` when the server issued a session id.

JSON-RPC errors pass through as `JsonRpcError`; non-2xx HTTP endpoint
failures throw `HttpTransportError` (a `JsonRpcError` subclass carrying
`status`). Client-side schema rejections throw `ClientValidationError`
(`code: "E_CLIENT_VALIDATION"`, issues serialized on `issuesJson`).

## Transports

All three implement `ClientTransport` — subclass it to plug in a
proprietary channel:

- `FetchClientTransport` — `fetch` POST, incremental SSE response decoding
  through `res.body.getReader()` so reverse requests can be answered while
  the response stream is still open. Node path.
- `HttpClientTransport` — minimal HTTP/1.1 POST over `node:net` /
  `node:tls` (`connection: close`, one socket per request) plus incremental
  chunked/SSE decoding. This is the ELF path — every construct lowers.
- `StdioClientTransport` — NDJSON over `node:child_process` spawn.
  Node-only (spawn lowers, but a child-process pipeline is meaningless
  in a self-contained ELF; kept out of the ELF smoke on purpose).

`mcp-session-id` is captured from the first response and echoed on later
requests as an opaque token. After a successful initialize handshake the
HTTP transports also echo the negotiated `mcp-protocol-version`. A `404`
for that session clears the stale state, starts a new initialize session,
and retries the rejected request once, as Streamable HTTP requires. The same
reinitialization runs when the reconnecting standalone events stream discovers
the expiry. Reverse requests arriving either on a POST's SSE response stream or
on the standalone GET events stream are answered through the transport's
reverse channel (another POST for HTTP, stdin for stdio). Registering
`onServerRequest` opens the standalone stream when the server supports it;
a `405` there is tolerated because a server may send reverse traffic on
POST response streams instead.

`FetchClientTransport` and `HttpClientTransport` accept two resumability
options:

```ts
new FetchClientTransport({
  url,
  resumeEvents: true,
  reconnectDelayMs: 1000,
});
```

With `resumeEvents`, a closed standalone events stream is opened again.
The client remembers the last SSE event id and sends it as `Last-Event-ID`
on the reconnect. A server-sent SSE `retry:` field overrides
`reconnectDelayMs` for later reconnects. If the server rejects the cursor
with `400` (unknown or evicted), the client drops it and the next retry
opens a fresh stream rather than repeating the same cursor forever. Without
an event store on the server, the stream reconnects but missed events are
not replayed.

```ts
client.onServerRequest(async (req) => {
  if (req.method === "ping") {
    return { jsonrpc: "2.0", id: req.id ?? null, result: {} };
  }
  throw new JsonRpcError(-32601, "Method not found");
});
```
