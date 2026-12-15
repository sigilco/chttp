# Streamable HTTP coverage

What `@chttp/mcp` v1 implements of the [Streamable HTTP transport](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#streamable-http) — and what it deliberately leaves out.

## Covered

- Single `POST` endpoint accepting one JSON-RPC message per request (`Content-Type: application/json` implied; the body is read as text).
- `200 application/json` response envelopes for requests; `202 Accepted` + empty body for notifications and responses-only posts.
- `400` with a JSON-RPC error envelope (`-32700` parse, `-32600` invalid request — including batches, which are out of scope) for malformed input.
- `GET` SSE stream carrying `notifications/progress` and `notifications/message` while a tool runs (`ctx.progress`, `ctx.log`).
- Response-only posts (`jsonrpc`/`id`/`result` or `error`, no `method`) accepted with `202`; they are ignored because the server does not yet originate reverse requests.
- `Mcp-Session-Id` created on `initialize`, stable across later requests, validated when supplied (`404` for an unknown id), and terminated with `DELETE` (`202`; open SSE streams close).
- Stateless requests with no session header remain supported for compatibility with simple servers/clients.
- DNS-rebinding protection: `Origin` is validated on every endpoint request. By default browser-style origins must be loopback; `allowedOrigins` supplies an exact-match allowlist for non-local deployments.
- `405` for other methods (with `Allow`), `413` over the body cap.
- `MCP-Protocol-Version` validated when supplied; unsupported versions get `400` (absent remains backward-compatible).

## NOT covered in v1 (set-but-unused / explicit scope cut)

| Spec feature                                           | Status                                                                  |
| ------------------------------------------------------ | ----------------------------------------------------------------------- |
| Server-initiated requests                              | Response-only posts accepted/ignored; no server reverse-request API yet |
| SSE resumability (`Last-Event-ID`, event `id:` replay) | No event IDs emitted, no resumable stream store                         |
| SSE stream opened per-request on `POST`                | Progress goes only to sessions opened via the standalone `GET` stream   |
| Batched JSON-RPC requests                              | `-32600` by design (method-per-request)                                 |
| `Accept` header negotiation                            | Not inspected; requests do not require the dual Accept value            |

The `sessionId` option lets a host inject its own ID generator (default `node:crypto` `randomUUID`). Session state is in-memory per transport instance; multi-replica deployments need sticky routing or a custom transport/store.
