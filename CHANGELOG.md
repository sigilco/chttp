# Changelog

## Unreleased

<!-- release:start -->
## 0.8.0

### Features

- **@chttp/acp:** Initial release: ACP client (JSON-RPC 2.0, protocol version 1) in the scriptc subset - AcpClient over newline-delimited stdio with StdioTransport, bidirectional reverse-request dispatch (session/request_permission, fs/*, terminal/*, elicitation/create), capability negotiation helpers (buildClientCapabilities, agentSupports*), and JSON-RPC envelope helpers. ELF smoke drives a real agent over pipes: initialize, session/new, prompt with update notification and permission reverse-request, and cancellation.
<!-- release:end -->

## 0.7.0

### Features

- **@chttp/mcp:** Serve MCP spec 2026-07-28 next to 2025-06-18. Each revision is an adapter in `src/spec/`, and the new `spec` option (`"auto"`, a tag or a list) picks which are served. Modern requests get `server/discover`, `resultType`, cache hints and error -32022 for unsupported versions.

## 0.6.0

### Features

- **@chttp/mcp:** Add server-initiated Streamable HTTP requests through `server.request(sessionId, ...)`, with client-side reverse responses on both HTTP transports, JSON-RPC correlation, timeouts, and error propagation.
- **@chttp/mcp:** Add resumable standalone SSE streams behind the `EventStore` seam: store-before-write persistence, `Last-Event-ID` replay, bounded `MemoryEventStore`, one active stream per session, and server `retry:` guidance. Clients reconnect with the cursor, discard rejected cursors, and start a new initialize session after session expiry.
- **@chttp/mcp:** Complete the client session lifecycle around initialize-created `Mcp-Session-Id` state, negotiated protocol-version headers, session `DELETE`, 404 recovery, bare GET SSE streams, incremental SSE/chunked decoding, and `callToolRaw()` for relays that must preserve foreign result fields verbatim.

### Fixes

- **@chttp/router, @chttp/unplugin:** Match non-ASCII and percent-encoded static route segments consistently in runtime and lowered dispatch, including case-insensitive percent triplets in generated matchers. Correct the fetchShim host guidance and bench adapters for real request bodies and repeated `Set-Cookie` headers.

### MCP Streamable HTTP limits

- The server implementation does not produce SSE streams on individual POST responses; request-related server traffic uses the standalone GET stream. POST-stream resumability is therefore outside the event store.
- Distributed deployments need sticky routing and a durable custom `EventStore`; the included `MemoryEventStore` is process-local.
- JSON-RPC batching remains rejected, and `Accept` negotiation is not fully enforced. See `packages/mcp/docs/streamable-http-coverage.md` for the exact coverage matrix.

## 0.5.0

### Features

- **@chttp/mcp:** Add `StdioTransport` (line-delimited JSON-RPC over stdin/stdout, with progress frames and a pure `handleLine` core) and make `JsonRpcResponse.id` nullable so parse-error envelopes on `id: null` no longer abort inside a scriptc build.
- **@chttp/mcp:** Add `Symbol.asyncDispose` to `StdioClientTransport` so it works with `await using`; it delegates to `close()`, matching `Client` and `StreamableHttpTransport`.
- **@chttp/router:** Add `c.rawJson(s)` to send an already-serialised JSON string with `application/json` and a content-length, skipping the stringify pass.

### Fixes

- **@chttp/unplugin:** Answer `c.rawJson('<literal>')` handlers from the static-send fast path, like `c.json`, `c.text` and `c.html` literals.

## 0.4.1

### Fixes

- **@chttp/router:** Type the adopted-body read callback as unknown and narrow instead of naming DOM ReadableStreamReadResult, so scriptc typechecks the router when a program reaches it through @chttp/router/src
- **@chttp/router:** fix(router): `route("/", sub)` now mounts the sub-app at the root instead of registering double-slash paths (`//health`) that 404 on every request. A `"/"` prefix collapses to `""` before `mountRoutes` concatenation, matching Hono behavior.

## 0.4.0

### Features

- **@chttp/auth, @chttp/mcp:** Move `@chttp/auth` and `@chttp/mcp` into the chttp monorepo from sigilco/cutils (where they shipped as 0.2.0). Both packages join the fixed versioning group and publish at chttp's shared version going forward. No source changes in the move — session/JWT/OAuth/CSRF/TOTP primitives and the JSON-RPC 2.0 MCP server land as-is, with gates wired into `scripts/scriptc-gate.sh` and docs pages added to the site nav.
- **@chttp/html:** Add `page(head, body)` full-document shell and `IsrPage` revalidate cache: the pages/SSG/ISR slice of issue #14. SSG is render-once-at-startup; ISR re-renders lazily after the TTL (blocking semantics, no background refresh). See `examples/pages`.
- **@chttp/mcp:** Typed client on a new `./client` subpath (`@chttp/mcp/client`): `Client` plus `toolDef`/`resourceDef`/`promptDef` schema-first descriptors that register on the server via `server.toolDef`, three transports (`fetch`, `node:net`/`node:tls` HTTP/1.1+SSE for the ELF path, stdio), `callTool`/`call`/`listTools`/`readResource`/`getPrompt`, progress-notification handlers, and `JsonRpcError` passthrough. Ported from sigilco/cutils PR #19.
- **@chttp/router, @chttp/stream, @chttp/unplugin:** feat(router): Web Standards generated-dispatch arm (GenFetch/withFetchDispatch, contract v4) + fetch emitter in unplugin; @chttp/stream streams through FetchResponseSink as a real ReadableStream
- **@chttp/router:** feat(ctx): typed `c.res` response view on both surfaces — `.status`, `.header(name)`, `.headers` (plus `statusCode`/`nodeRes()` escape hatches for the Node surface). `use()` middleware now also wraps the notFound chain, and `c.req.url` reports the absolute URL on `app.fetch` (Hono parity for hono/logger's outbound `-->` line).
- **@chttp/router:** feat(router): lite Node fetch bridge (issue #89) — `app.fetchBridge()`/`app.serveFetch()` drive the fetch dispatch arm over `LiteRequest` (`WebReqView` over `IncomingMessage`) and `LiteResponse` (a `FetchResponseSink` writing straight to `ServerResponse`), skipping per-request undici `Request`/`Headers`/`Response` construction; `WebReqView.headers` narrows to the structural `WebHeadersView`. `c.req.raw` on the lite surface returns the `LiteRequest`; `lite.request()` materializes a real undici `Request` lazily for `fetch(c.req.raw)`-style consumers. Bench: `chttp-fetch-lite-node` runs at 86–101% of `chttp-node` vs the undici bridge's 50–56% (bench/RESULTS-v2.md).
- **@chttp/router:** fetch(app.fetch) passthrough contract: capture the Web Request into c.req.raw, adopt handler-returned Response objects (incl. streams), and stop eager body buffering on undeclared routes
- **@chttp/router:** Typed HTTP client at `@chttp/router/client`: `createClient(baseUrl)` + `get`/`post`/`put`/`patch`/`delete`/`request` over a minimal HTTP/1.1 transport on `node:net`/`node:tls` — no `fetch`, so the same source compiles into an app ELF. `ClientInput<P>` checks `params` keys against `ParamKey<P>` on Node.js (`.d.ts` surface only — compiled apps bind a `ClientCore` receiver and get the concrete signatures); response types are caller-declared per call. One request per connection (`Connection: close`), chunked responses decoded, no redirects/streaming in v1.
- **@chttp/ws:** feat(ws): post-merge audit hardening for issue #13 — `allowOrigin` exact-match allowlist (403), `Sec-WebSocket-Key` base64/16-byte format check, peer close-reason UTF-8 validation (1007); `upgradeHandler()` catches a throwing dispatch and destroys the socket; `UpgradeFn` re-exported

### Fixes

- **@chttp/mcp, @chttp/val:** Fix Standard Schema v1 type compatibility for the mcp+val pairing (sigilco/cutils#27): `StdProps.version` is now the literal `1`, each concrete schema class merges a `StdTyped<I, O>` interface so `InferInput`/`InferOutput` resolve real types in `tool()` handlers, and `toJsonSchema`/`toOpenApiSchema` accept the `{"~standard": unknown}` structural minimum instead of requiring `VSchema`. In `@chttp/mcp`, response/listing records are built from `{}` open records or single full literals so expanding writes survive scriptc lowering of the packed dist. `pnpm smoke:pack` now packs `@chttp/mcp`, type-checks the pairing under tsc, and runs tools/list + tools/call through `Server.handleRequest` on the built ELF.
- **@chttp/router:** fix(req): `c.req.header(name)` no longer crashes on absent headers in single-graph (vendored/program-code) scriptc builds — `_headers`/`_headersDistinct` are probed with `hasOwnProperty` before indexing instead of a bare record read that throws "record has no key".
- **@chttp/router, @chttp/unplugin:** empty-body responses send no content-type (Hono parity); default text/plain charset is UTF-8
- **@chttp/static:** Add an end-to-end ELF smoke (serve + SPA + embedded) so runtime-only fences on older scriptc versions can't slip through

## 0.3.0

The Web Standards release: `app.fetch(req, env?, ctx?) → Promise<Response>` is now the canonical entry, multipart/form-data uploads ship as a per-route opt-in, and the compiled ELF is healthy again under scriptc 0.3.x.

**If you are on v0.2.0 or v0.2.1 and have tried to `scriptc build` your app, you hit SC9001** ("live dynFrom of unsupported type httpReq") and, behind it, a runtime-broken ELF (`c.json is not a function` — vercel-labs/scriptc#963). v0.3.0 fixes both, with one caveat: the SC9001 fix covers two of three known sites — a third site in the `ReqView` constructor's URL read is still open ([#62](https://github.com/sigilco/chttp/issues/62)) and will land in v0.2.3.

**`app.fetch` is JS-runtime-only in v0.3.0** — Cloudflare Workers, Deno Deploy, Bun, Vercel Edge, Netlify Edge, Supabase, and Node via `app.handler()`. The router compiles to a working ELF (the `app.handler` Node path and multipart dispatch are ELF-verified), but the real WHATWG `Request` boundary is not constructible under scriptc yet; the ELF seam is the `fetchShim` primitive. Hold for the next release if you want `app.fetch` inside the binary.

Companion utility packages that work with chttp and the scriptc subset — `@cutils/sqlite`, `@chttp/cache`, `@chttp/mcp` — live in [sigilco/cutils](https://github.com/sigilco/cutils).

### Features

- **@chttp/router:** Add the Web Standards `app.fetch(req, env?, ctx?) → Promise<Response>` surface. `app.handler()` is now a thin Node adapter around it. New Ctx additions: `c.set` / `c.get` for request-scoped vars, `c.req.raw` exposing the inbound `Request`, and `c.header(name, value, { append: true })` for multi-value headers. New `App.use(path, ...mw)` overload for Hono-style path-scoped middleware. The `ResponseSink` abstraction in `packages/router/src/sink.ts` is the single seam that lets the same chain produce either a `ServerResponse` write (Node) or a Web `Response` finalization (Workers, Deno Deploy, Bun, Vercel Edge, Netlify Edge, Supabase, Service Worker). Both surfaces compile to a native ELF; the `bench/apps/chttp-fetch.ts` gate is the new scriptc subset check. This commit also includes the SC9001 fix (see `fix-sc9001.md`): `ReqView` now materializes `raw.headers` and `raw.headersDistinct` into Record-typed locals at construction so `header()` reads from Record locals instead of class-typed fields on `IncomingMessage`. The change is needed on the app.fetch commit because the partial fix for `headers` was already there (commit `0305d62`); the `headersDistinct` arm was left in the prior state and fences scriptc 0.3.x with "live dynFrom of unsupported type httpReq".
- **@chttp/router, @chttp/unplugin:** Multipart uploads: per-route multipart option parses the stream at dispatch (memoryStorage/diskStorage, streaming maxFileBytes/maxFiles/maxFieldBytes -> 413), c.req.file/field/files/fields; unplugin declines declared-multipart routes (contract v3).

### Fixes

- **@chttp/router:** Fix a runtime failure of the compiled ELF under scriptc 0.3.x (upstream: vercel-labs/scriptc#963). Two root causes, both removed from the router surface. First, generic classes lower to methodless instances: `Ctx<P>` and `ReqView<P>` compile to objects whose fields read but whose every method call throws (`c.json is not a function` on 0.3.1/0.3.2, `rv._setBody is not a function` on 0.3.3). Second, class-typed unions are unrepresentable: `ResponseSink | ServerResponse` and `IncomingMessage | NodeReqStub` cannot sit in constructor or parameter positions, and `typeof x.method === "function"` discrimination demotes method names into `prototypeMethodAccesses`, which removes the fallback entirely. The fix narrows the surface so the same source lowers to a working ELF: - `Ctx`/`ReqView` become non-generic `CtxCore`/`ReqViewCore` classes; `interface Ctx<P> extends CtxCore` plus `const Ctx = CtxCore` aliases keep `new Ctx(...)`, `Ctx` annotations and `Ctx<'/path'>` working under tsc with no source change for users. - The `Ctx` constructor, `_guard` and `_buffer` take a `ResponseSink` only; callers with a raw `ServerResponse` wrap it: `new Ctx(rv, new NodeResponseSink(res))`. `ROUTE_CONTRACT_VERSION` bumps 1→2 and the generated dispatch is regenerated to match. - `ReqViewCore` takes `IncomingMessage | null` plus optional stub arguments; the `app.fetch` arm passes `null` instead of a record union. `c.req.raw` is now `IncomingMessage | null` (`null` on the fetch path). - `ResponseSink` gains `nodeRes(): ServerResponse | null` for sink-flavor reads without casts. ELF-verified under scriptc 0.3.3: `chttp.ts` and `chttp-fast.ts` serve real 200s (`/json`, `/user/42`, `POST /echo`, `/files`, `/missing` 404, `GET /echo` 405), and a fetch-surface probe (`_dispatchPrim` + `FetchResponseSink` + `toResponse()`) serves 200s including `c.set`/`c.get`, append headers and middleware.
- **@chttp/router:** Fix scriptc 0.3.x build fence (SC9001 "live dynFrom of unsupported type httpReq") in `ReqView.header()`. The prior implementation read `this.raw.headersDistinct` through a chained `as unknown as Record<...>` cast on a class-typed field; scriptc 0.3.x cannot lower the indexed field read on the `IncomingMessage` (httpReq) arm of the union and emits SC9001 as an internal compiler error. The fix materializes `raw.headers` and `raw.headersDistinct` into Record-typed locals (`_headers` and `_headersDistinct`) at construction; `header()` reads from these locals, both indexed field reads lower cleanly, and the cost is O(headers) once per request (same as the prior single-value lookups). The same materialization also gives the `app.fetch` Web Standards surface a single shared lookup shape (Web Headers are joined with `, ` per RFC 7230 before `copyHeaders`). **This is a known fence in the published v0.2.0 and v0.2.1 tarballs** (introduced by the 0.2.8→0.3.x scriptc pin bump in commit `273f209`). Consumers on those versions that try to `scriptc build` their app will hit SC9001 on the chttp router. The next release re-enables the `chttp-scriptc` and `chttp-fast-scriptc` bench cells under 0.3.x and unblocks any downstream `scriptc build` of an app that imports `@chttp/router`. No source change is required on the consumer side beyond bumping the @chttp/router version. Defense-in-depth: even if a future scriptc release fixes SC9001 directly, the materialization is the right shape (Record locals + O(headers) copy at construction) and stays. The fix is small (~80 LOC net in `packages/router/src/index.ts`) and backports cleanly onto the v0.2.x line if a backport release is needed. **Partial fix.** This entry fixes two of three known SC9001 sites (`index.ts` `ReqView.header()` `headers` and `headersDistinct` arms). A third site in the `ReqView` constructor's URL read remains open and is tracked in issue #62; it will land in v0.2.3.

## 0.2.1

### Fixes

- **@chttp/router, @chttp/stream, @chttp/ws:** Real TCP backpressure on scriptc 0.3.2. `@chttp/ws` and `@chttp/stream` now route outbound data through a compiled `Writable` wrapper whose `_write` forwards to the socket/response, so `write(): boolean`, `"drain"` and `writableLength` observe the real queue; the per-window byte caps stay as the secondary fail-safe (ws flood still closes 1008). When the wrapper ships inside a statically compiled npm package — where 0.3.2 never pumps a subclassed `_write` — it detects the dead pump at construction and degrades to direct writes, leaving the window cap as the only policy. Requires scriptc >= 0.3.2.
- **@chttp/ws:** ws-echo example adds a `/ffi/{text}` route demonstrating `scriptc --ffi` outbound FFI with a call-scoped callback; see `docs/native.md`.

## 0.2.0

The frontend release: WebSockets, SSE and streaming, HTML rendering and static asset serving join the router, each as its own package that stays 100% static under scriptc. The router gains `c.bytes`, and the upgrade listener is no longer attached by `serve()`, so wire `server.on('upgrade', ...)` yourself if you use `@chttp/ws`. `@chttp/unplugin` can now emit an OpenAPI document from `@chttp/val` schemas.

### Features

- **@chttp/html:** Add @chttp/html: subset-native HTML rendering (escapeHtml, h, html tag) and a node-only jsx-runtime
- **@chttp/router:** router: serve() no longer attaches the upgrade listener; wire server.on(upgrade, ...) in your own program (npm-static compilation stays 100% for every app)
- **@chttp/router:** Add c.bytes(buf, contentType) for binary response bodies
- **@chttp/static:** Add @chttp/static: AssetSource, DiskAssets, EmbeddedAssets and serveStatic with ETag/304, HEAD, precompressed siblings, immutable caching and opt-in SPA fallback
- **@chttp/stream:** Add @chttp/stream: streamSSE, SSEStream and streamText for Server-Sent Events and chunked text, with a pending-bytes cap for slow consumers
- **@chttp/unplugin, @chttp/val:** unplugin: OpenAPI side channel emitting .chttp/routes.openapi.ts from proven @chttp/val schemas; val: toJsonSchema/toOpenApiSchema
- **@chttp/ws:** Add @chttp/ws: WebSocket router, RFC 6455 framing, and WsHandler/WsConn on the router upgrade seam

### Fixes

- **@chttp/val:** Fix runtime import of type-only VSafeResult in parse.ts so the source loads as program code

## 0.1.0

Initial release.

### Features

- **@chttp/router:** minimal async-first HTTP router for `node:http`, zero dependencies, authored in the scriptc compilable subset so the same source compiles to a single native ELF
- **@chttp/val:** schema validation that lowers under scriptc
- **@chttp/unplugin:** build-time route lowering plugin that emits a generated dispatch module
