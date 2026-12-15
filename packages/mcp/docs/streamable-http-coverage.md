# Streamable HTTP coverage

What `@chttp/mcp` implements of the [Streamable HTTP transport](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#streamable-http), and what remains outside scope.

## Covered

- Single `POST` endpoint accepting one JSON-RPC message per request (`Content-Type: application/json` implied; the body is read as text).
- `200 application/json` response envelopes for requests; `202 Accepted` + empty body for notifications and response-only posts.
- `400` with a JSON-RPC error envelope (`-32700` parse, `-32600` invalid request, including batches) for malformed input.
- Standalone `GET` SSE stream carrying server notifications and server-initiated requests.
- Server-initiated requests through `server.request(sessionId, method, params?, opts?)`. Responses posted by the client are correlated by JSON-RPC id and session; unsolicited or cross-session responses are acknowledged and ignored.
- SSE resumability when `eventStore` is configured: store-before-write event persistence, opaque event ids, replay from `Last-Event-ID`, and `400` for unknown, evicted, or cross-session cursors. `MemoryEventStore` is included as a bounded in-memory implementation. Event writes are serialized so asynchronous store latency cannot reorder a stream.
- SSE retry guidance through `retryIntervalMs`; the package's fetch and socket clients use a server's `retry:` value when reconnecting with `resumeEvents: true`.
- One standalone SSE stream per session; concurrent streams receive `409`.
- `Mcp-Session-Id` created on `initialize`, stable across later requests, validated when supplied (`404` for an unknown id), and terminated with `DELETE` (`202`; open SSE streams close). Generated ids are enforced as visible ASCII.
- Stateless requests with no session header remain supported for compatibility with simple servers/clients.
- DNS-rebinding protection: `Origin` is validated on every endpoint request. By default browser-style origins must be loopback; `allowedOrigins` supplies an exact-match allowlist for non-local deployments.
- `405` for other methods (with `Allow`), `413` over the body cap.
- `MCP-Protocol-Version` validated when supplied; unsupported versions get `400` (absent remains backward-compatible).

## Not covered

| Spec feature                            | Status                                                                                                                                                                     |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SSE stream opened per request on `POST` | The server answers POST requests as JSON. The client can consume reverse traffic on POST SSE streams for interoperability, but this server does not produce those streams. |
| Resumability for POST response streams  | Events are scoped to the standalone stream/session. POST response streams are outside the resumability store.                                                              |
| Distributed session/store coordination  | Session state is in-memory per transport instance. `MemoryEventStore` is process-local; multi-replica deployments need sticky routing plus a durable custom `EventStore`.  |
| Batched JSON-RPC requests               | `-32600` by design (one message per POST).                                                                                                                                 |
| `Accept` header negotiation             | Not inspected; requests do not require the dual Accept value.                                                                                                              |

The `sessionId` option lets a host inject its own ID generator (default `node:crypto` `randomUUID`). `EventStore` is the extension point for durable storage, eviction policy, stream partitioning, and replication.
