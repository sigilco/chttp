# @chttp/acp

## 0.8.0

### Minor Changes

- Initial release: ACP client (JSON-RPC 2.0, protocol version 1) in the scriptc subset - AcpClient over newline-delimited stdio with StdioTransport, bidirectional reverse-request dispatch (session/request_permission, fs/*, terminal/*, elicitation/create), capability negotiation helpers (buildClientCapabilities, agentSupports*), and JSON-RPC envelope helpers. ELF smoke drives a real agent over pipes: initialize, session/new, prompt with update notification and permission reverse-request, and cancellation.

## 0.4.1

### Minor Changes

- Initial release: ACP client (JSON-RPC 2.0, protocol version 1) in the scriptc subset — `AcpClient` over newline-delimited stdio with `StdioTransport`, bidirectional reverse-request dispatch (`session/request_permission`, `fs/*`, `terminal/*`, `elicitation/create`), capability negotiation helpers (`buildClientCapabilities`, `agentSupports*`), and JSON-RPC envelope helpers. ELF smoke drives a real agent over pipes: initialize, session/new, prompt with update notification and permission reverse-request, and cancellation.
