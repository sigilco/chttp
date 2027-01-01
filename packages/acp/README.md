# @chttp/acp

Agent Client Protocol (ACP) client — JSON-RPC 2.0 over newline-delimited stdio — authored in the [scriptc](https://github.com/vercel-labs/scriptc)-compilable subset. The same source type-checks to a JS package and lowers into a native ELF with `scriptc build`. Zero runtime dependencies.

ACP is the protocol editors use to drive coding agents: the client initializes, creates a session, sends prompt turns, and answers the requests the agent sends back (permission prompts, filesystem reads, terminals, elicitation). `@chttp/acp` speaks the v1 protocol as it is documented today, in both directions.

```ts
import { AcpClient, StdioTransport, buildClientCapabilities } from "@chttp/acp";

const client = new AcpClient({
  name: "my-client",
  version: "0.1.0",
  transport: new StdioTransport({ command: "my-agent", args: ["--stdio"] }),
  capabilities: buildClientCapabilities({ fs: { readTextFile: true }, terminal: true }),
});

const init = await client.initialize();
console.log(init.agentInfo?.name);

const sessionId = await client.newSession({ cwd: "/repo", mcpServers: [] });

client.onUpdate((sessionId, update) => {
  console.log("update:", update.sessionUpdate);
});

const turn = await client.prompt(sessionId, [{ type: "text", text: "fix the failing test" }]);
console.log(turn.stopReason); // "end_turn"
```

## What ships

- `AcpClient` — `initialize`, `newSession`, `loadSession`, `resumeSession`, `closeSession`, `prompt`, `cancel`, plus the capability readers (`supportsLoadSession`, `agentCapabilities()`, `agentInfo()`).
- `StdioTransport` — newline-delimited JSON-RPC over a spawned child process's stdin/stdout, with request correlation, timeouts, fragmented-line reassembly, and non-JSON noise skipped.
- Reverse-request dispatch — the agent calls back into the client and the client answers. `onPermissionRequest`, `onFsReadTextFile`, `onFsWriteTextFile`, `onTerminalCreate`, `onTerminalOutput`, `onTerminalWaitForExit`, `onTerminalKill`, `onTerminalRelease`, `onElicitation`.
- `buildClientCapabilities` — builds the `clientCapabilities` record for `initialize`. Only the capabilities you opt into are advertised, because ACP treats an omitted capability as unsupported.
- JSON-RPC envelope helpers (`parseBody`, `parseRequest`, `resultResponse`, `errorResponse`, `errorFor`, `notification`, `isNotification`, `requestId`) and the ACP error codes (`-32000` auth required, `-32002` resource not found, `-32800` request cancelled).

## Reverse requests

ACP is bidirectional. The agent may call the client at any point in a turn; each call carries an id the client must answer.

```ts
client.onPermissionRequest((params) => {
  // params.options[0] is the agent's first permission option
  return { outcome: { outcome: "selected", optionId: params.options[0].optionId } };
});
```

A handler may be sync or async. A handler that throws answers the agent with `-32603`; a method with no handler answers `-32601`. When a prompt turn is cancelled the protocol requires the client to answer every pending permission request with the `cancelled` outcome — do that in your handler when you see the turn end.

## Capabilities

`initialize` negotiates two directions. The client advertises what it can service (filesystem, terminals, elicitation, plan updates, notices, compaction, subagents); the agent advertises what it can do (`loadSession`, prompt content types, MCP transports, session lifecycle methods). The client refuses to call a method the agent did not advertise: `loadSession` throws `-32601` when `loadSession` is not in the agent's capabilities.

The `agentSupports*` helpers read the agent's side of the negotiation without making the caller walk capability objects by hand:

```ts
import { agentSupportsResume, agentSupportsMcpHttp } from "@chttp/acp";

if (agentSupportsResume(client.agentCapabilities())) {
  await client.resumeSession({ sessionId, cwd: "/repo" });
}
```

## Testing

```sh
pnpm --filter @chttp/acp test      # node:test against the tsc build
bash packages/acp/test/elf.test.sh # scriptc build + native smoke
```

The ELF smoke drives a real agent over real pipes inside the compiled binary: initialize, session/new, a prompt turn with a `session/update` notification and a permission reverse-request, then a cancellation.

## scriptc subset notes

The package follows the same subset rules as the rest of the monorepo. The constraints that shaped it are in [docs/subset-quirks.md](docs/subset-quirks.md); read them before changing `src/`.
