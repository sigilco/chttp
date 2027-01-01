# @chttp/unplugin

## 0.8.0

### Patch Changes

- Updated dependencies:
  - @chttp/router@0.8.0
  - @chttp/val@0.8.0

## 0.7.0

### Patch Changes

- Updated dependencies:
  - @chttp/router@0.7.0
  - @chttp/val@0.7.0

## 0.6.0

### Patch Changes

- Match non-ASCII and percent-encoded static route segments consistently in runtime and lowered dispatch, and correct fetchShim host guidance for request bodies and repeated Set-Cookie headers.

- Updated dependencies:
  - @chttp/router@0.6.0
  - @chttp/val@0.6.0

## 0.5.0

### Patch Changes

- Answer `c.rawJson('<literal>')` handlers from the static-send fast path, like `c.json`, `c.text` and `c.html` literals.

- Updated dependencies:
  - @chttp/router@0.5.0
  - @chttp/val@0.5.0

## 0.4.1

## 0.4.0

### Minor Changes

- feat(router): Web Standards generated-dispatch arm (GenFetch/withFetchDispatch, contract v4) + fetch emitter in unplugin; @chttp/stream streams through FetchResponseSink as a real ReadableStream

### Patch Changes

- empty-body responses send no content-type (Hono parity); default text/plain charset is UTF-8

- Updated dependencies:
  - @chttp/router@0.4.0
  - @chttp/val@0.4.0

## 0.3.0

### Minor Changes

- Multipart uploads: per-route multipart option parses the stream at dispatch (memoryStorage/diskStorage, streaming maxFileBytes/maxFiles/maxFieldBytes -> 413), c.req.file/field/files/fields; unplugin declines declared-multipart routes (contract v3).

### Patch Changes

- Updated dependencies:
  - @chttp/router@0.3.0
  - @chttp/val@0.3.0

## 0.2.1

## 0.2.0

### Minor Changes

- unplugin: OpenAPI side channel emitting .chttp/routes.openapi.ts from proven @chttp/val schemas; val: toJsonSchema/toOpenApiSchema

### Patch Changes

- Updated dependencies:
  - @chttp/router@0.2.0
  - @chttp/val@0.2.0
