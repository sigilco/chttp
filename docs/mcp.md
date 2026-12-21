# @chttp/mcp

Model Context Protocol server (JSON-RPC 2.0, spec revisions 2026-07-28 and 2025-06-18, dual-era) authored in the scriptc-compilable subset — the same source builds to a JS package with `tsc` and lowers into a native ELF with `scriptc build`. Zero runtime dependencies.

```ts
import { Server, StreamableHttpTransport, tool } from "@chttp/mcp";
import * as v from "@chttp/val";

const server = new Server({
  name: "my-server",
  version: "0.1.0",
  emitJsonSchema: (s) => v.toJsonSchema(s),
});

tool(server, "add", v.object({ a: v.number(), b: v.number() }), async (i) =>
  String(i.a + i.b),
);

export default { fetch: StreamableHttpTransport.route(server) };
```

## What it does

- `Server` — `tool`/`resource`/`prompt` registration plus `handleRequest(JsonRpcRequest)` covering the full MCP method table (`initialize`, `ping`, `tools/list`, `tools/call`, `resources/*`, `prompts/*`, `notifications/*`, `logging/setLevel`, `completion/complete`).
- Two injected seams: validation runs through `schema["~standard"].validate` (any [Standard Schema](https://standardschema.dev) validator — `@chttp/val`, valibot, zod); JSON Schema emission is an adapter you pass (`emitJsonSchema`), so no schema code ships in the package.
- Auto-wrap ladder for tool returns: strings become text blocks, plain objects become dual `content` + `structuredContent`, a full `CallToolResult` passes through, thrown errors become `isError` results.
- `StreamableHttpTransport` — POST JSON-RPC plus an SSE stream (`GET ?stream=progress`) carrying `notifications/progress`/`notifications/message` while tools run.
- Progress + log notifications through a server-level sink registry (`ctx.progress`, `ctx.log`, `logging/setLevel` severity filter).
- `@chttp/mcp/client` — typed client on a `./client` subpath: `Client` + `toolDef`/`resourceDef`/`promptDef` schema-first descriptors (the same `ToolDef` registers on `server.toolDef`), three transports (`fetch`, `node:net`/`node:tls` HTTP/1.1+SSE for the ELF path, stdio), `callTool`/`call`/`listTools`/`readResource`/`getPrompt`, progress notification handlers, `JsonRpcError` passthrough.

## Docs

Per-package pages live under [`packages/mcp/docs/`](https://github.com/sigilco/chttp/tree/main/packages/mcp/docs): integration, schema seams, transports, the client, Streamable-HTTP coverage (what v1 does and deliberately skips), the auto-wrap ladder, and scriptc-subset authoring notes. Examples: [`packages/mcp/examples/todo-mcp`](https://github.com/sigilco/chttp/tree/main/packages/mcp/examples/todo-mcp) and [`examples/integrations/mcp-stdio`](https://github.com/sigilco/chttp/tree/main/examples/integrations/mcp-stdio).

## Status

v0.1.0. Covers spec revisions 2025-06-18 and 2026-07-28 for tools/resources/prompts + streamable-HTTP POST/SSE. Sessions, resumability, batching, roots/sampling/elicitation, and a packaged stdio transport are out of scope by design — see `docs/streamable-http-coverage.md`.


## Spec 2026-07-28 (dual-era)

The server speaks both eras on one endpoint. A request carrying `_meta["io.modelcontextprotocol/protocolVersion"]` is served statelessly per the modern revision; an `initialize` request selects the legacy 2025-06-18 behavior.

- `server/discover` returns `supportedVersions`, `capabilities`, `instructions`, `ttlMs`, `cacheScope` and `_meta["io.modelcontextprotocol/serverInfo"]`. It works with or without per-request meta, so it doubles as the stdio backward-compatibility probe.
- Modern results carry `resultType: "complete"` and the server info in `_meta`. List and read results also carry `ttlMs` and `cacheScope`, set with the `cacheTtlMs` (default 0) and `cacheScope` (default `"private"`) server options.
- An unsupported per-request version, or `MCP-Protocol-Version` header over HTTP, returns error `-32022` with `data.supported`.
- In modern mode `initialize`, `ping` and `logging/setLevel` return method-not-found (removed by the spec).

Not implemented yet: `subscriptions/listen`, multi round-trip requests (`input_required`), the tasks extension, and the `Mcp-Method`/`Mcp-Name` header checks.
