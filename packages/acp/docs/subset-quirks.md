# scriptc subset notes

What the subset rules (root AGENTS.md) forced inside this package — the "why" a maintainer needs before touching `src/`.

- **Local `StandardSchemaV1` twin.** `import type` from `@standard-schema/spec` is refused (SC2013). The twin is structural: real schemas still assign, `~standard.validate` is the same call.
- **Reverse-request handlers erase to `=> unknown`.** `Promise<T>` declarations on registered handlers record `(u,u) => Promise<erased T>` on the value and fail at the erased call site (`Promise<string>` has no conversion into `Promise<unknown>`). The public handler type is `(params) => unknown`; the dispatcher awaits the result.
- **Handler slots are typed class members.** A function-bearing record cannot live in a class field, so there is one field per handler type (`_permHandler`, `_fsReadHandler`, `_fsWriteHandler`, `_termCreateHandler`, `_termOutputHandler`, `_termWaitHandler`, `_termKillHandler`, `_termReleaseHandler`, `_elicitationHandler`) rather than a `{ method: fn }` map.
- **No `MaybePromise` / union returns.** `T | Promise<T>` is SC2009 — the reverse-request dispatcher awaits whatever the handler returns.
- **No `instanceof Error`.** Error messages are read structurally (`typeof e.message === "string"`).
- **Class instances can't cross module boundaries.** `Transport` is a base class, not an interface: a class returned from another module has its field reads and method calls refused, so the base carries `emitNote`, `emitReverse` and `sendResponse`.
- **Async methods can't override base-class methods** (SC1090 — the vtable can't spawn fibers). `StdioTransport.request` is a sync method that returns a `Promise`; it does not override an async base.
- **Generic narrowing degrades to `Out & {}` (SC2009).** The reverse-request dispatcher narrows params through a plain `{ [k: string]: unknown }` local and a fresh `as unknown as` at the call, never through a generic.
- **A `this._x` read inside a nested arrow lowers to an unknown receiver.** `_routeReverse` captures `this._transport` into a local before the async closure.
- **`export { SomeType }` for a type-only symbol fails at runtime** in the compiled module graph — re-export types with `export type`.
- **Records built from `{}` or from a single full literal.** Expanding writes on a non-empty literal are dropped when scriptc lowers the packed dist JS, so `resultResponse`/`errorResponse` build the whole envelope in one literal.
- **`"id": null` on the wire** for unparseable requests is produced via an `as JsonRpcResponse` cast — `RequestId` excludes `null` but the JSON-RPC spec requires `"id": null`.
- **The pending-request table is a `{ [id]: index }` record, not a `Map`.** A record can't hold function values under the subset, so the record indexes into parallel resolve/reject arrays; array splices shift every later index, so the record is re-keyed in the same pass.
- **`for...in` is allowed** in this repo's subset (router precedent: `copyHeaders`) — used for the pending-table re-key.
