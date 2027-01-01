# acp AGENTS.md

`@chttp/acp` — Agent Client Protocol client (JSON-RPC 2.0, protocol version 1) in the scriptc compilable subset. Same subset rules as the root AGENTS.md, plus the constraints discovered while authoring this package:

- **Standard Schema is a local twin, not an import.** `import type { StandardSchemaV1 } from "@standard-schema/spec"` is refused by scriptc (SC2013, "looks minified"). `src/types.ts` declares a structural twin; the package stays a dev-dep so test files can type-check fixtures against the real spec. The ACP client itself does not validate through it yet — the twin exists for API symmetry with `@chttp/mcp` and for future boundary validation.
- **Reverse-request handlers erase `=> unknown`.** A declared `Promise<T>` on the registered handler records `(u, u) => Promise<erased T>` on the value and fails at the erased call site. Handlers are typed `(params) => unknown`; the dispatcher awaits the unknown result. Callers can write sync or async handlers.
- **Handler slots live in class fields.** Function-bearing records can't live in class fields, so each reverse-request handler is its own typed class member (`_permHandler`, `_fsReadHandler`, ...), never a `{ [method]: fn }` record.
- **No `MaybePromise` / union returns.** `T | Promise<T>` is SC2009 — the reverse-request dispatcher awaits whatever the handler returns; the public handler types say `unknown`.
- **No `instanceof Error`.** Error messages are read structurally (`typeof e.message === "string"`).
- **Class instances can't cross module boundaries.** The client stores the transport as a base `Transport` class member; a class returned from another module has its field reads and method calls refused under scriptc, so the base class carries `emitNote`/`emitReverse`/`sendResponse`.
- **Async methods can't override base-class methods** (SC1090 — the vtable can't spawn fibers). Overrides must be non-async and delegate to a private async `_x`. `StdioTransport.request` is therefore a sync method returning a `Promise`.
- **Record-shape casts into named interfaces are SC2002** — the `_handlerFor` dispatcher builds each handler's call with a fresh `as unknown as` narrowing rather than casting the whole params record.
- **`_routeReverse` captures `this._transport` into a local before the async closure.** A `this._x` read inside a nested arrow lowers to an unknown receiver under scriptc; the field must be captured into a local first.
- **`import type` vs `export`.** Re-exporting a type as a value export (`export { AcpClientOpts }`) fails at runtime in the compiled module graph — types must be re-exported with `export type`.
- `scriptc coverage packages/acp/gate.ts` must stay 100% — `scripts/scriptc-gate.sh` is the gate.
- `pnpm --filter @chttp/acp test` runs the node:test suite against the tsc build (`test/*.test.js`); `bash test/elf.test.sh` builds + runs the ELF smoke.
- The ELF smoke's child agent is a `.cjs` file written by the shell driver, not a `-e` string — `process.execPath` inside a compiled ELF is the ELF itself, so the smoke takes the node binary and the agent script path as argv.
- The scriptc native toolchain needs exec bits after `pnpm install` (the `postinstall` that sets them does not run in this workspace's sandbox): `ts7`, `tsc_ts` and `comptime` under `@scriptc/cli-*/dist/lib/`. The release workflow already does this with `find ... -exec chmod +x {} +`; locally, do the same or `scriptc coverage` reports "TypeScript server startup: Permission denied".
